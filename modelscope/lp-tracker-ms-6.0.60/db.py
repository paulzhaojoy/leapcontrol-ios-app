"""持久化存储层：生产环境对接 Neon PostgreSQL，单元测试支持 SQLite 内存库。

特性：
1. 自动清洗误粘贴带引号或前缀的 DATABASE_URL；
2. 零跑会话凭据使用由 API_SECRET 派生的 Fernet 密钥加密落库；
3. PostgreSQL 按需短连接 + 冷启动断线自动重试，兼容 Neon scale-to-zero。
"""

from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import re
import shutil
import sqlite3
import threading
import time
from contextlib import contextmanager
from typing import Any, Dict, Iterator, List, Optional, Tuple

from cryptography.fernet import Fernet, InvalidToken

from leap_client import LeapSession, TelemetrySample, haversine_km, now_ms

# 采样比率口径：按轮询间隔估算理论应采次数（与 poller.PollerConfig 默认值一致，可用环境变量覆盖）
TRIP_SAMPLE_INTERVAL_SEC = int(os.environ.get("POLL_DRIVING_SEC", "15") or 15)
CHARGE_SAMPLE_INTERVAL_SEC = int(os.environ.get("POLL_CHARGING_SEC", "90") or 90)

try:
    import psycopg
    from psycopg.rows import dict_row
except ImportError:  # pragma: no cover - 本地无 psycopg 时仅跑 sqlite 单测
    psycopg = None  # type: ignore
    dict_row = None  # type: ignore


def normalize_database_url(raw: str) -> str:
    """容错清洗环境变量：去掉误复制的 KEY= 前缀及首尾引号。"""
    cleaned = (raw or "").strip()
    if not cleaned:
        return ""
    match = re.search(r"""((?:postgres(?:ql)?|sqlite)://[^\s"']+)""", cleaned)
    if match:
        cleaned = match.group(1)
    cleaned = cleaned.strip().strip('"').strip("'")
    if cleaned.startswith("postgres://"):
        cleaned = "postgresql://" + cleaned[len("postgres://") :]
    if cleaned.startswith("sqlite:///mnt/workspace/"):
        cleaned = "sqlite:////mnt/workspace/" + cleaned[len("sqlite:///mnt/workspace/") :]
    return cleaned


class SessionCipher:
    """基于 API_SECRET 派生 Fernet 密钥，用于加密持久化零跑会话。"""

    def __init__(self, api_secret: str):
        if not api_secret or len(api_secret.strip()) < 8:
            raise ValueError("API_SECRET 不能为空且长度至少 8 位")
        key_bytes = hashlib.sha256(api_secret.encode("utf-8")).digest()
        self._fernet = Fernet(base64.urlsafe_b64encode(key_bytes))

    def encrypt_json(self, data: Dict[str, Any]) -> str:
        raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        return self._fernet.encrypt(raw).decode("ascii")

    def decrypt_json(self, token: str) -> Dict[str, Any]:
        try:
            raw = self._fernet.decrypt(token.encode("ascii"))
        except InvalidToken as exc:
            raise ValueError("会话解密失败，可能是 API_SECRET 已变更") from exc
        return json.loads(raw.decode("utf-8"))


POSTGRES_DDL = [
    """
    CREATE TABLE IF NOT EXISTS leap_session (
        id INTEGER PRIMARY KEY,
        session_cipher TEXT NOT NULL,
        updated_at_ms BIGINT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS tracker_meta (
        meta_key TEXT PRIMARY KEY,
        meta_value TEXT NOT NULL,
        updated_at_ms BIGINT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS trips (
        id BIGSERIAL PRIMARY KEY,
        vin TEXT NOT NULL,
        status TEXT NOT NULL,
        start_time_ms BIGINT NOT NULL,
        end_time_ms BIGINT NOT NULL,
        start_lat DOUBLE PRECISION,
        start_lon DOUBLE PRECISION,
        end_lat DOUBLE PRECISION,
        end_lon DOUBLE PRECISION,
        start_mileage DOUBLE PRECISION,
        end_mileage DOUBLE PRECISION,
        distance_km DOUBLE PRECISION NOT NULL DEFAULT 0,
        start_soc DOUBLE PRECISION,
        end_soc DOUBLE PRECISION,
        start_fuel_soc DOUBLE PRECISION,
        end_fuel_soc DOUBLE PRECISION,
        start_location TEXT,
        end_location TEXT,
        driver_ec_kwh DOUBLE PRECISION,
        ac_ec_kwh DOUBLE PRECISION,
        other_ec_kwh DOUBLE PRECISION,
        start_range_km DOUBLE PRECISION,
        end_range_km DOUBLE PRECISION,
        start_cltc_range_km DOUBLE PRECISION,
        end_cltc_range_km DOUBLE PRECISION,
        energy_kwh DOUBLE PRECISION,
        ec_checked_count INTEGER NOT NULL DEFAULT 0,
        ec_checked_at_ms BIGINT NOT NULL DEFAULT 0,
        max_speed_kmh DOUBLE PRECISION NOT NULL DEFAULT 0,
        point_count INTEGER NOT NULL DEFAULT 0,
        sample_count INTEGER NOT NULL DEFAULT 0,
        created_at_ms BIGINT NOT NULL,
        updated_at_ms BIGINT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS track_points (
        id BIGSERIAL PRIMARY KEY,
        trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        vin TEXT NOT NULL,
        ts_ms BIGINT NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        lon DOUBLE PRECISION NOT NULL,
        speed_kmh DOUBLE PRECISION,
        soc DOUBLE PRECISION,
        mileage_km DOUBLE PRECISION,
        gear TEXT,
        coord_system TEXT NOT NULL DEFAULT 'GCJ02',
        voltage_v DOUBLE PRECISION,
        current_a DOUBLE PRECISION,
        battery_temp_c DOUBLE PRECISION,
        interior_temp_c DOUBLE PRECISION,
        remaining_range_km DOUBLE PRECISION,
        cltc_range_km DOUBLE PRECISION,
        thermal_active INTEGER
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_trips_vin_start ON trips (vin, start_time_ms DESC)",
    "CREATE INDEX IF NOT EXISTS idx_track_points_trip_ts ON track_points (trip_id, ts_ms ASC)",
    "CREATE INDEX IF NOT EXISTS idx_track_points_vin_ts ON track_points (vin, ts_ms ASC)",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS start_fuel_soc DOUBLE PRECISION",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS end_fuel_soc DOUBLE PRECISION",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS start_location TEXT",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS end_location TEXT",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS driver_ec_kwh DOUBLE PRECISION",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS ac_ec_kwh DOUBLE PRECISION",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS other_ec_kwh DOUBLE PRECISION",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS start_range_km DOUBLE PRECISION",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS end_range_km DOUBLE PRECISION",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS start_cltc_range_km DOUBLE PRECISION",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS end_cltc_range_km DOUBLE PRECISION",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS energy_kwh DOUBLE PRECISION",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS ec_checked_count INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE trips ADD COLUMN IF NOT EXISTS ec_checked_at_ms BIGINT NOT NULL DEFAULT 0",
    "ALTER TABLE track_points ADD COLUMN IF NOT EXISTS voltage_v DOUBLE PRECISION",
    "ALTER TABLE track_points ADD COLUMN IF NOT EXISTS current_a DOUBLE PRECISION",
    "ALTER TABLE track_points ADD COLUMN IF NOT EXISTS battery_temp_c DOUBLE PRECISION",
    "ALTER TABLE track_points ADD COLUMN IF NOT EXISTS remaining_range_km DOUBLE PRECISION",
    "ALTER TABLE track_points ADD COLUMN IF NOT EXISTS cltc_range_km DOUBLE PRECISION",
    "ALTER TABLE track_points ADD COLUMN IF NOT EXISTS interior_temp_c DOUBLE PRECISION",
    "ALTER TABLE track_points ADD COLUMN IF NOT EXISTS thermal_active INTEGER",
    """
    CREATE TABLE IF NOT EXISTS charge_cycles (
        id BIGSERIAL PRIMARY KEY,
        vin TEXT NOT NULL,
        start_time_ms BIGINT NOT NULL,
        end_time_ms BIGINT NOT NULL,
        is_fast_charge INTEGER NOT NULL DEFAULT 0,
        energy_kwh DOUBLE PRECISION NOT NULL DEFAULT 0,
        energy_estimated INTEGER NOT NULL DEFAULT 1,
        start_soc DOUBLE PRECISION,
        end_soc DOUBLE PRECISION,
        soc_estimated INTEGER NOT NULL DEFAULT 0,
        anchor_odometer_km DOUBLE PRECISION,
        settled_driven_km DOUBLE PRECISION,
        is_in_progress INTEGER NOT NULL DEFAULT 0,
        energy_slices_json TEXT,
        ext_json TEXT,
        updated_at_ms BIGINT NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_charge_cycles_vin_start ON charge_cycles (vin, start_time_ms DESC)",
    "ALTER TABLE charge_cycles ADD COLUMN IF NOT EXISTS energy_slices_json TEXT",
    "ALTER TABLE charge_cycles ADD COLUMN IF NOT EXISTS ext_json TEXT",
    "ALTER TABLE parked_drain_logs ADD COLUMN IF NOT EXISTS start_range_km DOUBLE PRECISION",
    "ALTER TABLE parked_drain_logs ADD COLUMN IF NOT EXISTS end_range_km DOUBLE PRECISION",
    "ALTER TABLE parked_drain_logs ADD COLUMN IF NOT EXISTS start_cltc_range_km DOUBLE PRECISION",
    "ALTER TABLE parked_drain_logs ADD COLUMN IF NOT EXISTS end_cltc_range_km DOUBLE PRECISION",
    """
    CREATE TABLE IF NOT EXISTS charge_anchors (
        vin TEXT PRIMARY KEY,
        anchor_mileage_km DOUBLE PRECISION NOT NULL,
        charge_start_ms BIGINT,
        charge_end_ms BIGINT NOT NULL,
        start_soc DOUBLE PRECISION,
        charged_to_soc DOUBLE PRECISION,
        charged_energy_kwh DOUBLE PRECISION,
        is_approximate INTEGER NOT NULL DEFAULT 0,
        is_in_progress INTEGER NOT NULL DEFAULT 0,
        updated_at_ms BIGINT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS charge_price_configs (
        vin TEXT PRIMARY KEY,
        config_cipher TEXT NOT NULL,
        updated_at_ms BIGINT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS charge_pricing_settings (
        vin TEXT PRIMARY KEY,
        config_cipher TEXT NOT NULL,
        updated_at_ms BIGINT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS amap_settings (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        web_key_cipher TEXT NOT NULL,
        updated_at_ms BIGINT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS vehicle_profiles (
        vin TEXT PRIMARY KEY,
        profile_cipher TEXT NOT NULL,
        updated_at_ms BIGINT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS parked_drain_logs (
        id BIGSERIAL PRIMARY KEY,
        vin TEXT NOT NULL,
        start_time_ms BIGINT NOT NULL,
        end_time_ms BIGINT NOT NULL,
        duration_hours DOUBLE PRECISION NOT NULL,
        start_soc DOUBLE PRECISION NOT NULL,
        end_soc DOUBLE PRECISION NOT NULL,
        soc_drop_pct DOUBLE PRECISION NOT NULL,
        energy_kwh DOUBLE PRECISION NOT NULL,
        sentry_active_ratio DOUBLE PRECISION NOT NULL DEFAULT 0,
        min_battery_temp_c DOUBLE PRECISION,
        start_range_km DOUBLE PRECISION,
        end_range_km DOUBLE PRECISION,
        start_cltc_range_km DOUBLE PRECISION,
        end_cltc_range_km DOUBLE PRECISION,
        odometer_km DOUBLE PRECISION,
        created_at_ms BIGINT NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_parked_drain_vin_start ON parked_drain_logs (vin, start_time_ms DESC)",
    """
    CREATE TABLE IF NOT EXISTS vehicle_health_snapshots (
        id BIGSERIAL PRIMARY KEY,
        vin TEXT NOT NULL,
        day_key TEXT NOT NULL,
        ts_ms BIGINT NOT NULL,
        lf_kpa DOUBLE PRECISION,
        rf_kpa DOUBLE PRECISION,
        lr_kpa DOUBLE PRECISION,
        rr_kpa DOUBLE PRECISION,
        min_battery_temp_c DOUBLE PRECISION,
        odometer_km DOUBLE PRECISION
    )
    """,
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_health_snap_vin_day ON vehicle_health_snapshots (vin, day_key)",
    """
    CREATE TABLE IF NOT EXISTS deleted_trips (
        vin TEXT NOT NULL,
        start_time_ms BIGINT NOT NULL,
        deleted_at_ms BIGINT NOT NULL,
        PRIMARY KEY (vin, start_time_ms)
    )
    """,
    # 官方云统计库表组（仅存官方完整日，今天不入库；与采样轨迹库共用同一 Neon PostgreSQL）
    """
    CREATE TABLE IF NOT EXISTS official_daily_stats (
        vin TEXT NOT NULL,
        day_key TEXT NOT NULL,
        mileage_km DOUBLE PRECISION,
        energy_kwh DOUBLE PRECISION,
        drive_ec DOUBLE PRECISION,
        ac_ec DOUBLE PRECISION,
        other_ec DOUBLE PRECISION,
        mileage_source TEXT,
        ec_source TEXT,
        updated_at_ms BIGINT NOT NULL,
        PRIMARY KEY (vin, day_key)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS official_charges (
        vin TEXT NOT NULL,
        charge_id TEXT NOT NULL,
        start_time_ms BIGINT NOT NULL,
        end_time_ms BIGINT NOT NULL,
        charge_type TEXT,
        energy_kwh DOUBLE PRECISION,
        matched_ledger_energy_kwh DOUBLE PRECISION,
        delta_kwh DOUBLE PRECISION,
        matched INTEGER NOT NULL DEFAULT 0,
        soc_start DOUBLE PRECISION,
        soc_end DOUBLE PRECISION,
        raw_keys_json TEXT,
        updated_at_ms BIGINT NOT NULL,
        PRIMARY KEY (vin, charge_id)
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_official_charges_vin_start ON official_charges (vin, start_time_ms DESC)",
    """
    CREATE TABLE IF NOT EXISTS official_period_stats (
        vin TEXT NOT NULL,
        period_type TEXT NOT NULL,
        period_key TEXT NOT NULL,
        start_day TEXT NOT NULL,
        end_day TEXT NOT NULL,
        mileage_km DOUBLE PRECISION,
        energy_kwh DOUBLE PRECISION,
        drive_ec DOUBLE PRECISION,
        ac_ec DOUBLE PRECISION,
        other_ec DOUBLE PRECISION,
        avg_kwh_per_100km DOUBLE PRECISION,
        days_count INTEGER NOT NULL DEFAULT 0,
        updated_at_ms BIGINT NOT NULL,
        PRIMARY KEY (vin, period_type, period_key)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS official_sync_log (
        id BIGSERIAL PRIMARY KEY,
        vin TEXT NOT NULL,
        started_at_ms BIGINT NOT NULL,
        finished_at_ms BIGINT,
        status TEXT NOT NULL,
        days_synced INTEGER NOT NULL DEFAULT 0,
        charges_synced INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at_ms BIGINT NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_official_sync_log_vin_id ON official_sync_log (vin, id DESC)",
    """
    CREATE TABLE IF NOT EXISTS official_lifetime_stats (
        vin TEXT NOT NULL,
        day_key TEXT NOT NULL,
        total_km DOUBLE PRECISION,
        total_kwh DOUBLE PRECISION,
        delivery_days DOUBLE PRECISION,
        rank_percentile TEXT,
        rank_efficiency DOUBLE PRECISION,
        fuel_average DOUBLE PRECISION,
        sources_json TEXT,
        updated_at_ms BIGINT NOT NULL,
        PRIMARY KEY (vin, day_key)
    )
    """,
]

SQLITE_DDL = [
    """
    CREATE TABLE IF NOT EXISTS leap_session (
        id INTEGER PRIMARY KEY,
        session_cipher TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS tracker_meta (
        meta_key TEXT PRIMARY KEY,
        meta_value TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS trips (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vin TEXT NOT NULL,
        status TEXT NOT NULL,
        start_time_ms INTEGER NOT NULL,
        end_time_ms INTEGER NOT NULL,
        start_lat REAL,
        start_lon REAL,
        end_lat REAL,
        end_lon REAL,
        start_mileage REAL,
        end_mileage REAL,
        distance_km REAL NOT NULL DEFAULT 0,
        start_soc REAL,
        end_soc REAL,
        start_fuel_soc REAL,
        end_fuel_soc REAL,
        start_location TEXT,
        end_location TEXT,
        driver_ec_kwh REAL,
        ac_ec_kwh REAL,
        other_ec_kwh REAL,
        start_range_km REAL,
        end_range_km REAL,
        start_cltc_range_km REAL,
        end_cltc_range_km REAL,
        energy_kwh REAL,
        ec_checked_count INTEGER NOT NULL DEFAULT 0,
        ec_checked_at_ms INTEGER NOT NULL DEFAULT 0,
        max_speed_kmh REAL NOT NULL DEFAULT 0,
        point_count INTEGER NOT NULL DEFAULT 0,
        sample_count INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS track_points (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        vin TEXT NOT NULL,
        ts_ms INTEGER NOT NULL,
        lat REAL NOT NULL,
        lon REAL NOT NULL,
        speed_kmh REAL,
        soc REAL,
        mileage_km REAL,
        gear TEXT,
        coord_system TEXT NOT NULL DEFAULT 'GCJ02',
        voltage_v REAL,
        current_a REAL,
        battery_temp_c REAL,
        interior_temp_c REAL,
        remaining_range_km REAL,
        cltc_range_km REAL,
        thermal_active INTEGER
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_trips_vin_start ON trips (vin, start_time_ms DESC)",
    "CREATE INDEX IF NOT EXISTS idx_track_points_trip_ts ON track_points (trip_id, ts_ms ASC)",
    "CREATE INDEX IF NOT EXISTS idx_track_points_vin_ts ON track_points (vin, ts_ms ASC)",
    """
    CREATE TABLE IF NOT EXISTS charge_cycles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vin TEXT NOT NULL,
        start_time_ms INTEGER NOT NULL,
        end_time_ms INTEGER NOT NULL,
        is_fast_charge INTEGER NOT NULL DEFAULT 0,
        energy_kwh REAL NOT NULL DEFAULT 0,
        energy_estimated INTEGER NOT NULL DEFAULT 1,
        start_soc REAL,
        end_soc REAL,
        soc_estimated INTEGER NOT NULL DEFAULT 0,
        anchor_odometer_km REAL,
        settled_driven_km REAL,
        is_in_progress INTEGER NOT NULL DEFAULT 0,
        energy_slices_json TEXT,
        ext_json TEXT,
        updated_at_ms INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_charge_cycles_vin_start ON charge_cycles (vin, start_time_ms DESC)",
    """
    CREATE TABLE IF NOT EXISTS charge_anchors (
        vin TEXT PRIMARY KEY,
        anchor_mileage_km REAL NOT NULL,
        charge_start_ms INTEGER,
        charge_end_ms INTEGER NOT NULL,
        start_soc REAL,
        charged_to_soc REAL,
        charged_energy_kwh REAL,
        is_approximate INTEGER NOT NULL DEFAULT 0,
        is_in_progress INTEGER NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS charge_price_configs (
        vin TEXT PRIMARY KEY,
        config_cipher TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS charge_pricing_settings (
        vin TEXT PRIMARY KEY,
        config_cipher TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS amap_settings (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        web_key_cipher TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS vehicle_profiles (
        vin TEXT PRIMARY KEY,
        profile_cipher TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS parked_drain_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vin TEXT NOT NULL,
        start_time_ms INTEGER NOT NULL,
        end_time_ms INTEGER NOT NULL,
        duration_hours REAL NOT NULL,
        start_soc REAL NOT NULL,
        end_soc REAL NOT NULL,
        soc_drop_pct REAL NOT NULL,
        energy_kwh REAL NOT NULL,
        sentry_active_ratio REAL NOT NULL DEFAULT 0,
        min_battery_temp_c REAL,
        start_range_km REAL,
        end_range_km REAL,
        start_cltc_range_km REAL,
        end_cltc_range_km REAL,
        odometer_km REAL,
        created_at_ms INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_parked_drain_vin_start ON parked_drain_logs (vin, start_time_ms DESC)",
    """
    CREATE TABLE IF NOT EXISTS vehicle_health_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vin TEXT NOT NULL,
        day_key TEXT NOT NULL,
        ts_ms INTEGER NOT NULL,
        lf_kpa REAL,
        rf_kpa REAL,
        lr_kpa REAL,
        rr_kpa REAL,
        min_battery_temp_c REAL,
        odometer_km REAL
    )
    """,
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_health_snap_vin_day ON vehicle_health_snapshots (vin, day_key)",
    """
    CREATE TABLE IF NOT EXISTS deleted_trips (
        vin TEXT NOT NULL,
        start_time_ms INTEGER NOT NULL,
        deleted_at_ms INTEGER NOT NULL,
        PRIMARY KEY (vin, start_time_ms)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS official_daily_stats (
        vin TEXT NOT NULL,
        day_key TEXT NOT NULL,
        mileage_km REAL,
        energy_kwh REAL,
        drive_ec REAL,
        ac_ec REAL,
        other_ec REAL,
        mileage_source TEXT,
        ec_source TEXT,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (vin, day_key)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS official_charges (
        vin TEXT NOT NULL,
        charge_id TEXT NOT NULL,
        start_time_ms INTEGER NOT NULL,
        end_time_ms INTEGER NOT NULL,
        charge_type TEXT,
        energy_kwh REAL,
        matched_ledger_energy_kwh REAL,
        delta_kwh REAL,
        matched INTEGER NOT NULL DEFAULT 0,
        soc_start REAL,
        soc_end REAL,
        raw_keys_json TEXT,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (vin, charge_id)
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_official_charges_vin_start ON official_charges (vin, start_time_ms DESC)",
    """
    CREATE TABLE IF NOT EXISTS official_period_stats (
        vin TEXT NOT NULL,
        period_type TEXT NOT NULL,
        period_key TEXT NOT NULL,
        start_day TEXT NOT NULL,
        end_day TEXT NOT NULL,
        mileage_km REAL,
        energy_kwh REAL,
        drive_ec REAL,
        ac_ec REAL,
        other_ec REAL,
        avg_kwh_per_100km REAL,
        days_count INTEGER NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (vin, period_type, period_key)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS official_sync_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vin TEXT NOT NULL,
        started_at_ms INTEGER NOT NULL,
        finished_at_ms INTEGER,
        status TEXT NOT NULL,
        days_synced INTEGER NOT NULL DEFAULT 0,
        charges_synced INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at_ms INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_official_sync_log_vin_id ON official_sync_log (vin, id DESC)",
    """
    CREATE TABLE IF NOT EXISTS official_lifetime_stats (
        vin TEXT NOT NULL,
        day_key TEXT NOT NULL,
        total_km DOUBLE PRECISION,
        total_kwh DOUBLE PRECISION,
        delivery_days DOUBLE PRECISION,
        rank_percentile TEXT,
        rank_efficiency DOUBLE PRECISION,
        fuel_average DOUBLE PRECISION,
        sources_json TEXT,
        updated_at_ms BIGINT NOT NULL,
        PRIMARY KEY (vin, day_key)
    )
    """,
]


class TrackerDatabase:
    """线程安全的轨迹与会话数据库访问层（内置热状态写穿透缓存与空闲自动释放连接池，保障 Neon Scale-to-Zero）。"""

    PG_POOL_MAX_SIZE = 2
    PG_IDLE_CLOSE_SEC = 75.0
    MAX_STORED_CHARGE_CYCLES = 2000

    def __init__(self, database_url: str, api_secret: str, pg_idle_close_sec: float = PG_IDLE_CLOSE_SEC):
        self.database_url = normalize_database_url(database_url)
        if not self.database_url:
            raise ValueError("DATABASE_URL 未配置")
        self.cipher = SessionCipher(api_secret)
        self.is_sqlite = self.database_url.startswith("sqlite://")
        self._lock = threading.RLock()
        self._write_lock = threading.RLock()
        self._pool_lock = threading.Lock()
        self._sqlite_conn: Optional[sqlite3.Connection] = None
        self._pg_pool: List[Tuple[Any, float]] = []
        self._pg_idle_close_sec = max(5.0, float(pg_idle_close_sec))

        # 热路径写穿透缓存：停车休眠期间（>90% 时间）实现 0 数据库连接，确保 Neon 5 分钟无访问自动休眠省额度
        self._session_cache_loaded: bool = False
        self._session_cache_dict: Optional[Dict[str, Any]] = None
        self._meta_cache: Dict[str, str] = {}
        self._active_trip_by_vin: Dict[str, Optional[Dict[str, Any]]] = {}
        self._last_point_by_trip_id: Dict[int, Optional[Dict[str, Any]]] = {}
        self._profile_cap_by_vin: Dict[str, Optional[float]] = {}
        self._profile_eff_by_vin: Dict[tuple, float] = {}
        self._has_pending_ec_by_vin: Dict[str, bool] = {}
        self._sqlite_file_path: Optional[str] = None

        if self.is_sqlite:
            sqlite_path = self.database_url[len("sqlite:///") :] if self.database_url.startswith("sqlite:///") else ":memory:"
            if sqlite_path != ":memory:" and not sqlite_path.startswith("file:"):
                abs_sqlite_path = os.path.abspath(sqlite_path)
                self._sqlite_file_path = abs_sqlite_path
                parent_dir = os.path.dirname(abs_sqlite_path)
                if parent_dir:
                    os.makedirs(parent_dir, exist_ok=True)
            self._sqlite_conn = sqlite3.connect(sqlite_path, timeout=15.0, check_same_thread=False)
            self._sqlite_conn.row_factory = sqlite3.Row
            self._sqlite_conn.execute("PRAGMA foreign_keys = ON")
            if sqlite_path != ":memory:" and not sqlite_path.startswith("file:"):
                self._sqlite_conn.execute("PRAGMA journal_mode = WAL")
                self._sqlite_conn.execute("PRAGMA synchronous = NORMAL")
                self._sqlite_conn.execute("PRAGMA busy_timeout = 5000")
        else:
            if psycopg is None:
                raise RuntimeError("使用 PostgreSQL 需要安装 psycopg[binary]")

    def _sql(self, query: str) -> str:
        return query.replace("%s", "?") if self.is_sqlite else query

    @staticmethod
    def calc_sample_ratio(
        actual: Optional[int], duration_ms: Optional[float], interval_sec: int
    ) -> Dict[str, Any]:
        """采样比率 = 实际采集数据量 / 按采样间隔应采集数据量（含首尾各一次）。

        actual 为 None 时只输出理论应采次数，不输出比率；比率上限 100%，
        同时保留 actual/expected 明细供排查漏采。
        """
        dur = float(duration_ms or 0)
        if dur <= 0 or interval_sec <= 0:
            return {"sample_count": int(actual) if actual is not None else None,
                    "expected_sample_count": None, "sample_ratio_pct": None}
        expected = int(dur // 1000 // interval_sec) + 1
        if actual is None or int(actual) < 0:
            return {"sample_count": None, "expected_sample_count": expected, "sample_ratio_pct": None}
        actual_int = int(actual)
        ratio = round(min(100.0, actual_int / expected * 100.0), 1)
        return {"sample_count": actual_int, "expected_sample_count": expected, "sample_ratio_pct": ratio}

    def bump_trip_sample_count(self, trip_id: int) -> None:
        """一次成功的行车轮询即计一次有效采样（含 GPS 去重轮询），用于行程采样比率。"""
        tid = int(trip_id or 0)
        if tid <= 0:
            return
        try:
            self._run_with_retry(
                lambda conn: conn.execute(
                    self._sql("UPDATE trips SET sample_count = sample_count + 1 WHERE id = %s"),
                    (tid,),
                )
            )
        except Exception:
            pass

    @staticmethod
    def _safe_close_pg(conn: Any) -> None:
        try:
            conn.close()
        except Exception:
            pass

    @staticmethod
    def _is_pg_conn_usable(conn: Any) -> bool:
        if conn is None:
            return False
        if getattr(conn, "closed", False) or getattr(conn, "broken", False):
            return False
        return True

    def _acquire_pg_conn(self, force_new: bool = False) -> Any:
        assert psycopg is not None
        now_mono = time.monotonic()
        stale_conns: List[Any] = []
        chosen: Optional[Any] = None
        with self._pool_lock:
            if force_new:
                while self._pg_pool:
                    conn, _ = self._pg_pool.pop()
                    stale_conns.append(conn)
            else:
                while self._pg_pool:
                    conn, last_used = self._pg_pool.pop()
                    if not self._is_pg_conn_usable(conn) or (now_mono - last_used) >= self._pg_idle_close_sec:
                        stale_conns.append(conn)
                        continue
                    chosen = conn
                    break
        for c in stale_conns:
            self._safe_close_pg(c)
        if chosen is not None:
            return chosen
        return psycopg.connect(self.database_url, connect_timeout=15, row_factory=dict_row)

    def _release_pg_conn(self, conn: Any, discard: bool = False) -> None:
        if conn is None:
            return
        if discard or not self._is_pg_conn_usable(conn):
            self._safe_close_pg(conn)
            return
        overflow: Optional[Any] = None
        with self._pool_lock:
            if len(self._pg_pool) < self.PG_POOL_MAX_SIZE:
                self._pg_pool.append((conn, time.monotonic()))
            else:
                overflow = conn
        if overflow is not None:
            self._safe_close_pg(overflow)

    def close_idle_connections(self, max_idle_sec: Optional[float] = None) -> int:
        """主动释放超过空闲阈值的 PostgreSQL 连接，让 Neon 无访问时平滑进入 Scale-to-Zero。"""
        if self.is_sqlite:
            return 0
        threshold = self._pg_idle_close_sec if max_idle_sec is None else max(0.0, float(max_idle_sec))
        now_mono = time.monotonic()
        to_close: List[Any] = []
        with self._pool_lock:
            kept: List[Tuple[Any, float]] = []
            for conn, last_used in self._pg_pool:
                if not self._is_pg_conn_usable(conn) or (now_mono - last_used) >= threshold:
                    to_close.append(conn)
                else:
                    kept.append((conn, last_used))
            self._pg_pool = kept
        for c in to_close:
            self._safe_close_pg(c)
        return len(to_close)

    @contextmanager
    def _connection(self, force_new: bool = False) -> Iterator[Any]:
        if self.is_sqlite:
            assert self._sqlite_conn is not None
            with self._lock:
                try:
                    yield self._sqlite_conn
                    self._sqlite_conn.commit()
                except Exception:
                    self._sqlite_conn.rollback()
                    raise
            return

        conn = self._acquire_pg_conn(force_new=force_new)
        discard = False
        try:
            yield conn
            conn.commit()
        except Exception:
            discard = True
            try:
                conn.rollback()
            except Exception:
                pass
            raise
        finally:
            self._release_pg_conn(conn, discard=discard)

    def _run_with_retry(self, fn):
        last_err: Optional[Exception] = None
        attempts = 1 if self.is_sqlite else 2
        for attempt in range(attempts):
            try:
                with self._connection(force_new=(attempt > 0)) as conn:
                    return fn(conn)
            except Exception as exc:
                last_err = exc
                if attempt + 1 < attempts:
                    time.sleep(0.8)
                    continue
                raise
        assert last_err is not None
        raise last_err

    def init_schema(self) -> None:
        ddl = SQLITE_DDL if self.is_sqlite else POSTGRES_DDL

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            for stmt in ddl:
                cur.execute(stmt)
            if self.is_sqlite:
                cur.execute("PRAGMA table_info(trips)")
                cols = {row["name"] for row in cur.fetchall()}
                if "start_fuel_soc" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN start_fuel_soc REAL")
                if "end_fuel_soc" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN end_fuel_soc REAL")
                if "start_location" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN start_location TEXT")
                if "end_location" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN end_location TEXT")
                if "driver_ec_kwh" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN driver_ec_kwh REAL")
                if "ac_ec_kwh" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN ac_ec_kwh REAL")
                if "other_ec_kwh" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN other_ec_kwh REAL")
                if "start_range_km" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN start_range_km REAL")
                if "end_range_km" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN end_range_km REAL")
                if "start_cltc_range_km" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN start_cltc_range_km REAL")
                if "end_cltc_range_km" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN end_cltc_range_km REAL")
                if "energy_kwh" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN energy_kwh REAL")
                if "ec_checked_count" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN ec_checked_count INTEGER NOT NULL DEFAULT 0")
                if "ec_checked_at_ms" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN ec_checked_at_ms INTEGER NOT NULL DEFAULT 0")
                if "sample_count" not in cols:
                    cur.execute("ALTER TABLE trips ADD COLUMN sample_count INTEGER NOT NULL DEFAULT 0")
                cur.execute("PRAGMA table_info(charge_cycles)")
                charge_cols = {row["name"] for row in cur.fetchall()}
                if "energy_slices_json" not in charge_cols:
                    cur.execute("ALTER TABLE charge_cycles ADD COLUMN energy_slices_json TEXT")
                if "ext_json" not in charge_cols:
                    cur.execute("ALTER TABLE charge_cycles ADD COLUMN ext_json TEXT")
                cur.execute("PRAGMA table_info(track_points)")
                pt_cols = {row["name"] for row in cur.fetchall()}
                if "voltage_v" not in pt_cols:
                    cur.execute("ALTER TABLE track_points ADD COLUMN voltage_v REAL")
                if "current_a" not in pt_cols:
                    cur.execute("ALTER TABLE track_points ADD COLUMN current_a REAL")
                if "battery_temp_c" not in pt_cols:
                    cur.execute("ALTER TABLE track_points ADD COLUMN battery_temp_c REAL")
                if "remaining_range_km" not in pt_cols:
                    cur.execute("ALTER TABLE track_points ADD COLUMN remaining_range_km REAL")
                if "cltc_range_km" not in pt_cols:
                    cur.execute("ALTER TABLE track_points ADD COLUMN cltc_range_km REAL")
                if "interior_temp_c" not in pt_cols:
                    cur.execute("ALTER TABLE track_points ADD COLUMN interior_temp_c REAL")
                if "thermal_active" not in pt_cols:
                    cur.execute("ALTER TABLE track_points ADD COLUMN thermal_active INTEGER")
                cur.execute("PRAGMA table_info(parked_drain_logs)")
                pd_cols = {row["name"] for row in cur.fetchall()}
                if "start_range_km" not in pd_cols:
                    cur.execute("ALTER TABLE parked_drain_logs ADD COLUMN start_range_km REAL")
                if "end_range_km" not in pd_cols:
                    cur.execute("ALTER TABLE parked_drain_logs ADD COLUMN end_range_km REAL")
                if "start_cltc_range_km" not in pd_cols:
                    cur.execute("ALTER TABLE parked_drain_logs ADD COLUMN start_cltc_range_km REAL")
                if "end_cltc_range_km" not in pd_cols:
                    cur.execute("ALTER TABLE parked_drain_logs ADD COLUMN end_cltc_range_km REAL")
            cur.close()

        self._run_with_retry(_exec)
        self.repair_polluted_trip_times()
        self.repair_zero_distance_short_trips()
        self.repair_missing_parked_drains_from_trips()
        self.reset_zero_trip_energy_composition()

    def compute_gps_track_distance_km(self, trip_id: int, max_jump_km: float = 15.0) -> float:
        """基于已记录轨迹点计算单趟行程的真实 GPS 累计轨迹长度（km）。"""
        from leap_client import haversine_km

        pts = self.query_tracks(trip_id=int(trip_id))
        if len(pts) < 2:
            return 0.0
        total = 0.0
        prev = pts[0]
        for cur_pt in pts[1:]:
            step = haversine_km(
                float(prev["lat"]),
                float(prev["lon"]),
                float(cur_pt["lat"]),
                float(cur_pt["lon"]),
            )
            if 0.0 <= step <= max_jump_km:
                total += step
            prev = cur_pt
        return round(total, 3)

    def repair_zero_distance_short_trips(self, max_jump_km: float = 15.0) -> int:
        """幂等自愈历史因零跑 1km 整数里程表未跨进位点导致 distance_km=0 的短途行程（按真实 GPS 轨迹回填）。"""
        from leap_client import haversine_km

        ts_now = now_ms()

        def _exec(conn: Any) -> int:
            cur = conn.cursor()
            cur.execute(
                """
                SELECT id, start_mileage, end_mileage, distance_km, point_count
                FROM trips
                WHERE point_count >= 2 AND (distance_km IS NULL OR distance_km < 0.05)
                """
            )
            candidates = cur.fetchall()
            repaired = 0
            for t in candidates:
                tid = int(t["id"])
                s_mil = t["start_mileage"]
                e_mil = t["end_mileage"]
                if s_mil is not None and e_mil is not None:
                    d = float(e_mil) - float(s_mil)
                    if d >= 0.05:
                        continue

                cur.execute(
                    self._sql(
                        """
                        SELECT lat, lon FROM track_points
                        WHERE trip_id = %s
                        ORDER BY ts_ms ASC, id ASC
                        """
                    ),
                    (tid,),
                )
                pts = cur.fetchall()
                if len(pts) < 2:
                    continue
                gps_km = 0.0
                prev_pt = pts[0]
                for p in pts[1:]:
                    step = haversine_km(
                        float(prev_pt["lat"]),
                        float(prev_pt["lon"]),
                        float(p["lat"]),
                        float(p["lon"]),
                    )
                    if 0.0 <= step <= max_jump_km:
                        gps_km += step
                    prev_pt = p
                gps_km = round(gps_km, 3)
                if not (0.05 <= gps_km <= 1.35):
                    continue
                cur.execute(
                    self._sql("UPDATE trips SET distance_km = %s, updated_at_ms = %s WHERE id = %s"),
                    (gps_km, ts_now, tid),
                )
                repaired += 1
            cur.close()
            return repaired

        return self._run_with_retry(_exec)

    def repair_polluted_trip_times(self, max_seed_gap_ms: int = 10 * 60 * 1000) -> int:
        """幂等自愈历史因隔夜驻车旧 sts 污染导致的异常起止时间（仅修复首两点间隔 > 10 分钟的已结行程）。"""
        ts_now = now_ms()

        def _exec(conn: Any) -> int:
            cur = conn.cursor()
            cur.execute("SELECT id, start_time_ms, end_time_ms FROM trips WHERE status = 'completed'")
            trips = cur.fetchall()
            repaired = 0
            for t in trips:
                tid = int(t["id"])
                cur.execute(
                    self._sql(
                        """
                        SELECT id, ts_ms FROM track_points
                        WHERE trip_id = %s
                        ORDER BY ts_ms ASC, id ASC
                        """
                    ),
                    (tid,),
                )
                pts = cur.fetchall()
                if len(pts) < 2:
                    continue
                first_ts = int(pts[0]["ts_ms"])
                second_ts = int(pts[1]["ts_ms"])
                last_ts = int(pts[-1]["ts_ms"])
                if second_ts - first_ts <= max_seed_gap_ms:
                    continue
                fixed_start_ms = max(0, second_ts - 1_000)
                cur_end_ms = int(t["end_time_ms"])
                fixed_end_ms = last_ts if (last_ts >= fixed_start_ms and cur_end_ms > last_ts + 30_000) else cur_end_ms
                cur.execute(
                    self._sql("UPDATE track_points SET ts_ms = %s WHERE id = %s"),
                    (fixed_start_ms, int(pts[0]["id"])),
                )
                cur.execute(
                    self._sql(
                        """
                        UPDATE trips SET
                            start_time_ms = %s,
                            end_time_ms = %s,
                            updated_at_ms = %s
                        WHERE id = %s
                        """
                    ),
                    (fixed_start_ms, fixed_end_ms, ts_now, tid),
                )
                repaired += 1
            cur.close()
            return repaired

        return self._run_with_retry(_exec)

    def close(self) -> None:
        if self._sqlite_conn is not None:
            self._sqlite_conn.close()
            self._sqlite_conn = None
        to_close: List[Any] = []
        with self._pool_lock:
            to_close = [c for c, _ in self._pg_pool]
            self._pg_pool = []
        for c in to_close:
            self._safe_close_pg(c)

    # ------------------------------------------------------------ 会话持久化（含写穿透缓存）

    def save_session(self, session: LeapSession) -> None:
        session_dict = session.to_dict()
        cipher_text = self.cipher.encrypt_json(session_dict)
        ts = now_ms()

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    INSERT INTO leap_session (id, session_cipher, updated_at_ms)
                    VALUES (1, %s, %s)
                    ON CONFLICT (id) DO UPDATE SET
                        session_cipher = EXCLUDED.session_cipher,
                        updated_at_ms = EXCLUDED.updated_at_ms
                    """
                ),
                (cipher_text, ts),
            )
            cur.close()

        self._run_with_retry(_exec)
        with self._lock:
            self._session_cache_dict = dict(session_dict)
            self._session_cache_loaded = True

    def load_session(self) -> Optional[LeapSession]:
        with self._lock:
            if self._session_cache_loaded:
                return LeapSession.from_dict(dict(self._session_cache_dict)) if self._session_cache_dict else None

        def _exec(conn: Any) -> Optional[str]:
            cur = conn.cursor()
            cur.execute("SELECT session_cipher FROM leap_session WHERE id = 1")
            row = cur.fetchone()
            cur.close()
            return str(row["session_cipher"]) if row else None

        cipher_text = self._run_with_retry(_exec)
        decoded = self.cipher.decrypt_json(cipher_text) if cipher_text else None
        with self._lock:
            self._session_cache_dict = dict(decoded) if decoded else None
            self._session_cache_loaded = True
            return LeapSession.from_dict(dict(decoded)) if decoded else None

    def clear_session(self) -> None:
        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute("DELETE FROM leap_session WHERE id = 1")
            cur.close()

        self._run_with_retry(_exec)
        with self._lock:
            self._session_cache_dict = None
            self._session_cache_loaded = True

    def get_session_with_meta(self) -> Tuple[Optional[Dict[str, Any]], int]:
        """读取解密后的零跑会话字典及其落盘更新时间戳（供双服务热备 LWW 同步防切换 401）。"""
        def _exec(conn: Any) -> Optional[Tuple[str, int]]:
            cur = conn.cursor()
            cur.execute("SELECT session_cipher, updated_at_ms FROM leap_session WHERE id = 1")
            row = cur.fetchone()
            cur.close()
            if not row:
                return None
            return str(row["session_cipher"]), int(row["updated_at_ms"] or 0)

        res = self._run_with_retry(_exec)
        if not res:
            return None, 0
        cipher_text, updated_ms = res
        try:
            decoded = self.cipher.decrypt_json(cipher_text)
            return (dict(decoded) if isinstance(decoded, dict) else None), updated_ms
        except Exception:
            return None, 0

    def sync_session_if_newer(self, incoming_dict: Dict[str, Any], incoming_updated_ms: int) -> bool:
        """当对端主服务的零跑会话更新时，用本库密钥重新 Fernet 加密落盘（保障未来切主备 0 掉线接管）。"""
        if not isinstance(incoming_dict, dict) or incoming_updated_ms <= 0:
            return False
        parsed = LeapSession.from_dict(dict(incoming_dict))
        if not parsed.selected_vin or not parsed.new_auth:
            return False
        _, local_updated_ms = self.get_session_with_meta()
        if incoming_updated_ms <= local_updated_ms:
            return False

        clean_dict = parsed.to_dict()
        cipher_text = self.cipher.encrypt_json(clean_dict)

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    INSERT INTO leap_session (id, session_cipher, updated_at_ms)
                    VALUES (1, %s, %s)
                    ON CONFLICT (id) DO UPDATE SET
                        session_cipher = EXCLUDED.session_cipher,
                        updated_at_ms = EXCLUDED.updated_at_ms
                    """
                ),
                (cipher_text, int(incoming_updated_ms)),
            )
            cur.close()

        with self._write_lock:
            self._run_with_retry(_exec)
        with self._lock:
            self._session_cache_dict = dict(clean_dict)
            self._session_cache_loaded = True
        return True

    # ------------------------------------------------------------ 元数据开关（含写穿透缓存）

    def set_meta(self, key: str, value: str) -> None:
        ts = now_ms()
        str_val = str(value)

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    INSERT INTO tracker_meta (meta_key, meta_value, updated_at_ms)
                    VALUES (%s, %s, %s)
                    ON CONFLICT (meta_key) DO UPDATE SET
                        meta_value = EXCLUDED.meta_value,
                        updated_at_ms = EXCLUDED.updated_at_ms
                    """
                ),
                (key, str_val, ts),
            )
            cur.close()

        self._run_with_retry(_exec)
        with self._lock:
            self._meta_cache[key] = str_val

    def get_meta(self, key: str, default: str = "") -> str:
        with self._lock:
            if key in self._meta_cache:
                return self._meta_cache[key]

        def _exec(conn: Any) -> Optional[str]:
            cur = conn.cursor()
            cur.execute(self._sql("SELECT meta_value FROM tracker_meta WHERE meta_key = %s"), (key,))
            row = cur.fetchone()
            cur.close()
            return str(row["meta_value"]) if row else None

        found = self._run_with_retry(_exec)
        resolved = found if found is not None else default
        with self._lock:
            self._meta_cache[key] = resolved
        return resolved

    # ------------------------------------------------------------ 行程与轨迹点（含热状态缓存）

    def get_active_trip(self, vin: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            if vin in self._active_trip_by_vin:
                cached = self._active_trip_by_vin[vin]
                return dict(cached) if cached is not None else None

        def _exec(conn: Any) -> Optional[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    SELECT * FROM trips
                    WHERE vin = %s AND status = 'active'
                    ORDER BY start_time_ms DESC
                    LIMIT 1
                    """
                ),
                (vin,),
            )
            row = cur.fetchone()
            cur.close()
            return dict(row) if row else None

        loaded = self._run_with_retry(_exec)
        with self._lock:
            self._active_trip_by_vin[vin] = dict(loaded) if loaded is not None else None
        return dict(loaded) if loaded is not None else None

    def get_last_point(self, trip_id: int) -> Optional[Dict[str, Any]]:
        tid = int(trip_id)
        with self._lock:
            if tid in self._last_point_by_trip_id:
                cached = self._last_point_by_trip_id[tid]
                return dict(cached) if cached is not None else None

        def _exec(conn: Any) -> Optional[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    SELECT * FROM track_points
                    WHERE trip_id = %s
                    ORDER BY ts_ms DESC, id DESC
                    LIMIT 1
                    """
                ),
                (tid,),
            )
            row = cur.fetchone()
            cur.close()
            return dict(row) if row else None

        loaded = self._run_with_retry(_exec)
        with self._lock:
            if len(self._last_point_by_trip_id) >= 32:
                self._last_point_by_trip_id.clear()
            self._last_point_by_trip_id[tid] = dict(loaded) if loaded is not None else None
        return dict(loaded) if loaded is not None else None

    def create_trip(
        self,
        vin: str,
        start_time_ms: int,
        start_lat: Optional[float],
        start_lon: Optional[float],
        start_mileage: Optional[float],
        start_soc: Optional[float],
        initial_point: Optional[TelemetrySample] = None,
        start_fuel_soc: Optional[float] = None,
        start_range_km: Optional[float] = None,
        start_cltc_range_km: Optional[float] = None,
    ) -> int:
        ts_now = now_ms()
        init_speed = max(0.0, initial_point.speed_kmh or 0.0) if initial_point else 0.0
        init_count = 1 if (initial_point and initial_point.lat is not None and initial_point.lon is not None) else 0
        eff_fuel_soc = start_fuel_soc if start_fuel_soc is not None else (initial_point.fuel_soc if initial_point else None)

        def _exec(conn: Any) -> int:
            cur = conn.cursor()
            if self.is_sqlite:
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO trips (
                            vin, status, start_time_ms, end_time_ms,
                            start_lat, start_lon, end_lat, end_lon,
                            start_mileage, end_mileage, distance_km,
                            start_soc, end_soc, start_fuel_soc, end_fuel_soc, start_range_km,
                            start_cltc_range_km,
                            max_speed_kmh, point_count,
                            created_at_ms, updated_at_ms
                        ) VALUES (%s, 'active', %s, %s, %s, %s, %s, %s, %s, %s, 0, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """
                    ),
                    (
                        vin,
                        start_time_ms,
                        start_time_ms,
                        start_lat,
                        start_lon,
                        start_lat,
                        start_lon,
                        start_mileage,
                        start_mileage,
                        start_soc,
                        start_soc,
                        eff_fuel_soc,
                        eff_fuel_soc,
                        start_range_km,
                        start_cltc_range_km,
                        init_speed,
                        init_count,
                        ts_now,
                        ts_now,
                    ),
                )
                trip_id = int(cur.lastrowid)
            else:
                cur.execute(
                    """
                    INSERT INTO trips (
                        vin, status, start_time_ms, end_time_ms,
                        start_lat, start_lon, end_lat, end_lon,
                        start_mileage, end_mileage, distance_km,
                        start_soc, end_soc, start_fuel_soc, end_fuel_soc, start_range_km,
                        start_cltc_range_km,
                        max_speed_kmh, point_count,
                        created_at_ms, updated_at_ms
                    ) VALUES (%s, 'active', %s, %s, %s, %s, %s, %s, %s, %s, 0, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    RETURNING id
                    """,
                    (
                        vin,
                        start_time_ms,
                        start_time_ms,
                        start_lat,
                        start_lon,
                        start_lat,
                        start_lon,
                        start_mileage,
                        start_mileage,
                        start_soc,
                        start_soc,
                        eff_fuel_soc,
                        eff_fuel_soc,
                        start_range_km,
                        start_cltc_range_km,
                        init_speed,
                        init_count,
                        ts_now,
                        ts_now,
                    ),
                )
                row = cur.fetchone()
                trip_id = int(row["id"])

            if initial_point and initial_point.lat is not None and initial_point.lon is not None:
                init_thermal = (
                    1
                    if initial_point.battery_thermal_active is True
                    else (0 if initial_point.battery_thermal_active is False else None)
                )
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO track_points (
                            trip_id, vin, ts_ms, lat, lon, speed_kmh, soc, mileage_km, gear, coord_system,
                            voltage_v, current_a, battery_temp_c, interior_temp_c, remaining_range_km, cltc_range_km, thermal_active
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """
                    ),
                    (
                        trip_id,
                        vin,
                        initial_point.ts_ms,
                        initial_point.lat,
                        initial_point.lon,
                        initial_point.speed_kmh,
                        initial_point.soc,
                        initial_point.mileage_km,
                        initial_point.gear,
                        initial_point.coord_system,
                        initial_point.battery_voltage_v,
                        initial_point.battery_current_a,
                        initial_point.min_battery_temp_c,
                        initial_point.interior_temp_c,
                        initial_point.remaining_range_km,
                        initial_point.cltc_range_km,
                        init_thermal,
                    ),
                )
            cur.close()
            return trip_id

        created_id = self._run_with_retry(_exec)
        with self._lock:
            self._active_trip_by_vin[vin] = {
                "id": created_id,
                "vin": vin,
                "status": "active",
                "start_time_ms": start_time_ms,
                "end_time_ms": start_time_ms,
                "start_lat": start_lat,
                "start_lon": start_lon,
                "end_lat": start_lat,
                "end_lon": start_lon,
                "start_mileage": start_mileage,
                "end_mileage": start_mileage,
                "distance_km": 0.0,
                "start_soc": start_soc,
                "end_soc": start_soc,
                "start_fuel_soc": eff_fuel_soc,
                "end_fuel_soc": eff_fuel_soc,
                "start_range_km": start_range_km,
                "start_cltc_range_km": start_cltc_range_km,
                "max_speed_kmh": init_speed,
                "point_count": init_count,
                "created_at_ms": ts_now,
                "updated_at_ms": ts_now,
            }
            if initial_point and initial_point.lat is not None and initial_point.lon is not None:
                init_thermal = (
                    1
                    if initial_point.battery_thermal_active is True
                    else (0 if initial_point.battery_thermal_active is False else None)
                )
                self._last_point_by_trip_id[created_id] = {
                    "trip_id": created_id,
                    "vin": vin,
                    "ts_ms": initial_point.ts_ms,
                    "lat": initial_point.lat,
                    "lon": initial_point.lon,
                    "speed_kmh": initial_point.speed_kmh,
                    "soc": initial_point.soc,
                    "mileage_km": initial_point.mileage_km,
                    "gear": initial_point.gear,
                    "coord_system": initial_point.coord_system,
                    "voltage_v": initial_point.battery_voltage_v,
                    "current_a": initial_point.battery_current_a,
                    "battery_temp_c": initial_point.min_battery_temp_c,
                    "interior_temp_c": initial_point.interior_temp_c,
                    "remaining_range_km": initial_point.remaining_range_km,
                    "cltc_range_km": initial_point.cltc_range_km,
                    "thermal_active": init_thermal,
                }
            else:
                self._last_point_by_trip_id[created_id] = None
        return created_id

    def append_point(
        self,
        trip_id: int,
        sample: TelemetrySample,
        distance_km: Optional[float] = None,
    ) -> None:
        if sample.lat is None or sample.lon is None:
            return
        ts_now = now_ms()
        speed_val = max(0.0, sample.speed_kmh or 0.0)
        thermal_int = (
            1
            if sample.battery_thermal_active is True
            else (0 if sample.battery_thermal_active is False else None)
        )

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    INSERT INTO track_points (
                        trip_id, vin, ts_ms, lat, lon, speed_kmh, soc, mileage_km, gear, coord_system,
                        voltage_v, current_a, battery_temp_c, interior_temp_c, remaining_range_km, cltc_range_km, thermal_active
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """
                ),
                (
                    trip_id,
                    sample.vin,
                    sample.ts_ms,
                    sample.lat,
                    sample.lon,
                    sample.speed_kmh,
                    sample.soc,
                    sample.mileage_km,
                    sample.gear,
                    sample.coord_system,
                    sample.battery_voltage_v,
                    sample.battery_current_a,
                    sample.min_battery_temp_c,
                    sample.interior_temp_c,
                    sample.remaining_range_km,
                    sample.cltc_range_km,
                    thermal_int,
                ),
            )
            cur.execute(
                self._sql(
                    """
                    UPDATE trips SET
                        end_time_ms = CASE WHEN %s > end_time_ms THEN %s ELSE end_time_ms END,
                        start_lat = COALESCE(start_lat, %s),
                        start_lon = COALESCE(start_lon, %s),
                        end_lat = %s,
                        end_lon = %s,
                        start_mileage = COALESCE(start_mileage, %s),
                        end_mileage = COALESCE(%s, end_mileage),
                        distance_km = CASE WHEN %s IS NOT NULL THEN %s ELSE distance_km END,
                        start_soc = COALESCE(start_soc, %s),
                        end_soc = COALESCE(%s, end_soc),
                        start_fuel_soc = COALESCE(start_fuel_soc, %s),
                        end_fuel_soc = COALESCE(%s, end_fuel_soc),
                        max_speed_kmh = CASE WHEN %s > max_speed_kmh THEN %s ELSE max_speed_kmh END,
                        point_count = point_count + 1,
                        updated_at_ms = %s
                    WHERE id = %s
                    """
                ),
                (
                    sample.ts_ms,
                    sample.ts_ms,
                    sample.lat,
                    sample.lon,
                    sample.lat,
                    sample.lon,
                    sample.mileage_km,
                    sample.mileage_km,
                    distance_km,
                    distance_km,
                    sample.soc,
                    sample.soc,
                    sample.fuel_soc,
                    sample.fuel_soc,
                    speed_val,
                    speed_val,
                    ts_now,
                    trip_id,
                ),
            )
            cur.close()

        self._run_with_retry(_exec)
        tid = int(trip_id)
        with self._lock:
            self._last_point_by_trip_id[tid] = {
                "trip_id": tid,
                "vin": sample.vin,
                "ts_ms": sample.ts_ms,
                "lat": sample.lat,
                "lon": sample.lon,
                "speed_kmh": sample.speed_kmh,
                "soc": sample.soc,
                "mileage_km": sample.mileage_km,
                "gear": sample.gear,
                "coord_system": sample.coord_system,
                "voltage_v": sample.battery_voltage_v,
                "current_a": sample.battery_current_a,
                "battery_temp_c": sample.min_battery_temp_c,
                "interior_temp_c": sample.interior_temp_c,
                "remaining_range_km": sample.remaining_range_km,
                "cltc_range_km": sample.cltc_range_km,
                "thermal_active": thermal_int,
            }
            cached_trip = self._active_trip_by_vin.get(sample.vin)
            if cached_trip is not None and int(cached_trip.get("id") or 0) == tid:
                updated = dict(cached_trip)
                updated["end_time_ms"] = max(int(updated.get("end_time_ms") or 0), sample.ts_ms)
                if updated.get("start_lat") is None:
                    updated["start_lat"] = sample.lat
                if updated.get("start_lon") is None:
                    updated["start_lon"] = sample.lon
                updated["end_lat"] = sample.lat
                updated["end_lon"] = sample.lon
                if updated.get("start_mileage") is None:
                    updated["start_mileage"] = sample.mileage_km
                if sample.mileage_km is not None:
                    updated["end_mileage"] = sample.mileage_km
                if distance_km is not None:
                    updated["distance_km"] = distance_km
                if updated.get("start_soc") is None:
                    updated["start_soc"] = sample.soc
                if sample.soc is not None:
                    updated["end_soc"] = sample.soc
                if updated.get("start_fuel_soc") is None:
                    updated["start_fuel_soc"] = sample.fuel_soc
                if sample.fuel_soc is not None:
                    updated["end_fuel_soc"] = sample.fuel_soc
                updated["max_speed_kmh"] = max(float(updated.get("max_speed_kmh") or 0.0), speed_val)
                updated["point_count"] = int(updated.get("point_count") or 0) + 1
                updated["updated_at_ms"] = ts_now
                self._active_trip_by_vin[sample.vin] = updated

    def backfill_trip_start_range(self, trip_id: int, range_km: Optional[float], vin: Optional[str] = None) -> bool:
        """无信号出发首帧缺表显续航时，用采到的第一个有效续航回填起始表显续航（只填一次）。"""
        if range_km is None:
            return False
        try:
            val = float(range_km)
        except (TypeError, ValueError):
            return False
        if val <= 0:
            return False
        tid = int(trip_id)
        val = round(val, 1)

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute(
                self._sql("UPDATE trips SET start_range_km = %s WHERE id = %s AND start_range_km IS NULL"),
                (val, tid),
            )
            cur.close()

        self._run_with_retry(_exec)
        with self._lock:
            cached = self._active_trip_by_vin.get(vin) if vin else None
            if cached is not None and int(cached.get("id") or 0) == tid and cached.get("start_range_km") is None:
                updated = dict(cached)
                updated["start_range_km"] = val
                if vin:
                    self._active_trip_by_vin[vin] = updated
        return True

    def backfill_trip_start_cltc_range(self, trip_id: int, range_km: Optional[float], vin: Optional[str] = None) -> bool:
        """无信号出发首帧缺 CLTC 续航时，用采到的第一个有效 3257 值回填起始 CLTC 续航（只填一次）。"""
        if range_km is None:
            return False
        try:
            val = float(range_km)
        except (TypeError, ValueError):
            return False
        if val <= 0:
            return False
        tid = int(trip_id)
        val = round(val, 1)

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute(
                self._sql("UPDATE trips SET start_cltc_range_km = %s WHERE id = %s AND start_cltc_range_km IS NULL"),
                (val, tid),
            )
            cur.close()

        self._run_with_retry(_exec)
        with self._lock:
            cached = self._active_trip_by_vin.get(vin) if vin else None
            if cached is not None and int(cached.get("id") or 0) == tid and cached.get("start_cltc_range_km") is None:
                updated = dict(cached)
                updated["start_cltc_range_km"] = val
                if vin:
                    self._active_trip_by_vin[vin] = updated
        return True

    def update_active_trip_telemetry(
        self,
        trip_id: int,
        vin: str,
        end_mileage: Optional[float] = None,
        end_soc: Optional[float] = None,
        distance_km: Optional[float] = None,
        end_fuel_soc: Optional[float] = None,
    ) -> bool:
        """在无新轨迹点写入（如地库无 GPS 或驻车冷却期电量/里程收敛）时，按需轻量刷新 active 行程终点遥测。"""
        tid = int(trip_id)
        with self._lock:
            cached_trip = self._active_trip_by_vin.get(vin)
            if cached_trip is not None and int(cached_trip.get("id") or 0) == tid:
                same_mileage = end_mileage is None or cached_trip.get("end_mileage") == end_mileage
                same_soc = end_soc is None or cached_trip.get("end_soc") == end_soc
                same_dist = distance_km is None or cached_trip.get("distance_km") == distance_km
                same_fuel = end_fuel_soc is None or cached_trip.get("end_fuel_soc") == end_fuel_soc
                if same_mileage and same_soc and same_dist and same_fuel:
                    return False

        ts_now = now_ms()

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    UPDATE trips SET
                        end_mileage = COALESCE(%s, end_mileage),
                        end_soc = COALESCE(%s, end_soc),
                        end_fuel_soc = COALESCE(%s, end_fuel_soc),
                        distance_km = CASE WHEN %s IS NOT NULL THEN %s ELSE distance_km END,
                        updated_at_ms = %s
                    WHERE id = %s AND status = 'active'
                    """
                ),
                (
                    end_mileage,
                    end_soc,
                    end_fuel_soc,
                    distance_km,
                    distance_km,
                    ts_now,
                    tid,
                ),
            )
            cur.close()

        self._run_with_retry(_exec)
        with self._lock:
            cached_trip = self._active_trip_by_vin.get(vin)
            if cached_trip is not None and int(cached_trip.get("id") or 0) == tid:
                updated = dict(cached_trip)
                if end_mileage is not None:
                    updated["end_mileage"] = end_mileage
                if end_soc is not None:
                    updated["end_soc"] = end_soc
                if end_fuel_soc is not None:
                    updated["end_fuel_soc"] = end_fuel_soc
                if distance_km is not None:
                    updated["distance_km"] = distance_km
                updated["updated_at_ms"] = ts_now
                self._active_trip_by_vin[vin] = updated
        return True

    def complete_trip(
        self,
        trip_id: int,
        end_time_ms: int,
        end_mileage: Optional[float] = None,
        end_soc: Optional[float] = None,
        distance_km: Optional[float] = None,
        end_fuel_soc: Optional[float] = None,
        end_range_km: Optional[float] = None,
        end_cltc_range_km: Optional[float] = None,
        energy_kwh: Optional[float] = None,
    ) -> None:
        ts_now = now_ms()

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    UPDATE trips SET
                        status = 'completed',
                        end_time_ms = CASE WHEN %s > end_time_ms THEN %s ELSE end_time_ms END,
                        end_mileage = COALESCE(%s, end_mileage),
                        end_soc = COALESCE(%s, end_soc),
                        end_fuel_soc = COALESCE(%s, end_fuel_soc),
                        end_range_km = COALESCE(%s, end_range_km),
                        end_cltc_range_km = COALESCE(%s, end_cltc_range_km),
                        energy_kwh = COALESCE(%s, energy_kwh),
                        distance_km = CASE WHEN %s IS NOT NULL THEN %s ELSE distance_km END,
                        updated_at_ms = %s
                    WHERE id = %s
                    """
                ),
                (
                    end_time_ms,
                    end_time_ms,
                    end_mileage,
                    end_soc,
                    end_fuel_soc,
                    end_range_km,
                    end_cltc_range_km,
                    energy_kwh,
                    distance_km,
                    distance_km,
                    ts_now,
                    trip_id,
                ),
            )
            cur.close()

        self._run_with_retry(_exec)
        tid = int(trip_id)
        with self._lock:
            self._last_point_by_trip_id.pop(tid, None)
            self._has_pending_ec_by_vin.clear()
            for k, v in list(self._active_trip_by_vin.items()):
                if v is not None and int(v.get("id") or 0) == tid:
                    self._active_trip_by_vin.pop(k, None)

    def delete_trip(self, trip_id: int) -> bool:
        tid = int(trip_id)
        ts_now = now_ms()

        def _exec(conn: Any) -> bool:
            cur = conn.cursor()
            cur.execute(self._sql("SELECT vin, start_time_ms FROM trips WHERE id = %s"), (tid,))
            row = cur.fetchone()
            t_vin = str(row["vin"] or "").strip() if row else ""
            s_ms = int(row["start_time_ms"] or 0) if row else 0
            cur.execute(self._sql("DELETE FROM trips WHERE id = %s"), (tid,))
            deleted = cur.rowcount > 0
            if deleted and t_vin and s_ms > 0:
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO deleted_trips (vin, start_time_ms, deleted_at_ms)
                        VALUES (%s, %s, %s)
                        ON CONFLICT (vin, start_time_ms) DO UPDATE SET
                            deleted_at_ms = EXCLUDED.deleted_at_ms
                        """
                    ),
                    (t_vin, s_ms, ts_now),
                )
                cur.execute(
                    self._sql(
                        """
                        DELETE FROM deleted_trips
                        WHERE vin = %s AND start_time_ms NOT IN (
                            SELECT start_time_ms FROM deleted_trips
                            WHERE vin = %s
                            ORDER BY deleted_at_ms DESC
                            LIMIT 500
                        )
                        """
                    ),
                    (t_vin, t_vin),
                )
            cur.close()
            return deleted

        with self._write_lock:
            deleted = self._run_with_retry(_exec)
        with self._lock:
            self._last_point_by_trip_id.pop(tid, None)
            for k, v in list(self._active_trip_by_vin.items()):
                if v is not None and int(v.get("id") or 0) == tid:
                    self._active_trip_by_vin.pop(k, None)
        return deleted

    def list_trips(
        self,
        vin: Optional[str] = None,
        limit: int = 50,
        before_start_ms: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        safe_limit = max(1, min(int(limit), 500))
        safe_before = int(before_start_ms) if (before_start_ms is not None and int(before_start_ms) > 0) else None

        def _exec(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            if vin and safe_before is not None:
                cur.execute(
                    self._sql(
                        """
                        SELECT * FROM trips
                        WHERE vin = %s AND start_time_ms < %s
                        ORDER BY start_time_ms DESC
                        LIMIT %s
                        """
                    ),
                    (vin, safe_before, safe_limit),
                )
            elif vin:
                cur.execute(
                    self._sql(
                        """
                        SELECT * FROM trips
                        WHERE vin = %s
                        ORDER BY start_time_ms DESC
                        LIMIT %s
                        """
                    ),
                    (vin, safe_limit),
                )
            elif safe_before is not None:
                cur.execute(
                    self._sql(
                        """
                        SELECT * FROM trips
                        WHERE start_time_ms < %s
                        ORDER BY start_time_ms DESC
                        LIMIT %s
                        """
                    ),
                    (safe_before, safe_limit),
                )
            else:
                cur.execute(
                    self._sql(
                        """
                        SELECT * FROM trips
                        ORDER BY start_time_ms DESC
                        LIMIT %s
                        """
                    ),
                    (safe_limit,),
                )
            rows = [dict(r) for r in cur.fetchall()]
            # 历史行程缺起止表显续航 / CLTC 续航时，按完全相同的口径从真实落库数据补齐并写回：
            # 结束值取末轨迹点或紧随其后的驻车归档起点，起始值取首轨迹点或出发前紧邻驻车的终点。
            # CLTC 只取真实保存的 3257 值，缺失时保持 None，不借用表显续航推算。
            for row in rows:
                tid = int(row.get("id") or 0)
                if tid <= 0:
                    continue
                for field, pt_col, pd_col, is_end in (
                    ("end_range_km", "remaining_range_km", "start_range_km", True),
                    ("end_cltc_range_km", "cltc_range_km", "start_cltc_range_km", True),
                    ("start_range_km", "remaining_range_km", "COALESCE(end_range_km, start_range_km)", False),
                    ("start_cltc_range_km", "cltc_range_km", "COALESCE(end_cltc_range_km, start_cltc_range_km)", False),
                ):
                    if row.get(field) is not None:
                        continue
                    if is_end and str(row.get("status") or "") != "completed":
                        continue
                    ts_ref = int(row.get("end_time_ms" if is_end else "start_time_ms") or 0)
                    if ts_ref <= 0:
                        continue
                    cand = None
                    order = "DESC" if is_end else "ASC"
                    try:
                        cur.execute(
                            self._sql(
                                f"""
                                SELECT {pt_col} FROM track_points
                                WHERE trip_id = %s AND {pt_col} IS NOT NULL AND {pt_col} > 0
                                ORDER BY ts_ms {order} LIMIT 1
                                """
                            ),
                            (tid,),
                        )
                        r = cur.fetchone()
                        if r and r[0] is not None and float(r[0]) > 0:
                            cand = float(r[0])
                    except Exception:
                        pass
                    if cand is None:
                        try:
                            if is_end:
                                sql = f"""
                                    SELECT {pd_col} FROM parked_drain_logs
                                    WHERE vin = %s AND start_time_ms >= %s AND start_time_ms <= %s
                                      AND {pd_col} IS NOT NULL
                                    ORDER BY start_time_ms ASC LIMIT 1
                                """
                                args = (row.get("vin"), ts_ref - 60_000, ts_ref + 15 * 60_000)
                            else:
                                sql = f"""
                                    SELECT {pd_col} FROM parked_drain_logs
                                    WHERE vin = %s AND start_time_ms <= %s AND end_time_ms >= %s
                                      AND {pd_col} IS NOT NULL
                                    ORDER BY end_time_ms DESC LIMIT 1
                                """
                                args = (row.get("vin"), ts_ref, ts_ref - 2 * 3_600_000)
                            cur.execute(self._sql(sql), args)
                            r = cur.fetchone()
                            if r and r[0] is not None and float(r[0]) > 0:
                                cand = float(r[0])
                        except Exception:
                            pass
                    if cand is not None:
                        row[field] = cand
                        try:
                            cur.execute(
                                self._sql(f"UPDATE trips SET {field} = %s WHERE id = %s AND {field} IS NULL"),
                                (cand, tid),
                            )
                        except Exception:
                            pass
            cur.close()
            # 历史行程没有 energy_kwh 列时按官方分项能耗或 SOC 差 × 电池容量现算，
            # 让行程详情的「估算耗电 / 百公里电耗」无需用户手动设置容量即可显示。
            for row in rows:
                if row.get("energy_kwh") is not None:
                    continue
                official = [float(row[k]) for k in ("driver_ec_kwh", "ac_ec_kwh", "other_ec_kwh") if row.get(k) is not None]
                if official:
                    row["energy_kwh"] = round(sum(official), 2)
                    continue
                s_soc, e_soc = row.get("start_soc"), row.get("end_soc")
                if s_soc is None or e_soc is None:
                    continue
                drop = float(s_soc) - float(e_soc)
                if not (0.0 < drop < 100.0):
                    continue
                try:
                    from leap_client import estimate_battery_capacity_kwh
                    cap = self.get_cached_battery_capacity_kwh(str(row.get("vin") or ""))
                    if cap is None or not (10.0 <= cap <= 200.0):
                        cap = estimate_battery_capacity_kwh("", has_fuel=row.get("end_fuel_soc") is not None)
                    row["energy_kwh"] = round(drop / 100.0 * float(cap), 2)
                except Exception:
                    pass
            # 采样比率：实际成功轮询次数（历史行程回退轨迹点数）/ 按行车采样间隔应采次数
            for row in rows:
                s_ms = int(row.get("start_time_ms") or 0)
                e_ms = int(row.get("end_time_ms") or 0)
                if str(row.get("status") or "") == "active":
                    e_ms = max(e_ms, now_ms())
                actual = int(row.get("sample_count") or 0)
                if actual <= 0:
                    actual = int(row.get("point_count") or 0)
                ratio = self.calc_sample_ratio(actual, max(0, e_ms - s_ms), TRIP_SAMPLE_INTERVAL_SEC)
                row["sample_count"] = ratio["sample_count"] or 0
                row["expected_sample_count"] = ratio["expected_sample_count"]
                row["sample_ratio_pct"] = ratio["sample_ratio_pct"]
            # 静止等待时间（秒）：相邻轨迹点速度均为 0 且间隔 ≤ 3 分钟的累计时长（与 App 口径一致）
            trip_ids = [int(r["id"]) for r in rows if r.get("id") is not None]
            idle_by_trip: Dict[int, int] = {}
            if trip_ids:
                ids_sql = ",".join(["%s"] * len(trip_ids))
                cur = conn.cursor()
                try:
                    cur.execute(
                        self._sql(
                            f"SELECT trip_id, ts_ms, speed_kmh FROM track_points "
                            f"WHERE trip_id IN ({ids_sql}) ORDER BY trip_id, ts_ms"
                        ),
                        tuple(trip_ids),
                    )
                    prev_by_trip: Dict[int, tuple] = {}
                    for tp in cur.fetchall():
                        tid = int(tp["trip_id"])
                        ts = int(tp["ts_ms"])
                        spd = tp["speed_kmh"]
                        prev = prev_by_trip.get(tid)
                        if (prev and spd is not None and prev[1] is not None
                                and float(spd) == 0.0 and float(prev[1]) == 0.0):
                            dt = ts - int(prev[0])
                            if 0 < dt <= 180_000:
                                idle_by_trip[tid] = idle_by_trip.get(tid, 0) + dt
                        prev_by_trip[tid] = (ts, spd)
                except Exception:
                    idle_by_trip = {}
                finally:
                    cur.close()
            for row in rows:
                row["idle_wait_sec"] = round(idle_by_trip.get(int(row.get("id") or 0), 0) / 1000.0, 1)
            # 预估费用 = 估算耗电 × 行程开始前最近一次充电的有效电价（与充电账本同口径）
            prices_by_vin: Dict[str, List[tuple]] = {}
            vins = sorted({str(r.get("vin") or "") for r in rows if r.get("vin")})
            if vins:
                vin_sql = ",".join(["%s"] * len(vins))
                cur = conn.cursor()
                try:
                    cur.execute(
                        self._sql(
                            f"SELECT vin, start_time_ms, is_fast_charge, ext_json FROM charge_cycles "
                            f"WHERE vin IN ({vin_sql}) ORDER BY start_time_ms DESC"
                        ),
                        tuple(vins),
                    )
                    for cr in cur.fetchall():
                        ext = {}
                        try:
                            raw_ext = cr["ext_json"]
                            if isinstance(raw_ext, str) and raw_ext.strip():
                                loaded = json.loads(raw_ext)
                                if isinstance(loaded, dict):
                                    ext = loaded
                        except Exception:
                            ext = {}
                        price = self._cycle_price_per_kwh({"is_fast_charge": cr["is_fast_charge"], "ext": ext})
                        if price is not None:
                            eff = ext.get("charge_efficiency_pct")
                            try:
                                eff = float(eff) if eff is not None else None
                            except (TypeError, ValueError):
                                eff = None
                            if eff is None or not (50.0 <= eff <= 100.0):
                                eff = self.get_charge_efficiency(str(cr["vin"]), bool(cr["is_fast_charge"]))
                            prices_by_vin.setdefault(str(cr["vin"]), []).append((int(cr["start_time_ms"]), float(price), eff))
                except Exception:
                    prices_by_vin = {}
                finally:
                    cur.close()
            for row in rows:
                official = [float(row[k]) for k in ("driver_ec_kwh", "ac_ec_kwh", "other_ec_kwh") if row.get(k) is not None]
                est_kwh = round(sum(official), 2) if official else row.get("energy_kwh")
                last_price, last_eff = None, None
                for p_time, p_val, p_eff in prices_by_vin.get(str(row.get("vin") or ""), []):
                    if p_time <= int(row.get("start_time_ms") or 0):
                        last_price, last_eff = p_val, p_eff
                        break
                row["est_cost_cny"] = (
                    round(float(est_kwh) * 100.0 / last_eff * last_price, 2)
                    if (est_kwh is not None and float(est_kwh) > 0 and last_price is not None and last_eff) else None
                )
            return rows

        return self._run_with_retry(_exec)

    def list_trips_pending_ec(
        self,
        vin: str,
        max_attempts: int = 3,
        min_retry_gap_ms: int = 60_000,
        limit: int = 6,
    ) -> List[Dict[str, Any]]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return []
        with self._lock:
            if self._has_pending_ec_by_vin.get(clean_vin) is False:
                return []

        safe_limit = max(1, min(int(limit), 50))
        safe_max_attempts = max(1, int(max_attempts))
        ts_now = now_ms()

        def _exec(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    SELECT id, vin, start_time_ms, end_time_ms, distance_km, ec_checked_count, ec_checked_at_ms
                    FROM trips
                    WHERE vin = %s
                      AND status = 'completed'
                      AND driver_ec_kwh IS NULL
                      AND ac_ec_kwh IS NULL
                      AND other_ec_kwh IS NULL
                      AND COALESCE(ec_checked_count, 0) < %s
                      AND end_time_ms > start_time_ms
                    ORDER BY start_time_ms DESC
                    LIMIT %s
                    """
                ),
                (clean_vin, safe_max_attempts, safe_limit),
            )
            fetched = [dict(r) for r in cur.fetchall()]
            cur.close()
            return fetched

        all_pending = self._run_with_retry(_exec)
        if not all_pending:
            with self._lock:
                self._has_pending_ec_by_vin[clean_vin] = False
            return []

        with self._lock:
            self._has_pending_ec_by_vin[clean_vin] = True
        return [
            r
            for r in all_pending
            if ts_now - int(r.get("ec_checked_at_ms") or 0) >= max(0, int(min_retry_gap_ms))
        ]

    def save_trip_energy_composition(
        self,
        trip_id: int,
        driver_ec_kwh: Optional[float],
        ac_ec_kwh: Optional[float],
        other_ec_kwh: Optional[float],
        settled: bool,
    ) -> None:
        tid = int(trip_id)
        ts_now = now_ms()

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            if settled:
                cur.execute(
                    self._sql(
                        """
                        UPDATE trips SET
                            driver_ec_kwh = %s,
                            ac_ec_kwh = %s,
                            other_ec_kwh = %s,
                            ec_checked_count = 99,
                            ec_checked_at_ms = %s,
                            updated_at_ms = %s
                        WHERE id = %s
                        """
                    ),
                    (driver_ec_kwh, ac_ec_kwh, other_ec_kwh, ts_now, ts_now, tid),
                )
            else:
                cur.execute(
                    self._sql(
                        """
                        UPDATE trips SET
                            driver_ec_kwh = CASE WHEN driver_ec_kwh = 0 THEN NULL ELSE driver_ec_kwh END,
                            ac_ec_kwh = CASE WHEN ac_ec_kwh = 0 THEN NULL ELSE ac_ec_kwh END,
                            other_ec_kwh = CASE WHEN other_ec_kwh = 0 THEN NULL ELSE other_ec_kwh END,
                            ec_checked_count = COALESCE(ec_checked_count, 0) + 1,
                            ec_checked_at_ms = %s
                        WHERE id = %s
                        """
                    ),
                    (ts_now, tid),
                )
            cur.close()

        with self._write_lock:
            self._run_with_retry(_exec)

    def reset_zero_trip_energy_composition(self) -> int:
        """一次性自愈：把历史被误封存的三项全 0 能耗分项清回 NULL 并重置重试计数。"""
        def _exec(conn: Any) -> int:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    UPDATE trips SET
                        driver_ec_kwh = NULL,
                        ac_ec_kwh = NULL,
                        other_ec_kwh = NULL,
                        ec_checked_count = 0,
                        ec_checked_at_ms = 0
                    WHERE driver_ec_kwh = 0 AND ac_ec_kwh = 0 AND other_ec_kwh = 0
                    """
                )
            )
            affected = int(cur.rowcount or 0)
            cur.close()
            return affected

        with self._write_lock:
            return int(self._run_with_retry(_exec))

    def query_tracks(
        self,
        trip_id: Optional[int] = None,
        vin: Optional[str] = None,
        start_ms: Optional[int] = None,
        end_ms: Optional[int] = None,
        pad_ms: int = 60_000,
        max_points: int = 5000,
        after_ts_ms: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        safe_limit = max(1, min(int(max_points), 10_000))
        safe_pad = max(0, min(int(pad_ms), 10 * 60 * 1000))
        safe_after = int(after_ts_ms) if (after_ts_ms is not None and int(after_ts_ms) > 0) else None

        # 实时追点内存短路：若当前活跃行程的最新点时间戳尚未超过客户端已持有的 after_ts_ms，直接 0 数据库查询秒回空列表
        if trip_id is not None and safe_after is not None:
            tid = int(trip_id)
            with self._lock:
                if tid in self._last_point_by_trip_id:
                    cached_last = self._last_point_by_trip_id[tid]
                    if cached_last is None or int(cached_last.get("ts_ms") or 0) <= safe_after:
                        return []

        select_cols = (
            "trip_id, ts_ms, lat, lon, speed_kmh, soc, mileage_km, gear, coord_system, "
            "voltage_v, current_a, battery_temp_c, interior_temp_c, thermal_active"
        )
        optional_battery_cols = ("voltage_v", "current_a", "battery_temp_c", "interior_temp_c", "thermal_active")

        def _exec(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            if trip_id is not None and safe_after is not None:
                cur.execute(
                    self._sql(
                        f"""
                        SELECT {select_cols}
                        FROM track_points
                        WHERE trip_id = %s AND ts_ms > %s
                        ORDER BY ts_ms ASC, id ASC
                        LIMIT %s
                        """
                    ),
                    (int(trip_id), safe_after, safe_limit),
                )
            elif trip_id is not None:
                cur.execute(
                    self._sql(
                        f"""
                        SELECT {select_cols}
                        FROM track_points
                        WHERE trip_id = %s
                        ORDER BY ts_ms ASC, id ASC
                        LIMIT %s
                        """
                    ),
                    (int(trip_id), safe_limit),
                )
            elif vin and start_ms is not None and end_ms is not None:
                cur.execute(
                    self._sql(
                        f"""
                        SELECT {select_cols}
                        FROM track_points
                        WHERE vin = %s AND ts_ms >= %s AND ts_ms <= %s
                        ORDER BY ts_ms ASC, id ASC
                        LIMIT %s
                        """
                    ),
                    (vin, start_ms - safe_pad, end_ms + safe_pad, safe_limit),
                )
            elif vin:
                cur.execute(
                    self._sql(
                        f"""
                        SELECT {select_cols}
                        FROM track_points
                        WHERE vin = %s
                        ORDER BY ts_ms DESC, id DESC
                        LIMIT %s
                        """
                    ),
                    (vin, safe_limit),
                )
            else:
                cur.close()
                return []

            rows: List[Dict[str, Any]] = []
            for r in cur.fetchall():
                item = dict(r)
                for opt_key in optional_battery_cols:
                    if item.get(opt_key) is None:
                        item.pop(opt_key, None)
                rows.append(item)
            cur.close()
            if trip_id is None and (start_ms is None or end_ms is None):
                rows.reverse()
            return rows

        return self._run_with_retry(_exec)

    def query_tracks_overlay(
        self,
        trip_ids: List[int],
        max_points: int = 30000,
        min_move_m: float = 5.0,
    ) -> Dict[str, Any]:
        """多次轨迹叠加专用：只读本地 track_points 表，返回精简 [lat, lon, speed_kmh] 数组。

        不访问零跑官方云接口。先做相邻点空间去重（默认 5 米），再按各行程点数占比分配
        预算做等间隔降采样，保证返回总点数不超过 max_points（硬顶 30000）；保留车速
        供前端按与单次行程一致的车速色阶叠加着色。
        """
        clean_ids: List[int] = []
        seen = set()
        for tid in (trip_ids or []):
            try:
                v = int(tid)
            except (TypeError, ValueError):
                continue
            if v > 0 and v not in seen:
                seen.add(v)
                clean_ids.append(v)
        clean_ids = clean_ids[:200]
        if not clean_ids:
            return {"trips": [], "raw_points": 0, "points": 0, "downsampled": False}

        budget = max(1, min(int(max_points), 30000))
        placeholders = ",".join(["%s"] * len(clean_ids))

        def _exec(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    "SELECT trip_id, ts_ms, lat, lon, speed_kmh FROM track_points "
                    f"WHERE trip_id IN ({placeholders}) ORDER BY trip_id ASC, ts_ms ASC, id ASC"
                ),
                tuple(clean_ids),
            )
            rows = [dict(r) for r in cur.fetchall()]
            cur.close()
            return rows

        rows = self._run_with_retry(_exec)
        grouped: Dict[int, List[Tuple[float, float, float]]] = {}
        for r in rows:
            try:
                tid = int(r["trip_id"])
                lat = float(r["lat"])
                lon = float(r["lon"])
            except (TypeError, ValueError, KeyError):
                continue
            if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
                continue
            try:
                spd = max(0.0, float(r.get("speed_kmh") or 0.0))
            except (TypeError, ValueError):
                spd = 0.0
            pts = grouped.setdefault(tid, [])
            if pts:
                plat, plon, _ = pts[-1]
                if haversine_km(plat, plon, lat, lon) * 1000.0 < min_move_m:
                    continue
            pts.append((lat, lon, spd))

        raw_points = sum(len(v) for v in grouped.values())
        if raw_points <= budget:
            trips = [
                {
                    "trip_id": tid,
                    "points": [[round(a, 6), round(b, 6), round(c, 1)] for a, b, c in grouped.get(tid, [])],
                }
                for tid in clean_ids
            ]
            return {
                "trips": trips,
                "raw_points": raw_points,
                "points": raw_points,
                "downsampled": False,
            }

        counts = {tid: len(grouped.get(tid, [])) for tid in clean_ids}
        keeps: Dict[int, int] = {}
        allocated = 0
        for tid in clean_ids:
            k = int(round(counts[tid] * budget / raw_points))
            k = max(1, min(k, counts[tid]))
            keeps[tid] = k
            allocated += k
        order = sorted(clean_ids, key=lambda x: counts.get(x, 0), reverse=True)
        while allocated > budget:
            changed = False
            for tid in order:
                if keeps[tid] > 1:
                    keeps[tid] -= 1
                    allocated -= 1
                    changed = True
                    if allocated <= budget:
                        break
            if not changed:
                break
        while allocated < budget:
            changed = False
            for tid in order:
                if keeps[tid] < counts.get(tid, 0):
                    keeps[tid] += 1
                    allocated += 1
                    changed = True
                    if allocated >= budget:
                        break
            if not changed:
                break

        trips: List[Dict[str, Any]] = []
        total_out = 0
        for tid in clean_ids:
            pts = grouped.get(tid, [])
            k = keeps.get(tid, 0)
            if not pts or k <= 0:
                continue
            if k >= len(pts):
                sampled = pts
            elif k == 1:
                sampled = [pts[0], pts[-1]] if len(pts) >= 2 else [pts[0]]
            else:
                step = (len(pts) - 1) / float(k - 1)
                sampled = [pts[int(round(i * step))] for i in range(k)]
                sampled[-1] = pts[-1]
            trips.append(
                {
                    "trip_id": tid,
                    "points": [[round(a, 6), round(b, 6), round(c, 1)] for a, b, c in sampled],
                }
            )
            total_out += len(sampled)
        return {
            "trips": trips,
            "raw_points": raw_points,
            "points": total_out,
            "downsampled": True,
        }

    def get_stats(self, vin: Optional[str] = None) -> Dict[str, Any]:
        def _exec(conn: Any) -> Dict[str, Any]:
            cur = conn.cursor()
            if vin:
                cur.execute(
                    self._sql("SELECT COUNT(*) AS cnt, MAX(updated_at_ms) AS latest FROM trips WHERE vin = %s"),
                    (vin,),
                )
                trip_row = cur.fetchone()
                cur.execute(
                    self._sql("SELECT COUNT(*) AS cnt, MAX(ts_ms) AS latest FROM track_points WHERE vin = %s"),
                    (vin,),
                )
                pt_row = cur.fetchone()
            else:
                cur.execute("SELECT COUNT(*) AS cnt, MAX(updated_at_ms) AS latest FROM trips")
                trip_row = cur.fetchone()
                cur.execute("SELECT COUNT(*) AS cnt, MAX(ts_ms) AS latest FROM track_points")
                pt_row = cur.fetchone()

            stats: Dict[str, Any] = {
                "backend": "sqlite" if self.is_sqlite else "postgresql",
                "trip_count": int(trip_row["cnt"] or 0) if trip_row else 0,
                "point_count": int(pt_row["cnt"] or 0) if pt_row else 0,
                "latest_point_ts_ms": int(pt_row["latest"] or 0) if pt_row else 0,
            }

            if self.is_sqlite:
                cur.execute("PRAGMA page_count")
                pc_row = cur.fetchone()
                cur.execute("PRAGMA page_size")
                ps_row = cur.fetchone()
                page_count = int(pc_row[0] or 0) if pc_row else 0
                page_size = int(ps_row[0] or 0) if ps_row else 0
                pragma_bytes = page_count * page_size
                file_sum_bytes = 0
                if self._sqlite_file_path:
                    for suffix in ("", "-wal", "-shm"):
                        try:
                            st_res = os.stat(self._sqlite_file_path + suffix)
                            file_sum_bytes += max(0, int(st_res.st_size))
                        except OSError:
                            pass
                    parent_dir = os.path.dirname(self._sqlite_file_path) or "."
                    try:
                        usage = shutil.disk_usage(parent_dir)
                        total_b = int(usage.total)
                        used_b = int(usage.used)
                        free_b = int(usage.free)
                        if total_b > 0:
                            stats["disk_total_bytes"] = total_b
                            stats["disk_used_bytes"] = max(0, used_b)
                            stats["disk_free_bytes"] = max(0, free_b)
                            stats["disk_usage_pct"] = round(
                                min(100.0, max(0.0, (float(used_b) / float(total_b)) * 100.0)),
                                2,
                            )
                            norm_p = self._sqlite_file_path.replace("\\", "/")
                            stats["volume_kind"] = (
                                "persistent_workspace" if norm_p.startswith("/mnt/workspace/") else "local_disk"
                            )
                    except OSError:
                        pass
                db_bytes = max(pragma_bytes, file_sum_bytes)
                stats["db_size_bytes"] = db_bytes
                stats["db_size_mb"] = round(db_bytes / (1024.0 * 1024.0), 2)
            else:
                cur.execute(
                    """
                    SELECT
                        pg_database_size(current_database()) AS db_bytes,
                        COALESCE(pg_total_relation_size(to_regclass('trips')), 0) AS trips_bytes,
                        COALESCE(pg_total_relation_size(to_regclass('track_points')), 0) AS track_points_bytes,
                        COALESCE(pg_total_relation_size(to_regclass('leap_session')), 0)
                            + COALESCE(pg_total_relation_size(to_regclass('tracker_meta')), 0)
                            + COALESCE(pg_total_relation_size(to_regclass('charge_cycles')), 0)
                            + COALESCE(pg_total_relation_size(to_regclass('charge_anchors')), 0)
                            + COALESCE(pg_total_relation_size(to_regclass('charge_price_configs')), 0)
                            + COALESCE(pg_total_relation_size(to_regclass('vehicle_profiles')), 0)
                            + COALESCE(pg_total_relation_size(to_regclass('parked_drain_logs')), 0)
                            + COALESCE(pg_total_relation_size(to_regclass('vehicle_health_snapshots')), 0) AS meta_bytes
                    """
                )
                sz_row = cur.fetchone() or {}
                db_bytes = int(sz_row.get("db_bytes") or 0)
                trips_bytes = int(sz_row.get("trips_bytes") or 0)
                pts_bytes = int(sz_row.get("track_points_bytes") or 0)
                meta_bytes = int(sz_row.get("meta_bytes") or 0)
                data_bytes = trips_bytes + pts_bytes + meta_bytes
                free_quota_mb = 512.0
                quota_bytes = int(free_quota_mb * 1024.0 * 1024.0)
                db_mb = db_bytes / (1024.0 * 1024.0)
                usage_pct = round(min(100.0, max(0.0, (db_mb / free_quota_mb) * 100.0)), 2)
                stats["db_size_bytes"] = db_bytes
                stats["db_size_mb"] = round(db_mb, 2)
                stats["data_tables_bytes"] = data_bytes
                stats["data_tables_kb"] = round(data_bytes / 1024.0, 1)
                stats["track_points_kb"] = round(pts_bytes / 1024.0, 1)
                stats["trips_kb"] = round(trips_bytes / 1024.0, 1)
                stats["neon_free_quota_mb"] = free_quota_mb
                stats["neon_free_usage_pct"] = round((db_mb / free_quota_mb) * 100.0, 2)
                stats["neon_remaining_mb"] = round(max(0.0, free_quota_mb - db_mb), 2)
                stats["disk_total_bytes"] = quota_bytes
                stats["disk_used_bytes"] = db_bytes
                stats["disk_free_bytes"] = max(0, quota_bytes - db_bytes)
                stats["disk_usage_pct"] = usage_pct
                stats["volume_kind"] = "cloud_quota"

            cur.close()
            return stats

        return self._run_with_retry(_exec)

    # ------------------------------------------------------------ 充后里程与电价配置同步（零经纬度坐标落库）

    @staticmethod
    def _clean_opt_float(val: Any, low: float, high: float) -> Optional[float]:
        if val is None or isinstance(val, bool):
            return None
        try:
            f = float(val)
        except (TypeError, ValueError):
            return None
        if not (f == f) or f < low or f > high:  # NaN / range check
            return None
        return round(f, 4)

    @classmethod
    def _sanitize_energy_slices(cls, raw_slices: Any) -> List[Dict[str, Any]]:
        if not isinstance(raw_slices, list) or not raw_slices:
            return []
        candidates: List[Dict[str, Any]] = []
        for item in raw_slices[:400]:
            if not isinstance(item, dict):
                continue
            s_raw = item.get("s") if item.get("s") is not None else (
                item.get("start_time_ms") if item.get("start_time_ms") is not None else item.get("startEpochMs")
            )
            e_raw = item.get("e") if item.get("e") is not None else (
                item.get("end_time_ms") if item.get("end_time_ms") is not None else item.get("endEpochMs")
            )
            kwh_raw = item.get("kwh") if item.get("kwh") is not None else (
                item.get("energy_kwh") if item.get("energy_kwh") is not None else item.get("energyKwh")
            )
            try:
                s_ms = int(s_raw or 0)
                e_ms = int(e_raw or 0)
            except (TypeError, ValueError):
                continue
            kwh = cls._clean_opt_float(kwh_raw, 0.0001, 200.0)
            if s_ms <= 0 or e_ms <= s_ms or (e_ms - s_ms) > 6 * 3_600_000 or kwh is None:
                continue
            candidates.append({"s": s_ms, "e": e_ms, "kwh": float(kwh)})
        return cls._merge_energy_slice_lists([], candidates)

    @staticmethod
    def _merge_energy_slice_lists(
        old_slices: Optional[List[Dict[str, Any]]],
        inc_slices: Optional[List[Dict[str, Any]]],
    ) -> List[Dict[str, Any]]:
        combined = [x for x in (old_slices or []) + (inc_slices or []) if float(x.get("kwh") or 0.0) >= 0.0005]
        if not combined:
            return []
        combined.sort(key=lambda item: (int(item["s"]), -int(item["e"])))
        merged: List[Dict[str, Any]] = []
        for cur in combined:
            cs, ce, ck = int(cur["s"]), int(cur["e"]), float(cur["kwh"])
            if not merged:
                merged.append({"s": cs, "e": ce, "kwh": round(ck, 4)})
                continue
            prev = merged[-1]
            ps, pe, pk = int(prev["s"]), int(prev["e"]), float(prev["kwh"])
            # 同一时间桶半途增量刷库（时间区间正向重叠）：合并为包络起止与最大累计电量；不重叠分段则独立保留
            if cs < pe and (cs // 300_000) == (ps // 300_000):
                prev["s"] = min(ps, cs)
                prev["e"] = max(pe, ce)
                prev["kwh"] = round(max(pk, ck), 4)
            elif cs == ps and ce == pe:
                prev["kwh"] = round(max(pk, ck), 4)
            else:
                merged.append({"s": cs, "e": ce, "kwh": round(ck, 4)})
        if len(merged) > 288:
            merged = merged[-288:]
        return merged

    @staticmethod
    def _filter_slices_within_window(
        slices: List[Dict[str, Any]],
        start_ms: int,
        end_ms: int,
    ) -> List[Dict[str, Any]]:
        if not slices or start_ms <= 0:
            return slices
        eff_end = max(start_ms, end_ms)
        if eff_end <= start_ms:
            return []
        clipped: List[Dict[str, Any]] = []
        for item in slices:
            s_ms = int(item["s"])
            e_ms = int(item["e"])
            kwh = float(item["kwh"])
            if e_ms <= s_ms or kwh <= 0.0:
                continue
            cs = max(s_ms, start_ms)
            ce = min(e_ms, eff_end)
            if ce <= cs:
                continue
            if cs == s_ms and ce == e_ms:
                clipped.append(item)
            else:
                part_kwh = round(kwh * (float(ce - cs) / float(e_ms - s_ms)), 4)
                if part_kwh >= 0.0005:
                    clipped.append({"s": cs, "e": ce, "kwh": part_kwh})
        return clipped

    MAX_CHARGE_CURVE_POINTS = 2000

    @staticmethod
    def _clean_curve_points(raw: Any) -> List[Dict[str, Any]]:
        """清洗 {t, v} 逐点曲线序列：按时间升序、同时间戳去重、限长。"""
        if not isinstance(raw, list):
            return []
        pts: List[Dict[str, Any]] = []
        for item in raw:
            if not isinstance(item, dict):
                continue
            try:
                t = int(item.get("t"))
                v = float(item.get("v"))
            except (TypeError, ValueError):
                continue
            if not math.isfinite(v):
                continue
            pts.append({"t": t, "v": round(v, 2)})
        pts.sort(key=lambda p: p["t"])
        dedup: List[Dict[str, Any]] = []
        for p in pts:
            if dedup and dedup[-1]["t"] == p["t"]:
                dedup[-1] = p
            else:
                dedup.append(p)
        return dedup[-TrackerDatabase.MAX_CHARGE_CURVE_POINTS:]

    @classmethod
    def _sanitize_charge_ext(cls, raw_ext: Any) -> Optional[Dict[str, Any]]:
        """充电扩展字段清洗：标量与逐点曲线数组均允许，已废弃字段（如降功率）剔除。"""
        if not isinstance(raw_ext, dict):
            return None
        clean: Dict[str, Any] = {}
        for k, v in raw_ext.items():
            if not isinstance(k, str) or len(k) > 40 or k == "derate_note":
                continue
            if k in ("temp_samples", "range_samples", "cltc_samples"):
                pts = cls._clean_curve_points(v)
                if pts:
                    clean[k] = pts
                continue
            if v is None or isinstance(v, (str, int, float, bool)):
                if not isinstance(v, str) or len(v) <= 200:
                    clean[k] = v
        return clean or None

    @classmethod
    def _is_coord_text(cls, value: Any) -> bool:
        """判断 location_text 是否为高德格式「经度,纬度」文本。"""
        if not isinstance(value, str):
            return False
        parts = value.strip().split(",")
        if len(parts) != 2:
            return False
        for part in parts:
            try:
                num = float(part)
            except ValueError:
                return False
            if not (-180.0 <= num <= 180.0):
                return False
        return True

    @classmethod
    def _merge_charge_ext(cls, old: Any, inc: Any) -> Optional[Dict[str, Any]]:
        """合并充电扩展字段：逐点曲线按时间戳去重归并，标量新值优先，手填电价允许置空恢复自动。"""
        merged = dict(old) if isinstance(old, dict) else {}
        new = dict(inc) if isinstance(inc, dict) else {}
        for k, v in new.items():
            if k == "derate_note":
                continue
            if k == "location_text" and cls._is_coord_text(v):
                old_loc = merged.get("location_text")
                # 已反查/补录为中文地址时，不允许纯坐标文本覆盖
                if isinstance(old_loc, str) and old_loc.strip() and not cls._is_coord_text(old_loc):
                    continue
            if k in ("temp_samples", "range_samples", "cltc_samples") and isinstance(v, list) and v:
                by_t = {
                    int(p["t"]): p for p in merged.get(k, [])
                    if isinstance(p, dict) and p.get("t") is not None
                }
                for p in cls._clean_curve_points(v):
                    by_t[p["t"]] = p
                merged[k] = [by_t[t] for t in sorted(by_t)][-cls.MAX_CHARGE_CURVE_POINTS:]
            elif v is not None and v != "":
                merged[k] = v
            elif k in ("manual_price_cny", "manual_cost_cny"):
                merged[k] = None
        merged.pop("derate_note", None)
        return cls._sanitize_charge_ext(merged)

    @classmethod
    def _sanitize_charge_cycle(cls, raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not isinstance(raw, dict):
            return None
        try:
            start_ms = int(raw.get("start_time_ms") if raw.get("start_time_ms") is not None else (raw.get("startEpochMs") or 0))
            end_raw = raw.get("end_time_ms") if raw.get("end_time_ms") is not None else raw.get("endEpochMs")
            end_ms = max(start_ms, int(end_raw) if end_raw is not None else start_ms)
        except (TypeError, ValueError):
            return None
        energy = cls._clean_opt_float(
            raw.get("energy_kwh") if raw.get("energy_kwh") is not None else raw.get("energyKwh"),
            0.05,
            500.0,
        )
        if start_ms <= 0 or energy is None:
            return None

        is_fast_raw = raw.get("is_fast_charge") if raw.get("is_fast_charge") is not None else raw.get("isFastCharge", False)
        est_raw = raw.get("energy_estimated") if raw.get("energy_estimated") is not None else raw.get("energyEstimated", False)
        soc_est_raw = raw.get("soc_estimated") if raw.get("soc_estimated") is not None else raw.get("socEstimated", False)
        in_prog_raw = raw.get("is_in_progress") if raw.get("is_in_progress") is not None else raw.get("isInProgress", False)

        start_soc = cls._clean_opt_float(
            raw.get("start_soc") if raw.get("start_soc") is not None else raw.get("startSocPercent"),
            0.0,
            100.0,
        )
        end_soc = cls._clean_opt_float(
            raw.get("end_soc") if raw.get("end_soc") is not None else raw.get("endSocPercent"),
            1.0,
            100.0,
        )
        anchor_odo = cls._clean_opt_float(
            raw.get("anchor_odometer_km") if raw.get("anchor_odometer_km") is not None else raw.get("anchorOdometerKm"),
            0.1,
            2_000_000.0,
        )
        settled_km = cls._clean_opt_float(
            raw.get("settled_driven_km") if raw.get("settled_driven_km") is not None else raw.get("settledDrivenKm"),
            0.0,
            50_000.0,
        )
        raw_slices = raw.get("energy_slices") if raw.get("energy_slices") is not None else raw.get("energySlices")
        clean_slices = cls._sanitize_energy_slices(raw_slices)
        clean_ext = cls._sanitize_charge_ext(raw.get("ext"))
        return {
            "start_time_ms": start_ms,
            "end_time_ms": end_ms,
            "is_fast_charge": bool(int(is_fast_raw) if isinstance(is_fast_raw, (int, float)) else is_fast_raw),
            "energy_kwh": round(energy, 2),
            "energy_estimated": bool(int(est_raw) if isinstance(est_raw, (int, float)) else est_raw),
            "start_soc": round(start_soc, 1) if start_soc is not None else None,
            "end_soc": round(end_soc, 1) if end_soc is not None else None,
            "soc_estimated": bool(int(soc_est_raw) if isinstance(soc_est_raw, (int, float)) else soc_est_raw),
            "anchor_odometer_km": round(anchor_odo, 1) if anchor_odo is not None else None,
            "settled_driven_km": round(settled_km, 1) if (settled_km is not None and settled_km >= 0.5) else None,
            "is_in_progress": bool(int(in_prog_raw) if isinstance(in_prog_raw, (int, float)) else in_prog_raw),
            "energy_slices": clean_slices,
            "ext": clean_ext,
        }

    @classmethod
    def _sanitize_charge_anchor(cls, vin: str, raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not isinstance(raw, dict):
            return None
        odo = cls._clean_opt_float(
            raw.get("anchor_mileage_km") if raw.get("anchor_mileage_km") is not None else raw.get("anchorMileageKm"),
            0.1,
            2_000_000.0,
        )
        try:
            end_ms = int(
                raw.get("charge_end_ms") if raw.get("charge_end_ms") is not None else (raw.get("chargeEndEpochMs") or 0)
            )
            start_raw = raw.get("charge_start_ms") if raw.get("charge_start_ms") is not None else raw.get("chargeStartEpochMs")
            start_ms = int(start_raw) if (start_raw is not None and int(start_raw) > 0) else None
        except (TypeError, ValueError):
            return None
        if odo is None or end_ms <= 0:
            return None

        start_soc = cls._clean_opt_float(
            raw.get("start_soc") if raw.get("start_soc") is not None else raw.get("startSocPercent"),
            0.0,
            100.0,
        )
        end_soc = cls._clean_opt_float(
            raw.get("charged_to_soc") if raw.get("charged_to_soc") is not None else raw.get("chargedToSocPercent"),
            1.0,
            100.0,
        )
        energy = cls._clean_opt_float(
            raw.get("charged_energy_kwh") if raw.get("charged_energy_kwh") is not None else raw.get("chargedEnergyKwh"),
            0.05,
            500.0,
        )
        approx_raw = raw.get("is_approximate") if raw.get("is_approximate") is not None else raw.get("isApproximate", False)
        in_prog_raw = (
            raw.get("is_in_progress")
            if raw.get("is_in_progress") is not None
            else raw.get("isChargingInProgress", False)
        )
        return {
            "vin": vin,
            "anchor_mileage_km": round(odo, 1),
            "charge_start_ms": start_ms,
            "charge_end_ms": end_ms,
            "start_soc": round(start_soc, 1) if start_soc is not None else None,
            "charged_to_soc": round(end_soc, 1) if end_soc is not None else None,
            "charged_energy_kwh": round(energy, 2) if energy is not None else None,
            "is_approximate": bool(int(approx_raw) if isinstance(approx_raw, (int, float)) else approx_raw),
            "is_in_progress": bool(int(in_prog_raw) if isinstance(in_prog_raw, (int, float)) else in_prog_raw),
        }

    @classmethod
    def _sanitize_pricing_config(cls, raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not isinstance(raw, dict):
            return None
        try:
            updated_at_ms = int(
                raw.get("updated_at_ms") if raw.get("updated_at_ms") is not None else (raw.get("updatedAtMs") or 0)
            )
        except (TypeError, ValueError):
            return None
        if updated_at_ms <= 0:
            return None

        fast_price = cls._clean_opt_float(
            raw.get("default_fast_price") if raw.get("default_fast_price") is not None else raw.get("defaultFastPrice"),
            0.05,
            15.0,
        )
        slow_price = cls._clean_opt_float(
            raw.get("default_slow_price") if raw.get("default_slow_price") is not None else raw.get("defaultSlowPrice"),
            0.05,
            15.0,
        )
        if fast_price is None or slow_price is None:
            return None

        tou_raw = raw.get("slow_tou_config") if raw.get("slow_tou_config") is not None else raw.get("slowTouConfig")
        if not isinstance(tou_raw, dict):
            tou_raw = {}

        def _clean_windows(arr: Any) -> List[Dict[str, str]]:
            if not isinstance(arr, list):
                return []
            out: List[Dict[str, str]] = []
            for item in arr[:12]:
                if not isinstance(item, dict):
                    continue
                s = str(item.get("start") or "").strip()[:5]
                e = str(item.get("end") or "").strip()[:5]
                if re.match(r"^\d{2}:\d{2}$", s) and re.match(r"^\d{2}:\d{2}$", e):
                    out.append({"start": s, "end": e})
            return out

        clean_tou = {
            "enabled": bool(tou_raw.get("enabled", False)),
            "sharpEnabled": bool(tou_raw.get("sharpEnabled", False)),
            "sharpPrice": cls._clean_opt_float(tou_raw.get("sharpPrice"), 0.05, 15.0) or 0.92,
            "sharpWindows": _clean_windows(tou_raw.get("sharpWindows")),
            "peakEnabled": bool(tou_raw.get("peakEnabled", True)),
            "peakPrice": cls._clean_opt_float(tou_raw.get("peakPrice"), 0.05, 15.0) or 0.58,
            "peakWindows": _clean_windows(tou_raw.get("peakWindows")),
            "flatPrice": cls._clean_opt_float(tou_raw.get("flatPrice"), 0.05, 15.0) or slow_price,
            "flatWindows": _clean_windows(tou_raw.get("flatWindows")),
            "valleyEnabled": bool(tou_raw.get("valleyEnabled", True)),
            "valleyPrice": cls._clean_opt_float(tou_raw.get("valleyPrice"), 0.05, 15.0) or 0.38,
            "valleyWindows": _clean_windows(tou_raw.get("valleyWindows")),
        }

        custom_raw = raw.get("custom_prices") if raw.get("custom_prices") is not None else raw.get("customPrices")
        clean_custom: Dict[str, float] = {}
        if isinstance(custom_raw, dict):
            pairs: List[Tuple[int, float]] = []
            for k, v in custom_raw.items():
                try:
                    ts_k = int(str(k).strip())
                except (TypeError, ValueError):
                    continue
                p_v = cls._clean_opt_float(v, 0.05, 15.0)
                if ts_k > 0 and p_v is not None:
                    pairs.append((ts_k, p_v))
            pairs.sort(key=lambda item: item[0], reverse=True)
            for ts_k, p_v in pairs[:200]:
                clean_custom[str(ts_k)] = p_v

        return {
            "updated_at_ms": updated_at_ms,
            "default_fast_price": fast_price,
            "default_slow_price": slow_price,
            "slow_tou_config": clean_tou,
            "custom_prices": clean_custom,
        }

    @staticmethod
    def _is_same_charge_cycle(a: Dict[str, Any], b: Dict[str, Any]) -> bool:
        a_start, a_end = int(a["start_time_ms"]), max(int(a["start_time_ms"]), int(a["end_time_ms"]))
        b_start, b_end = int(b["start_time_ms"]), max(int(b["start_time_ms"]), int(b["end_time_ms"]))
        a_est = bool(a.get("energy_estimated"))
        b_est = bool(b.get("energy_estimated"))
        if (not a_est) and (not b_est):
            # 两条均为官方精确记录：
            # 1) 同笔记录重复上报；
            # 2) 单充电口物理约束：时间区间包含包裹（如充后里程合并整单包裹跳枪子分片）或正向重叠 >= 10 分钟；
            # 相隔不重叠的跳枪两段分片（如 22:00-23:00 与 23:15-06:00）overlap < 0 且互不包含，保持独立不误合。
            if abs(a_start - b_start) <= 5 * 60_000 and abs(a_end - b_end) <= 10 * 60_000:
                return True
            a_contains_b = a_start <= b_start + 5 * 60_000 and a_end >= b_end - 5 * 60_000
            b_contains_a = b_start <= a_start + 5 * 60_000 and b_end >= a_end - 5 * 60_000
            if a_contains_b or b_contains_a:
                return True
            overlap_ms = min(a_end, b_end) - max(a_start, b_start)
            return overlap_ms >= 10 * 60_000

        if abs(a_start - b_start) <= 25 * 60_000:
            return True
        if abs(a_end - b_end) <= 30 * 60_000:
            return True
        overlap_time = a_start <= b_end + 2 * 3_600_000 and a_end >= b_start - 2 * 3_600_000
        if overlap_time:
            return True
        a_odo = a.get("anchor_odometer_km")
        b_odo = b.get("anchor_odometer_km")
        if (
            a_odo is not None
            and b_odo is not None
            and abs(float(a_odo) - float(b_odo)) <= 0.5
            and abs(a_end - b_end) <= 24 * 3_600_000
        ):
            return True
        return False

    @staticmethod
    def _merge_charge_cycle_pair(old: Dict[str, Any], inc: Dict[str, Any]) -> Dict[str, Any]:
        old_exact = (not bool(old.get("energy_estimated"))) and float(old.get("energy_kwh") or 0.0) > 0.0
        inc_exact = (not bool(inc.get("energy_estimated"))) and float(inc.get("energy_kwh") or 0.0) > 0.0

        if inc_exact and not old_exact:
            start_ms = int(inc["start_time_ms"])
            end_ms = int(inc["end_time_ms"])
            is_fast = bool(inc["is_fast_charge"])
            energy_kwh = float(inc["energy_kwh"])
            energy_estimated = False
        elif old_exact and not inc_exact:
            start_ms = int(old["start_time_ms"])
            end_ms = int(old["end_time_ms"])
            is_fast = bool(old["is_fast_charge"])
            energy_kwh = float(old["energy_kwh"])
            energy_estimated = False
        elif old_exact and inc_exact:
            start_ms = min(int(old["start_time_ms"]), int(inc["start_time_ms"]))
            end_ms = max(start_ms, int(old["end_time_ms"]), int(inc["end_time_ms"]))
            energy_kwh = max(float(old["energy_kwh"]), float(inc["energy_kwh"]))
            is_fast = bool(inc["is_fast_charge"]) if float(inc["energy_kwh"]) >= float(old["energy_kwh"]) else bool(old["is_fast_charge"])
            energy_estimated = False
        else:
            if abs(int(old["start_time_ms"]) - int(inc["start_time_ms"])) <= 60 * 60_000:
                start_ms = min(int(old["start_time_ms"]), int(inc["start_time_ms"]))
            else:
                start_ms = int(inc["start_time_ms"]) if int(inc["end_time_ms"]) >= int(old["end_time_ms"]) else int(old["start_time_ms"])
            end_ms = max(start_ms, int(old["end_time_ms"]), int(inc["end_time_ms"]))
            energy_kwh = max(float(old["energy_kwh"]), float(inc["energy_kwh"]))
            is_fast = bool(inc["is_fast_charge"] or old["is_fast_charge"])
            energy_estimated = True

        if not energy_estimated:
            is_in_progress = False
        elif int(inc["end_time_ms"]) > int(old["end_time_ms"]) + 60_000:
            is_in_progress = bool(inc.get("is_in_progress", False))
        elif int(old["end_time_ms"]) > int(inc["end_time_ms"]) + 60_000:
            is_in_progress = bool(old.get("is_in_progress", False))
        else:
            is_in_progress = bool(old.get("is_in_progress", False)) and bool(inc.get("is_in_progress", False))

        old_odo = old.get("anchor_odometer_km")
        inc_odo = inc.get("anchor_odometer_km")
        if old_odo is not None and inc_odo is not None:
            if abs(float(old_odo) - float(inc_odo)) <= 0.5:
                anchor_odo: Optional[float] = max(float(old_odo), float(inc_odo))
            elif inc_exact and not old_exact:
                anchor_odo = float(inc_odo)
            elif old_exact and not inc_exact:
                anchor_odo = float(old_odo)
            else:
                anchor_odo = float(inc_odo) if int(inc["end_time_ms"]) >= int(old["end_time_ms"]) else float(old_odo)
        else:
            anchor_odo = float(inc_odo) if inc_odo is not None else (float(old_odo) if old_odo is not None else None)

        old_s, old_e, old_soc_est = old.get("start_soc"), old.get("end_soc"), bool(old.get("soc_estimated", False))
        inc_s, inc_e, inc_soc_est = inc.get("start_soc"), inc.get("end_soc"), bool(inc.get("soc_estimated", False))
        old_has_soc = old_s is not None or old_e is not None
        inc_has_soc = inc_s is not None or inc_e is not None

        if inc_has_soc and (not inc_soc_est) and (not old_has_soc or old_soc_est):
            start_soc = inc_s if inc_s is not None else old_s
            end_soc = inc_e if inc_e is not None else old_e
            soc_estimated = False
        elif old_has_soc and (not old_soc_est) and (not inc_has_soc or inc_soc_est):
            start_soc = old_s if old_s is not None else inc_s
            end_soc = old_e if old_e is not None else inc_e
            soc_estimated = False
        else:
            start_soc = (
                min(float(old_s), float(inc_s))
                if (old_s is not None and inc_s is not None)
                else (inc_s if inc_s is not None else old_s)
            )
            end_soc = (
                max(float(old_e), float(inc_e))
                if (old_e is not None and inc_e is not None)
                else (inc_e if inc_e is not None else old_e)
            )
            soc_estimated = (old_soc_est and inc_soc_est) if (old_has_soc and inc_has_soc) else (inc_soc_est if inc_has_soc else old_soc_est)

        if start_soc is not None and end_soc is not None and float(start_soc) >= float(end_soc):
            if inc_s is not None and inc_e is not None and float(inc_s) < float(inc_e):
                start_soc, end_soc = inc_s, inc_e
            elif old_s is not None and old_e is not None and float(old_s) < float(old_e):
                start_soc, end_soc = old_s, old_e
            else:
                start_soc = None

        old_settled = old.get("settled_driven_km")
        inc_settled = inc.get("settled_driven_km")
        settled_km = inc_settled if (inc_settled is not None and float(inc_settled) >= 0.5) else old_settled
        merged_slices = TrackerDatabase._merge_energy_slice_lists(old.get("energy_slices"), inc.get("energy_slices"))
        if not energy_estimated:
            merged_slices = TrackerDatabase._filter_slices_within_window(merged_slices, start_ms, end_ms)

        return {
            "start_time_ms": start_ms,
            "end_time_ms": end_ms,
            "is_fast_charge": is_fast,
            "energy_kwh": round(energy_kwh, 2),
            "energy_estimated": energy_estimated,
            "start_soc": round(float(start_soc), 1) if start_soc is not None else None,
            "end_soc": round(float(end_soc), 1) if end_soc is not None else None,
            "soc_estimated": soc_estimated,
            "anchor_odometer_km": round(float(anchor_odo), 1) if anchor_odo is not None else None,
            "settled_driven_km": round(float(settled_km), 1) if (settled_km is not None and float(settled_km) >= 0.5) else None,
            "is_in_progress": is_in_progress,
            "energy_slices": merged_slices,
            "ext": TrackerDatabase._merge_charge_ext(old.get("ext"), inc.get("ext")),
        }

    @staticmethod
    def _merge_charge_anchor(old: Optional[Dict[str, Any]], inc: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        if old is None:
            return inc
        if inc is None:
            return old

        old_approx = bool(old.get("is_approximate", False))
        inc_approx = bool(inc.get("is_approximate", False))
        old_odo = float(old["anchor_mileage_km"])
        inc_odo = float(inc["anchor_mileage_km"])
        old_end = int(old["charge_end_ms"])
        inc_end = int(inc["charge_end_ms"])

        same_spot = abs(old_odo - inc_odo) <= 0.5 and abs(old_end - inc_end) <= 12 * 3_600_000
        if same_spot:
            if old_approx and not inc_approx:
                return inc
            if inc_approx and not old_approx:
                merged_same = dict(old)
                if merged_same.get("charged_energy_kwh") is None and inc.get("charged_energy_kwh") is not None:
                    merged_same["charged_energy_kwh"] = inc["charged_energy_kwh"]
                return merged_same

            s_soc_candidates = [v for v in (old.get("start_soc"), inc.get("start_soc")) if v is not None]
            e_soc_candidates = [v for v in (old.get("charged_to_soc"), inc.get("charged_to_soc")) if v is not None]
            e_soc = max(e_soc_candidates) if e_soc_candidates else None
            s_soc = min(s_soc_candidates) if s_soc_candidates else None
            if s_soc is not None and e_soc is not None and float(s_soc) >= float(e_soc):
                s_soc = inc.get("start_soc") if (inc.get("start_soc") is not None and float(inc["start_soc"]) < float(e_soc)) else None

            s_ts_candidates = [int(v) for v in (old.get("charge_start_ms"), inc.get("charge_start_ms")) if v is not None and int(v) > 0]
            energy = inc.get("charged_energy_kwh") if inc.get("charged_energy_kwh") is not None else old.get("charged_energy_kwh")
            if old.get("charged_energy_kwh") is not None and inc.get("charged_energy_kwh") is not None:
                energy = inc["charged_energy_kwh"] if inc_end >= old_end else old["charged_energy_kwh"]

            if inc_end > old_end + 60_000:
                in_prog = bool(inc.get("is_in_progress", False))
            elif old_end > inc_end + 60_000:
                in_prog = bool(old.get("is_in_progress", False))
            else:
                in_prog = bool(old.get("is_in_progress", False)) and bool(inc.get("is_in_progress", False))

            return {
                "vin": old["vin"],
                "anchor_mileage_km": round(max(old_odo, inc_odo), 1),
                "charge_start_ms": min(s_ts_candidates) if s_ts_candidates else None,
                "charge_end_ms": max(old_end, inc_end),
                "start_soc": round(float(s_soc), 1) if s_soc is not None else None,
                "charged_to_soc": round(float(e_soc), 1) if e_soc is not None else None,
                "charged_energy_kwh": energy,
                "is_approximate": old_approx and inc_approx,
                "is_in_progress": in_prog,
            }

        # 非同一位置充电：真实锚点优先，或显著更新的充电周期胜出
        if inc_approx and not old_approx:
            if inc_end > old_end + 30 * 60_000 and inc_odo > old_odo + 0.5:
                return inc
            return old
        if old_approx and not inc_approx:
            if old_end > inc_end + 30 * 60_000 and old_odo > inc_odo + 0.5:
                return old
            return inc
        if inc_odo > old_odo + 0.5 or inc_end > old_end + 15 * 60_000:
            return inc
        return old

    @classmethod
    def _row_to_cycle_dict(cls, row: Any) -> Dict[str, Any]:
        d = dict(row)
        raw_slices_str = d.get("energy_slices_json")
        parsed_slices: List[Dict[str, Any]] = []
        if isinstance(raw_slices_str, str) and raw_slices_str.strip():
            try:
                parsed_slices = cls._sanitize_energy_slices(json.loads(raw_slices_str))
            except Exception:
                parsed_slices = []
        parsed_ext: Optional[Dict[str, Any]] = None
        raw_ext_str = d.get("ext_json")
        if isinstance(raw_ext_str, str) and raw_ext_str.strip():
            try:
                loaded = json.loads(raw_ext_str)
                if isinstance(loaded, dict):
                    parsed_ext = loaded
            except Exception:
                parsed_ext = None
        return {
            "id": int(d["id"]) if d.get("id") is not None else None,
            "start_time_ms": int(d["start_time_ms"]),
            "end_time_ms": int(d["end_time_ms"]),
            "is_fast_charge": bool(d["is_fast_charge"]),
            "energy_kwh": float(d["energy_kwh"]),
            "energy_estimated": bool(d["energy_estimated"]),
            "start_soc": float(d["start_soc"]) if d.get("start_soc") is not None else None,
            "end_soc": float(d["end_soc"]) if d.get("end_soc") is not None else None,
            "soc_estimated": bool(d.get("soc_estimated", 0)),
            "anchor_odometer_km": float(d["anchor_odometer_km"]) if d.get("anchor_odometer_km") is not None else None,
            "settled_driven_km": float(d["settled_driven_km"]) if d.get("settled_driven_km") is not None else None,
            "is_in_progress": bool(d.get("is_in_progress", 0)),
            "energy_slices": parsed_slices,
            "ext": parsed_ext,
        }

    @staticmethod
    def _row_to_anchor_dict(row: Any) -> Dict[str, Any]:
        d = dict(row)
        return {
            "vin": str(d["vin"]),
            "anchor_mileage_km": float(d["anchor_mileage_km"]),
            "charge_start_ms": int(d["charge_start_ms"]) if d.get("charge_start_ms") is not None else None,
            "charge_end_ms": int(d["charge_end_ms"]),
            "start_soc": float(d["start_soc"]) if d.get("start_soc") is not None else None,
            "charged_to_soc": float(d["charged_to_soc"]) if d.get("charged_to_soc") is not None else None,
            "charged_energy_kwh": float(d["charged_energy_kwh"]) if d.get("charged_energy_kwh") is not None else None,
            "is_approximate": bool(d.get("is_approximate", 0)),
            "is_in_progress": bool(d.get("is_in_progress", 0)),
        }

    @classmethod
    def _sanitize_ac_pricing(cls, raw: Dict[str, Any]) -> Dict[str, Any]:
        """仅维护交流慢充峰谷/分时电价；要求 24 小时连续覆盖、单价非负。"""
        if not isinstance(raw, dict):
            raise ValueError("电价配置格式无效")
        mode = "periods" if str(raw.get("mode") or "") == "periods" else "peak"
        time_re = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")

        def _to_min(s: str) -> int:
            h, m = s.split(":")
            return int(h) * 60 + int(m)

        if mode == "peak":
            peak = cls._clean_opt_float(raw.get("peak"), 0.0, 15.0)
            valley = cls._clean_opt_float(raw.get("valley"), 0.0, 15.0)
            vs = str(raw.get("valley_start") or "23:00").strip()[:5]
            ve = str(raw.get("valley_end") or "07:00").strip()[:5]
            if peak is None or valley is None or not time_re.match(vs) or not time_re.match(ve) or vs == ve:
                raise ValueError("峰谷电价或谷电时段无效")
            periods = [
                {"start": ve, "end": vs, "price": round(peak, 3)},
                {"start": vs, "end": ve, "price": round(valley, 3)},
            ]
            clean: Dict[str, Any] = {
                "mode": mode, "peak": round(peak, 3), "valley": round(valley, 3),
                "valley_start": vs, "valley_end": ve, "periods": periods,
            }
        else:
            rows = raw.get("periods")
            if not isinstance(rows, list) or not (2 <= len(rows) <= 12):
                raise ValueError("分时电价需要 2–12 个时段")
            periods = []
            for item in rows:
                if not isinstance(item, dict):
                    raise ValueError("分时电价时段格式无效")
                s = str(item.get("start") or "").strip()[:5]
                e = str(item.get("end") or "").strip()[:5]
                p = cls._clean_opt_float(item.get("price"), 0.0, 15.0)
                if not time_re.match(s) or not time_re.match(e) or p is None:
                    raise ValueError("分时电价时段或单价无效")
                periods.append({"start": s, "end": e, "price": round(p, 3)})
            sorted_p = sorted(periods, key=lambda x: _to_min(x["start"]))
            for i, p in enumerate(sorted_p):
                if p["end"] != sorted_p[(i + 1) % len(sorted_p)]["start"]:
                    raise ValueError("分时电价时段须连续覆盖全天且互不重叠")
            total = sum(((_to_min(p["end"]) - _to_min(p["start"])) % 1440 or 1440) for p in sorted_p)
            if total != 1440:
                raise ValueError("分时电价时段须覆盖完整 24 小时")
            clean = {"mode": mode, "periods": periods}
        clean["updated_at_ms"] = now_ms()
        return clean

    @staticmethod
    def ac_price_for_window(pricing: Optional[Dict[str, Any]], start_ms: int, end_ms: int) -> Optional[float]:
        """按交流分时电价计算 [start_ms, end_ms] 的时间加权均价（UTC+8）。"""
        if not isinstance(pricing, dict) or not isinstance(pricing.get("periods"), list):
            return None
        periods = []
        for p in pricing["periods"]:
            try:
                sh, sm = str(p["start"]).split(":")
                eh, em = str(p["end"]).split(":")
                s, e, price = int(sh) * 60 + int(sm), int(eh) * 60 + int(em), float(p["price"])
            except (TypeError, ValueError, AttributeError):
                continue
            if e <= s:
                e += 1440
            periods.append((s, e, price))
        if len(periods) < 2:
            return None
        period_starts = sorted({s for s, _, _ in periods}) + [1440]
        start_abs = int(start_ms // 60000) + 480
        end_abs = int(end_ms // 60000) + 480
        if end_abs <= start_abs:
            return None
        weighted = 0.0
        cur = start_abs
        guard = 0
        while cur < end_abs and guard < 10000:
            guard += 1
            mod = cur % 1440
            next_boundary = min(b for b in period_starts if b > mod)
            seg_len = min(end_abs - cur, next_boundary - mod)
            price = None
            for s, e, p in periods:
                if (s <= mod < e) or (s <= mod + 1440 < e):
                    price = p
                    break
            if price is None or seg_len <= 0:
                return None
            weighted += seg_len * price
            cur += seg_len
        return round(weighted / (end_abs - start_abs), 4) if cur >= end_abs else None

    def get_charge_pricing(self, vin: str) -> Dict[str, Any]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return {"vin": "", "pricing": None}

        def _exec(conn: Any) -> Dict[str, Any]:
            cur = conn.cursor()
            cur.execute(
                self._sql("SELECT config_cipher, updated_at_ms FROM charge_pricing_settings WHERE vin = %s"),
                (clean_vin,),
            )
            row = cur.fetchone()
            cur.close()
            pricing = None
            if row:
                try:
                    pricing = self.cipher.decrypt_json(str(row["config_cipher"]))
                except Exception:
                    pricing = None
            return {"vin": clean_vin, "pricing": pricing}

        return self._run_with_retry(_exec)

    def save_charge_pricing(self, vin: str, raw: Dict[str, Any]) -> Dict[str, Any]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            raise ValueError("vin 不能为空")
        clean = self._sanitize_ac_pricing(raw)
        cipher_text = self.cipher.encrypt_json(clean)

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    INSERT INTO charge_pricing_settings (vin, config_cipher, updated_at_ms)
                    VALUES (%s, %s, %s)
                    ON CONFLICT (vin) DO UPDATE SET
                        config_cipher = EXCLUDED.config_cipher,
                        updated_at_ms = EXCLUDED.updated_at_ms
                    """
                ),
                (clean_vin, cipher_text, int(clean["updated_at_ms"])),
            )
            cur.close()

        self._run_with_retry(_exec)
        return {"vin": clean_vin, "pricing": clean}

    def get_amap_web_key(self) -> str:
        """读取页面配置的高德 Web 服务 Key（密文存储）；未配置返回空串。"""
        def _exec(conn: Any) -> str:
            cur = conn.cursor()
            cur.execute(self._sql("SELECT web_key_cipher FROM amap_settings WHERE id = 1"))
            row = cur.fetchone()
            cur.close()
            if not row:
                return ""
            try:
                data = self.cipher.decrypt_json(str(row["web_key_cipher"]))
                return str(data.get("key") or "").strip()
            except Exception:
                return ""

        return self._run_with_retry(_exec)

    def set_amap_web_key(self, raw_key: Optional[str]) -> Dict[str, Any]:
        """保存或清空魔搭端高德 Web 服务 Key；清空后恢复经纬度透传，由手机端翻译。"""
        key = (raw_key or "").strip()
        if key and not re.fullmatch(r"[A-Za-z0-9]{16,64}", key):
            raise ValueError("高德 Web 服务 Key 格式不正确（应为 32 位字母数字）")
        cipher_text = self.cipher.encrypt_json({"key": key}) if key else ""
        ts = now_ms()

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            if key:
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO amap_settings (id, web_key_cipher, updated_at_ms)
                        VALUES (1, %s, %s)
                        ON CONFLICT (id) DO UPDATE SET
                            web_key_cipher = EXCLUDED.web_key_cipher,
                            updated_at_ms = EXCLUDED.updated_at_ms
                        """
                    ),
                    (cipher_text, ts),
                )
            else:
                cur.execute(self._sql("DELETE FROM amap_settings WHERE id = 1"))
            cur.close()

        self._run_with_retry(_exec)
        return {
            "configured": bool(key),
            "masked": (key[:6] + "****" + key[-4:]) if key else "",
            "updated_at_ms": ts,
        }

    def set_charge_cycle_price(
        self, vin: str, cycle_ref: int, manual_price: Optional[float]
    ) -> Dict[str, Any]:
        """设置/恢复单条充电的手填电价：manual_price=None 表示恢复按交流电价自动计算。
        cycle_ref 优先按 start_time_ms 匹配，兼容同步重建主键 id 的情况。"""
        clean_vin = (vin or "").strip()
        if not clean_vin:
            raise ValueError("vin 不能为空")
        if manual_price is not None:
            price = self._clean_opt_float(manual_price, 0.0, 15.0)
            if price is None:
                raise ValueError("充电电价须为 0–15 元/kWh")

        def _exec(conn: Any) -> Dict[str, Any]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    "SELECT * FROM charge_cycles WHERE vin = %s AND (start_time_ms = %s OR id = %s) ORDER BY id LIMIT 1"
                ),
                (clean_vin, int(cycle_ref), int(cycle_ref)),
            )
            row = cur.fetchone()
            if not row:
                cur.close()
                raise ValueError("充电记录不存在")
            cycle = self._row_to_cycle_dict(row)
            cycle_id = int(cycle["id"])
            if manual_price is None and cycle.get("is_fast_charge"):
                cur.close()
                raise ValueError("直流快充没有全局电价，请手填本次单价")
            ext = dict(cycle.get("ext") or {})
            if manual_price is None:
                cur.execute(
                    self._sql("SELECT config_cipher FROM charge_pricing_settings WHERE vin = %s"),
                    (clean_vin,),
                )
                p_row = cur.fetchone()
                saved_pricing = None
                if p_row:
                    try:
                        saved_pricing = self.cipher.decrypt_json(str(p_row["config_cipher"]))
                    except Exception:
                        saved_pricing = None
                pricing = saved_pricing or {
                    "mode": "peak", "peak": 0.62, "valley": 0.32,
                    "valley_start": "23:00", "valley_end": "07:00",
                    "periods": [
                        {"start": "07:00", "end": "23:00", "price": 0.62},
                        {"start": "23:00", "end": "07:00", "price": 0.32},
                    ],
                }
                avg = self.ac_price_for_window(pricing, cycle["start_time_ms"], cycle["end_time_ms"])
                if avg is None:
                    cur.close()
                    raise ValueError("无法按电价计算本次费用")
                for key in ("manual_price_cny", "manual_cost_cny"):
                    ext.pop(key, None)
                eff = self.get_charge_efficiency(clean_vin, bool(cycle.get("is_fast_charge")))
                grid_kwh = float(cycle["energy_kwh"]) * 100.0 / eff
                ext["charge_efficiency_pct"] = eff
                ext["grid_energy_kwh"] = round(grid_kwh, 2)
                ext["auto_price_cny"] = avg
                ext["cost_cny"] = round(grid_kwh * avg, 2)
                ext["price_source"] = "auto"
            else:
                eff = self.get_charge_efficiency(clean_vin, bool(cycle.get("is_fast_charge")))
                grid_kwh = float(cycle["energy_kwh"]) * 100.0 / eff
                ext["charge_efficiency_pct"] = eff
                ext["grid_energy_kwh"] = round(grid_kwh, 2)
                ext["manual_price_cny"] = round(price, 3)
                ext["manual_cost_cny"] = round(grid_kwh * price, 2)
                ext["cost_cny"] = ext["manual_cost_cny"]
                ext["price_source"] = "manual"
            cur.execute(
                self._sql("UPDATE charge_cycles SET ext_json = %s, updated_at_ms = %s WHERE id = %s AND vin = %s"),
                (json.dumps(ext, ensure_ascii=False, separators=(",", ":")), now_ms(), int(cycle_id), clean_vin),
            )
            cur.execute(
                self._sql("SELECT * FROM charge_cycles WHERE id = %s AND vin = %s"),
                (int(cycle_id), clean_vin),
            )
            updated = self._row_to_cycle_dict(cur.fetchone())
            cur.close()
            return updated

        return self._run_with_retry(_exec)

    @classmethod
    def derive_charge_cycle_fields(
        cls, cycles: List[Dict[str, Any]], nominal_capacity_kwh: Optional[float] = None
    ) -> None:
        """按自动口径重算每条充电的派生展示字段（原地更新 ext）。

        统一口径：
        - 时长：优先精确详情时长 ext.duration_min，否则起止壁钟差；
        - 上次/本次总里程：上次取上一有效充电周期锚点里程，本次取本次充电后的锚点里程；
          充电中途写入的 start_mileage_km 不覆盖上次里程；
        - 充后行驶里程：本次充电结束总里程 → 下一次充电开始总里程之差，归属到「前一次」充电；
          同条内的 prev/cur 差仅表示上次/本次总里程，不是充后行驶；最后一次充电无后续读数则不输出；
        - 动态续航（3260/expectedMileage）与 CLTC（3257/electricRangeStandard）各自独立：
          动态续航输出 dynamic_range_start_km/end_km/gain_km；CLTC 输出 cltc_start_km/end_km 与两者相减的 cltc_gain_km；
        - 补能速度：动态续航增量 ÷ 时长(小时)（无动态续航时退回 CLTC 增量）；
        - 平均功率：有 5 分钟切片时按切片电量合计 ÷ 切片覆盖时长（与最高/最低/最长功率持续/高功率占比同源），
          无切片时回退 充入电量 ÷ 时长(小时)；采样缺失（ext.soh_exclude 或 ext.insufficient_samples）时不输出，
          但最高/最低/最长功率持续/高功率占比仍由 5 分钟切片功率序列计算；
        - 采样比率：实际成功充电采样次数 ÷ 按充电轮询间隔应采次数（含首尾），
          输出 sample_count / expected_sample_count / sample_ratio_pct；历史记录回退逐点曲线长度；
        - SOH 估算（安时积分法，多次充电累加判断）：当前可用容量 = 充入电量 ÷ ΔSOC，SOH = 当前可用容量 ÷ 标称容量；
          遍历全部历史充电记录累加所有有效片段（非单次充电），仅采纳 ΔSOC≥30%、电量≥5kWh、时长≥30min
          且结果落在 70%~115% 的有效片段，按慢充/快充与温度、充电深度加权平均，
          输出 soh_pct（多次加权综合）、soh_single_pct（本次单次）、soh_samples（累加有效次数）、
          soh_nominal_kwh（标称容量）；标称容量优先车辆档案，默认 A10 505 的 53 kWh。
          ext.soh_exclude=True 或 ext.insufficient_samples=True 的记录只保留账本展示，不参与 SOH 估算，
          也不输出本次单次 SOH，但仍显示由其余有效片段算出的综合 SOH。
        - 降功率字段已废弃，不再输出。
        """
        if not cycles:
            return
        ordered = sorted(cycles, key=lambda c: int(c["start_time_ms"]))
        cap_nom = cls._clean_opt_float(nominal_capacity_kwh, 20.0, 200.0) or 53.0
        soh_estimates: List[tuple] = []
        prev_anchor_odo: Optional[float] = None
        prev_cycle: Optional[Dict[str, Any]] = None
        prev_cycle_odo: Optional[float] = None
        for cycle in ordered:
            ext = dict(cycle.get("ext") or {})
            ext.pop("derate_note", None)
            start_ms = int(cycle["start_time_ms"])
            end_ms = int(cycle["end_time_ms"])
            energy_kwh = float(cycle.get("energy_kwh") or 0.0)

            raw_dur = cls._clean_opt_float(ext.get("duration_min"), 0.0, 100_000.0)
            dur = raw_dur if raw_dur is not None and raw_dur > 0 else (
                (end_ms - start_ms) / 60000.0 if end_ms > start_ms else None
            )
            if dur is not None:
                ext["duration_min"] = int(round(dur)) if abs(dur - round(dur)) < 0.05 else round(dur, 1)
            else:
                ext.pop("duration_min", None)

            # 上次/本次总里程：上次取「上一有效充电周期锚点里程」，本次取本次充电后的锚点里程。
            # 充电中途建立 watch 时写入的 start_mileage_km 不是上次充电里程，不得覆盖 prev_anchor_odo。
            start_odo = cls._clean_opt_float(ext.get("start_mileage_km"), 0.0, 2_000_000.0)
            end_odo = cls._clean_opt_float(ext.get("end_mileage_km"), 0.0, 2_000_000.0)
            prev_odo = cls._clean_opt_float(ext.get("prev_odometer_km"), 0.0, 2_000_000.0)
            cur_odo = cls._clean_opt_float(ext.get("current_odometer_km"), 0.0, 2_000_000.0)
            if prev_anchor_odo is not None:
                prev_odo = prev_anchor_odo
            elif prev_odo is None:
                prev_odo = start_odo
            if end_odo is not None:
                cur_odo = end_odo
            elif cur_odo is None:
                cur_odo = cls._clean_opt_float(cycle.get("anchor_odometer_km"), 0.0, 2_000_000.0)
            if prev_odo is not None:
                ext["prev_odometer_km"] = round(prev_odo, 1)
            else:
                ext.pop("prev_odometer_km", None)
            if cur_odo is not None:
                ext["current_odometer_km"] = round(cur_odo, 1)
            else:
                ext.pop("current_odometer_km", None)
            # 充后行驶 = 本次充电结束里程 → 下一次充电开始里程之差，归属到前一次充电；
            # 同条内 prev_odo/cur_odo 差仅是「上次/本次总里程」，不能当作充后行驶。
            ext.pop("driven_after_km", None)
            if (prev_cycle is not None and prev_cycle_odo is not None
                    and cur_odo is not None and cur_odo >= prev_cycle_odo
                    and not bool(cycle.get("is_in_progress"))):
                prev_ext = dict(prev_cycle.get("ext") or {})
                prev_ext["driven_after_km"] = round(cur_odo - prev_cycle_odo, 1)
                prev_cycle["ext"] = prev_ext

            # 动态续航（3260/expectedMileage）与 CLTC（3257/electricRangeStandard）各自独立：
            # - 动态续航起止优先显式修正值，其次 range_samples 首尾；补能速度 = 动态续航增量 ÷ 充电时长
            # - CLTC 增量 = cltc_end_km - cltc_start_km，不再被动态续航覆盖，也不再删除 CLTC 起止
            dyn_pts = cls._clean_curve_points(ext.get("range_samples")) or cls._clean_curve_points(ext.get("cltc_samples"))
            d_start = cls._clean_opt_float(ext.get("dynamic_range_start_km"), 0.0, 2000.0)
            d_end = cls._clean_opt_float(ext.get("dynamic_range_end_km"), 0.0, 2000.0)
            if d_start is None and d_end is None and dyn_pts:
                d_start, d_end = dyn_pts[0]["v"], dyn_pts[-1]["v"]
            dyn_gain = round(max(0.0, d_end - d_start), 1) if (d_start is not None and d_end is not None) else None
            if d_start is not None and d_end is not None:
                ext["dynamic_range_start_km"] = d_start
                ext["dynamic_range_end_km"] = d_end
                ext["dynamic_range_gain_km"] = dyn_gain
            else:
                for key in ("dynamic_range_start_km", "dynamic_range_end_km", "dynamic_range_gain_km"):
                    ext.pop(key, None)

            c_start = cls._clean_opt_float(ext.get("cltc_start_km"), 0.0, 2000.0)
            c_end = cls._clean_opt_float(ext.get("cltc_end_km"), 0.0, 2000.0)
            cltc_gain = round(max(0.0, c_end - c_start), 1) if (c_start is not None and c_end is not None) else None
            if cltc_gain is not None:
                ext["cltc_gain_km"] = cltc_gain
            else:
                ext.pop("cltc_gain_km", None)

            speed_gain = dyn_gain if dyn_gain is not None else cltc_gain
            if speed_gain is not None and dur and dur > 0:
                ext["replenish_speed_kmh"] = round(speed_gain / (dur / 60.0), 1)
            else:
                ext.pop("replenish_speed_kmh", None)

            # 功率统计：峰值 98% 平台判定，异常间隔（>15 分钟）跳过
            pts: List[Dict[str, float]] = []
            for sl in (cycle.get("energy_slices") or []):
                if not isinstance(sl, dict):
                    continue
                try:
                    s, e, kwh = int(sl["s"]), int(sl["e"]), float(sl["kwh"])
                except (KeyError, TypeError, ValueError):
                    continue
                dt_h = (e - s) / 3_600_000.0
                if dt_h > 0 and math.isfinite(kwh) and kwh > 0:
                    pts.append({"s": float(s), "e": float(e), "kw": kwh / dt_h, "kwh": kwh})
            pts.sort(key=lambda p: p["s"])
            slice_kwh_sum = sum(p["kwh"] for p in pts)
            slice_span_ms = sum(p["e"] - p["s"] for p in pts)
            if pts:
                pvals = [p["kw"] for p in pts]
                peak = max(pvals)
                gate = peak * 0.98
                ext["max_power_kw"] = round(peak, 1)
                ext["min_power_kw"] = round(min(pvals), 1)
                high_ms = total_ms = run_ms = longest_ms = 0.0
                for i in range(1, len(pts)):
                    prev, cur = pts[i - 1], pts[i]
                    if cur["s"] - prev["e"] > 15 * 60_000:
                        run_ms = 0.0
                        continue
                    span = cur["e"] - cur["s"]
                    total_ms += span
                    if gate > 0 and prev["kw"] >= gate and cur["kw"] >= gate:
                        high_ms += span
                        run_ms += span
                        longest_ms = max(longest_ms, run_ms)
                    else:
                        run_ms = 0.0
                if total_ms > 0:
                    ext["high_power_ratio_pct"] = round(high_ms / total_ms * 100, 1)
                    if longest_ms > 0:
                        ext["longest_power_min"] = round(longest_ms / 60000.0, 1)
                    else:
                        ext.pop("longest_power_min", None)
                else:
                    ext.pop("high_power_ratio_pct", None)
                    ext.pop("longest_power_min", None)
            else:
                for key in ("max_power_kw", "min_power_kw", "longest_power_min", "high_power_ratio_pct"):
                    ext.pop(key, None)
            excluded_sample = bool(ext.get("soh_exclude")) or bool(ext.get("insufficient_samples"))
            # 平均功率必须与最高/最低功率同源：有 5 分钟切片时按「切片电量合计 ÷ 切片覆盖时长」，
            # 保证平均值恒落在 [最低, 最高] 区间内；无切片时（旧记录）才回退 充入电量 ÷ 时长。
            if slice_kwh_sum > 0 and slice_span_ms > 0 and not excluded_sample:
                ext["avg_power_kw"] = round(slice_kwh_sum / (slice_span_ms / 3_600_000.0), 1)
            elif energy_kwh > 0 and dur and dur > 0 and not excluded_sample:
                ext["avg_power_kw"] = round(energy_kwh / (dur / 60.0), 1)
            else:
                ext.pop("avg_power_kw", None)

            # 采样比率：实际成功充电采样次数 / 按充电采样间隔应采次数（含首尾各一次）
            sample_count = None
            try:
                raw_sc = ext.get("sample_count")
                if raw_sc is not None and int(raw_sc) > 0:
                    sample_count = int(raw_sc)
            except (TypeError, ValueError):
                pass
            if sample_count is None:
                curve_pts = (cls._clean_curve_points(ext.get("range_samples"))
                             or cls._clean_curve_points(ext.get("temp_samples")))
                if curve_pts:
                    sample_count = len(curve_pts)
            dur_ms = (cycle.get("end_time_ms") or 0) - (cycle.get("start_time_ms") or 0)
            ratio_info = cls.calc_sample_ratio(sample_count, dur_ms, CHARGE_SAMPLE_INTERVAL_SEC)
            ext["sample_count"] = ratio_info["sample_count"]
            ext["expected_sample_count"] = ratio_info["expected_sample_count"]
            ext["sample_ratio_pct"] = ratio_info["sample_ratio_pct"]

            # SOH 估算（安时积分法）：单次充电先算候选值，再与全部历史有效片段累加加权（见 soh_estimates）
            soh_single = None
            s_soc = cls._clean_opt_float(cycle.get("start_soc"), 0.0, 100.0)
            e_soc = cls._clean_opt_float(cycle.get("end_soc"), 0.0, 100.0)
            dsoc = ((e_soc - s_soc) / 100.0) if (s_soc is not None and e_soc is not None) else None
            if (not excluded_sample and not bool(cycle.get("is_in_progress"))
                    and energy_kwh >= 5.0
                    and dur is not None and dur >= 30.0
                    and dsoc is not None and 0.30 <= dsoc <= 1.0):
                cand = energy_kwh / dsoc / cap_nom * 100.0
                if 70.0 <= cand <= 115.0:
                    soh_single = round(cand, 1)
                    weight = 0.6 if bool(cycle.get("is_fast_charge")) else 1.0
                    if dsoc < 0.5:
                        weight *= 0.6
                    temps = [float(p["v"]) for p in cls._clean_curve_points(ext.get("temp_samples"))]
                    if temps:
                        avg_t = sum(temps) / len(temps)
                        if avg_t < 5.0 or avg_t > 45.0:
                            weight *= 0.4
                    soh_estimates.append((cand, weight))
            if soh_single is not None:
                ext["soh_single_pct"] = soh_single
            else:
                ext.pop("soh_single_pct", None)
            cycle["ext"] = ext
            anchor_odo = cls._clean_opt_float(cycle.get("anchor_odometer_km"), 0.0, 2_000_000.0)
            if anchor_odo is not None and energy_kwh >= 1.5 and not bool(cycle.get("is_in_progress")):
                prev_anchor_odo = anchor_odo
            if cur_odo is not None and not bool(cycle.get("is_in_progress")):
                prev_cycle, prev_cycle_odo = cycle, cur_odo
        if soh_estimates:
            total_w = sum(w for _, w in soh_estimates)
            soh_blend = round(sum(v * w for v, w in soh_estimates) / total_w, 1)
            for cycle in ordered:
                cext = dict(cycle.get("ext") or {})
                cext["soh_pct"] = soh_blend
                cext["soh_samples"] = len(soh_estimates)
                cext["soh_nominal_kwh"] = cap_nom
                cycle["ext"] = cext
        else:
            for cycle in ordered:
                cext = dict(cycle.get("ext") or {})
                for key in ("soh_pct", "soh_single_pct", "soh_samples", "soh_nominal_kwh"):
                    cext.pop(key, None)
                cycle["ext"] = cext

    @classmethod
    def _cycle_price_per_kwh(cls, cycle: Dict[str, Any]) -> Optional[float]:
        """与魔搭网页端一致的单次充电有效电价口径。"""
        ext = dict(cycle.get("ext") or {})
        manual = cls._clean_opt_float(ext.get("manual_price_cny"), 0.0, 100.0)
        auto = cls._clean_opt_float(ext.get("auto_price_cny"), 0.0, 100.0)
        return manual if manual is not None else (auto if not bool(cycle.get("is_fast_charge")) else None)

    @classmethod
    def _apply_charge_price_fields(cls, cycles: List[Dict[str, Any]]) -> None:
        """按魔搭网页端实际使用的电价口径输出 price_per_kwh，并计算每公里成本。"""
        for cycle in cycles:
            ext = dict(cycle.get("ext") or {})
            price = cls._cycle_price_per_kwh(cycle)
            if price is not None:
                ext["price_per_kwh"] = price
            else:
                ext.pop("price_per_kwh", None)
            cost = cls._clean_opt_float(ext.get("cost_cny"), 0.0, 1_000_000.0)
            gain = cls._clean_opt_float(ext.get("dynamic_range_gain_km"), 0.0, 3_000.0)
            if cost is not None and gain is not None and gain > 0:
                ext["cost_per_km_cny"] = round(cost / gain, 4)
            else:
                ext.pop("cost_per_km_cny", None)
            cycle["ext"] = ext

    def get_charge_ledger(self, vin: str, max_cycles: int = 2000) -> Dict[str, Any]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return {"vin": "", "anchor": None, "cycles": [], "pricing": None, "ac_pricing": None}
        safe_limit = max(1, min(int(max_cycles), self.MAX_STORED_CHARGE_CYCLES))

        def _exec(conn: Any) -> Dict[str, Any]:
            cur = conn.cursor()
            cur.execute(
                self._sql("SELECT * FROM charge_anchors WHERE vin = %s"),
                (clean_vin,),
            )
            anchor_row = cur.fetchone()
            anchor = self._row_to_anchor_dict(anchor_row) if anchor_row else None

            cur.execute(
                self._sql(
                    """
                    SELECT * FROM charge_cycles
                    WHERE vin = %s
                    ORDER BY start_time_ms DESC
                    LIMIT %s
                    """
                ),
                (clean_vin, safe_limit),
            )
            cycles = [self._row_to_cycle_dict(r) for r in cur.fetchall()]

            cur.execute(
                self._sql("SELECT config_cipher, updated_at_ms FROM charge_price_configs WHERE vin = %s"),
                (clean_vin,),
            )
            price_row = cur.fetchone()
            pricing: Optional[Dict[str, Any]] = None
            if price_row:
                try:
                    pricing = self.cipher.decrypt_json(str(price_row["config_cipher"]))
                except Exception:
                    pricing = None
            cur.execute(
                self._sql("SELECT config_cipher, updated_at_ms FROM charge_pricing_settings WHERE vin = %s"),
                (clean_vin,),
            )
            ac_row = cur.fetchone()
            ac_pricing: Optional[Dict[str, Any]] = None
            if ac_row:
                try:
                    ac_pricing = self.cipher.decrypt_json(str(ac_row["config_cipher"]))
                except Exception:
                    ac_pricing = None
            cur.close()
            effective_ac = ac_pricing or {
                "mode": "peak", "peak": 0.62, "valley": 0.32,
                "valley_start": "23:00", "valley_end": "07:00",
                "periods": [
                    {"start": "07:00", "end": "23:00", "price": 0.62},
                    {"start": "23:00", "end": "07:00", "price": 0.32},
                ],
            }
            from leap_client import estimate_battery_capacity_kwh
            nominal_kwh = self.get_cached_battery_capacity_kwh(clean_vin)
            if nominal_kwh is None:
                car_type = str(self.get_meta("car_type", "") or "")
                nominal_kwh = estimate_battery_capacity_kwh(car_type) if car_type else 53.0
            self.derive_charge_cycle_fields(cycles, nominal_capacity_kwh=nominal_kwh)
            for cycle in cycles:
                ext = dict(cycle.get("ext") or {})
                is_dc = bool(cycle.get("is_fast_charge"))
                eff = self.get_charge_efficiency(clean_vin, is_dc)
                grid_kwh = (
                    float(cycle["energy_kwh"]) * 100.0 / eff
                    if cycle.get("energy_kwh") is not None else None
                )
                ext["charge_efficiency_pct"] = eff
                if grid_kwh is not None:
                    ext["grid_energy_kwh"] = round(grid_kwh, 2)
                else:
                    ext.pop("grid_energy_kwh", None)
                if ext.get("manual_price_cny") is not None:
                    ext["cost_cny"] = ext.get("manual_cost_cny")
                    ext["price_source"] = "manual"
                elif not is_dc:
                    avg = self.ac_price_for_window(effective_ac, cycle["start_time_ms"], cycle["end_time_ms"])
                    if avg is not None:
                        ext["auto_price_cny"] = avg
                        ext["cost_cny"] = round(grid_kwh * avg, 2) if grid_kwh is not None else None
                        ext["price_source"] = "auto"
                else:
                    ext["price_source"] = "unset"
                cycle["ext"] = ext
            self._apply_charge_price_fields(cycles)
            return {
                "vin": clean_vin, "anchor": anchor, "cycles": cycles,
                "pricing": pricing, "ac_pricing": ac_pricing,
            }

        return self._run_with_retry(_exec)

    def sync_charge_ledger(
        self,
        vin: str,
        anchor: Optional[Dict[str, Any]] = None,
        cycles: Optional[List[Dict[str, Any]]] = None,
        pricing: Optional[Dict[str, Any]] = None,
        max_cycles: int = 2000,
    ) -> Dict[str, Any]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            raise ValueError("vin 不能为空")
        response_limit = max(1, min(int(max_cycles), self.MAX_STORED_CHARGE_CYCLES))
        storage_cap = self.MAX_STORED_CHARGE_CYCLES

        clean_anchor = self._sanitize_charge_anchor(clean_vin, anchor) if isinstance(anchor, dict) else None
        clean_cycles = (
            [c for c in (self._sanitize_charge_cycle(item) for item in cycles) if c is not None]
            if isinstance(cycles, list)
            else []
        )
        clean_pricing = self._sanitize_pricing_config(pricing) if isinstance(pricing, dict) else None
        ts_now = now_ms()

        def _exec(conn: Any) -> Dict[str, Any]:
            cur = conn.cursor()
            cur.execute(
                self._sql("SELECT * FROM charge_anchors WHERE vin = %s"),
                (clean_vin,),
            )
            anchor_row = cur.fetchone()
            stored_anchor = self._row_to_anchor_dict(anchor_row) if anchor_row else None

            cur.execute(
                self._sql(
                    """
                    SELECT * FROM charge_cycles
                    WHERE vin = %s
                    ORDER BY start_time_ms ASC
                    """
                ),
                (clean_vin,),
            )
            working: List[Dict[str, Any]] = [self._row_to_cycle_dict(r) for r in cur.fetchall()]

            cycles_changed = False
            for inc in sorted(clean_cycles, key=lambda x: int(x["start_time_ms"])):
                matching_indices = [
                    idx for idx, existing in enumerate(working) if self._is_same_charge_cycle(existing, inc)
                ]
                if not matching_indices:
                    working.append(inc)
                    cycles_changed = True
                else:
                    primary_idx = matching_indices[0]
                    merged = self._merge_charge_cycle_pair(working[primary_idx], inc)
                    for extra_idx in matching_indices[1:]:
                        merged = self._merge_charge_cycle_pair(working[extra_idx], merged)
                    if merged != working[primary_idx] or len(matching_indices) > 1:
                        working[primary_idx] = merged
                        for dup_idx in reversed(matching_indices[1:]):
                            working.pop(dup_idx)
                        cycles_changed = True

            if working:
                working.sort(key=lambda x: int(x["start_time_ms"]))
                if len(working) > storage_cap:
                    working = working[-storage_cap:]
                    cycles_changed = True

                # 仅在有效补能（>= 1.5 kWh）之间封账充后里程，防止 < 1.5 kWh 的短暂补电打断相邻有效周期的里程差
                effective_indices = [
                    idx for idx, c in enumerate(working) if float(c.get("energy_kwh") or 0.0) >= 1.5
                ]
                for pos, idx in enumerate(effective_indices):
                    cur_c = working[idx]
                    is_last_effective = pos == len(effective_indices) - 1
                    if is_last_effective:
                        if cur_c.get("settled_driven_km") is not None:
                            cur_c = {**cur_c, "settled_driven_km": None}
                            working[idx] = cur_c
                            cycles_changed = True
                    else:
                        nxt_c = working[effective_indices[pos + 1]]
                        cur_odo = cur_c.get("anchor_odometer_km")
                        nxt_odo = nxt_c.get("anchor_odometer_km")
                        sealed = cur_c.get("settled_driven_km")
                        if cur_odo is not None and nxt_odo is not None:
                            delta = round(float(nxt_odo) - float(cur_odo), 1)
                            if delta >= 0.5:
                                sealed = delta
                        if sealed != cur_c.get("settled_driven_km") or cur_c.get("is_in_progress"):
                            cur_c = {**cur_c, "settled_driven_km": sealed, "is_in_progress": False}
                            working[idx] = cur_c
                            cycles_changed = True

            if cycles_changed:
                cur.execute(self._sql("DELETE FROM charge_cycles WHERE vin = %s"), (clean_vin,))
                for item in working:
                    cur.execute(
                        self._sql(
                            """
                            INSERT INTO charge_cycles (
                                vin, start_time_ms, end_time_ms, is_fast_charge,
                                energy_kwh, energy_estimated, start_soc, end_soc,
                                soc_estimated, anchor_odometer_km, settled_driven_km,
                                is_in_progress, energy_slices_json, ext_json, updated_at_ms
                            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                            """
                        ),
                        (
                            clean_vin,
                            int(item["start_time_ms"]),
                            int(item["end_time_ms"]),
                            1 if item.get("is_fast_charge") else 0,
                            float(item["energy_kwh"]),
                            1 if item.get("energy_estimated") else 0,
                            item.get("start_soc"),
                            item.get("end_soc"),
                            1 if item.get("soc_estimated") else 0,
                            item.get("anchor_odometer_km"),
                            item.get("settled_driven_km"),
                            1 if item.get("is_in_progress") else 0,
                            json.dumps(item["energy_slices"], separators=(",", ":")) if item.get("energy_slices") else None,
                            json.dumps(item["ext"], ensure_ascii=False, separators=(",", ":")) if item.get("ext") else None,
                            ts_now,
                        ),
                    )

            merged_anchor = self._merge_charge_anchor(stored_anchor, clean_anchor)
            effective_latest = next(
                (c for c in reversed(working) if float(c.get("energy_kwh") or 0.0) >= 1.5 and c.get("anchor_odometer_km") is not None),
                None,
            )
            if effective_latest is not None:
                derived_anchor = {
                    "vin": clean_vin,
                    "anchor_mileage_km": float(effective_latest["anchor_odometer_km"]),
                    "charge_start_ms": int(effective_latest["start_time_ms"]),
                    "charge_end_ms": int(effective_latest["end_time_ms"]),
                    "start_soc": effective_latest.get("start_soc"),
                    "charged_to_soc": effective_latest.get("end_soc"),
                    "charged_energy_kwh": float(effective_latest["energy_kwh"]),
                    "is_approximate": False,
                    "is_in_progress": bool(effective_latest.get("is_in_progress", False)),
                }
                merged_anchor = self._merge_charge_anchor(merged_anchor, derived_anchor)

            if merged_anchor is not None and merged_anchor != stored_anchor:
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO charge_anchors (
                            vin, anchor_mileage_km, charge_start_ms, charge_end_ms,
                            start_soc, charged_to_soc, charged_energy_kwh,
                            is_approximate, is_in_progress, updated_at_ms
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (vin) DO UPDATE SET
                            anchor_mileage_km = EXCLUDED.anchor_mileage_km,
                            charge_start_ms = EXCLUDED.charge_start_ms,
                            charge_end_ms = EXCLUDED.charge_end_ms,
                            start_soc = EXCLUDED.start_soc,
                            charged_to_soc = EXCLUDED.charged_to_soc,
                            charged_energy_kwh = EXCLUDED.charged_energy_kwh,
                            is_approximate = EXCLUDED.is_approximate,
                            is_in_progress = EXCLUDED.is_in_progress,
                            updated_at_ms = EXCLUDED.updated_at_ms
                        """
                    ),
                    (
                        clean_vin,
                        float(merged_anchor["anchor_mileage_km"]),
                        merged_anchor.get("charge_start_ms"),
                        int(merged_anchor["charge_end_ms"]),
                        merged_anchor.get("start_soc"),
                        merged_anchor.get("charged_to_soc"),
                        merged_anchor.get("charged_energy_kwh"),
                        1 if merged_anchor.get("is_approximate") else 0,
                        1 if merged_anchor.get("is_in_progress") else 0,
                        ts_now,
                    ),
                )

            cur.execute(
                self._sql("SELECT config_cipher, updated_at_ms FROM charge_price_configs WHERE vin = %s"),
                (clean_vin,),
            )
            price_row = cur.fetchone()
            final_pricing: Optional[Dict[str, Any]] = None
            stored_price_ts = int(price_row["updated_at_ms"] or 0) if price_row else 0
            if price_row:
                try:
                    final_pricing = self.cipher.decrypt_json(str(price_row["config_cipher"]))
                except Exception:
                    final_pricing = None
                    stored_price_ts = 0

            if clean_pricing is not None and int(clean_pricing["updated_at_ms"]) > stored_price_ts:
                cipher_text = self.cipher.encrypt_json(clean_pricing)
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO charge_price_configs (vin, config_cipher, updated_at_ms)
                        VALUES (%s, %s, %s)
                        ON CONFLICT (vin) DO UPDATE SET
                            config_cipher = EXCLUDED.config_cipher,
                            updated_at_ms = EXCLUDED.updated_at_ms
                        """
                    ),
                    (clean_vin, cipher_text, int(clean_pricing["updated_at_ms"])),
                )
                final_pricing = clean_pricing

            cur.close()
            cycles_desc = list(reversed(working))[:response_limit]
            return {
                "vin": clean_vin,
                "anchor": merged_anchor,
                "cycles": cycles_desc,
                "pricing": final_pricing,
            }

        with self._write_lock:
            return self._run_with_retry(_exec)

    # ------------------------------------------------------------ 行程地名共享、爱车档案、驻车掉电与每日胎压/温控快照

    def update_trip_locations(self, vin: str, items: List[Dict[str, Any]]) -> int:
        """批量回填已解析的起终点短地名（供家人手机免配高德 Key 直接共享显示）。"""
        clean_vin = (vin or "").strip()
        if not isinstance(items, list) or not items:
            return 0
        ts_now = now_ms()

        def _clean_loc(val: Any) -> Optional[str]:
            if val is None or isinstance(val, bool):
                return None
            txt = str(val).strip()
            return txt[:80] if txt else None

        prepared: List[Tuple[int, Optional[str], Optional[str], bool]] = []
        for raw in items[:100]:
            if not isinstance(raw, dict):
                continue
            try:
                tid = int(raw.get("trip_id") if raw.get("trip_id") is not None else (raw.get("tripId") or 0))
            except (TypeError, ValueError):
                continue
            if tid <= 0:
                continue
            s_loc = _clean_loc(raw.get("start_location") if raw.get("start_location") is not None else raw.get("startLocation"))
            e_loc = _clean_loc(raw.get("end_location") if raw.get("end_location") is not None else raw.get("endLocation"))
            if s_loc is None and e_loc is None:
                continue
            overwrite = bool(raw.get("overwrite", False))
            prepared.append((tid, s_loc, e_loc, overwrite))

        if not prepared:
            return 0

        def _exec(conn: Any) -> int:
            cur = conn.cursor()
            updated_count = 0
            for tid, s_loc, e_loc, overwrite in prepared:
                set_clauses: List[str] = []
                set_params: List[Any] = []
                where_missing_clauses: List[str] = []

                if s_loc is not None:
                    if overwrite:
                        set_clauses.append("start_location = %s")
                        set_params.append(s_loc)
                    else:
                        set_clauses.append("start_location = COALESCE(NULLIF(start_location, ''), %s)")
                        set_params.append(s_loc)
                        where_missing_clauses.append("(start_location IS NULL OR start_location = '')")
                if e_loc is not None:
                    if overwrite:
                        set_clauses.append("end_location = %s")
                        set_params.append(e_loc)
                    else:
                        set_clauses.append("end_location = COALESCE(NULLIF(end_location, ''), %s)")
                        set_params.append(e_loc)
                        where_missing_clauses.append("(end_location IS NULL OR end_location = '')")

                if not set_clauses:
                    continue

                set_clauses.append("updated_at_ms = %s")
                set_params.append(ts_now)

                where_clauses = ["id = %s"]
                where_params: List[Any] = [tid]
                if not overwrite and where_missing_clauses:
                    where_clauses.append("(" + " OR ".join(where_missing_clauses) + ")")
                if clean_vin:
                    where_clauses.append("vin = %s")
                    where_params.append(clean_vin)

                sql = f"UPDATE trips SET {', '.join(set_clauses)} WHERE {' AND '.join(where_clauses)}"
                cur.execute(self._sql(sql), tuple(set_params + where_params))
                if cur.rowcount > 0:
                    updated_count += 1
            cur.close()
            return updated_count

        updated = self._run_with_retry(_exec)
        if updated > 0 and clean_vin:
            with self._lock:
                cached = self._active_trip_by_vin.get(clean_vin)
                if cached is not None:
                    for tid, s_loc, e_loc, overwrite in prepared:
                        if int(cached.get("id") or 0) == tid:
                            patched = dict(cached)
                            if s_loc and (overwrite or not patched.get("start_location")):
                                patched["start_location"] = s_loc
                            if e_loc and (overwrite or not patched.get("end_location")):
                                patched["end_location"] = e_loc
                            self._active_trip_by_vin[clean_vin] = patched
        return updated

    def auto_inherit_known_trip_locations(
        self,
        vin: Optional[str] = None,
        radius_km: float = 0.15,
    ) -> int:
        """从历史已有中文地名的行程锚点中就近（默认 150 米内）自动继承回填缺失地名：
        - start_location：active 与 completed 行程均可回填；
        - end_location：仅 completed 完结行程回填，严禁在行车途中提前写死终点。
        """
        clean_vin = (vin or "").strip()
        safe_radius = max(0.03, min(float(radius_km), 0.50))

        def _valid_coord(lat_v: Any, lon_v: Any) -> Optional[Tuple[float, float]]:
            if lat_v is None or lon_v is None or isinstance(lat_v, bool) or isinstance(lon_v, bool):
                return None
            try:
                lat_f = float(lat_v)
                lon_f = float(lon_v)
            except (TypeError, ValueError):
                return None
            if not (-90.0 <= lat_f <= 90.0 and -180.0 <= lon_f <= 180.0):
                return None
            if lat_f == 0.0 and lon_f == 0.0:
                return None
            return lat_f, lon_f

        def _query_anchors_and_targets(conn: Any) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
            cur = conn.cursor()
            if clean_vin:
                cur.execute(
                    self._sql(
                        """
                        SELECT id, start_lat, start_lon, start_location, end_lat, end_lon, end_location
                        FROM trips
                        WHERE vin = %s
                          AND ((start_location IS NOT NULL AND start_location != '')
                            OR (end_location IS NOT NULL AND end_location != ''))
                        ORDER BY start_time_ms DESC
                        LIMIT 1000
                        """
                    ),
                    (clean_vin,),
                )
                named_rows = [dict(r) for r in cur.fetchall()]
                cur.execute(
                    self._sql(
                        """
                        SELECT id, vin, status, distance_km, point_count, start_lat, start_lon, start_location, end_lat, end_lon, end_location
                        FROM trips
                        WHERE vin = %s
                          AND (
                              ((start_location IS NULL OR start_location = '') AND start_lat IS NOT NULL AND start_lon IS NOT NULL)
                              OR (status = 'completed' AND (end_location IS NULL OR end_location = '') AND end_lat IS NOT NULL AND end_lon IS NOT NULL)
                          )
                        ORDER BY start_time_ms DESC
                        LIMIT 200
                        """
                    ),
                    (clean_vin,),
                )
                target_rows = [dict(r) for r in cur.fetchall()]
            else:
                cur.execute(
                    """
                    SELECT id, start_lat, start_lon, start_location, end_lat, end_lon, end_location
                    FROM trips
                    WHERE (start_location IS NOT NULL AND start_location != '')
                       OR (end_location IS NOT NULL AND end_location != '')
                    ORDER BY start_time_ms DESC
                    LIMIT 1000
                    """
                )
                named_rows = [dict(r) for r in cur.fetchall()]
                cur.execute(
                    """
                    SELECT id, vin, status, distance_km, point_count, start_lat, start_lon, start_location, end_lat, end_lon, end_location
                    FROM trips
                    WHERE ((start_location IS NULL OR start_location = '') AND start_lat IS NOT NULL AND start_lon IS NOT NULL)
                       OR (status = 'completed' AND (end_location IS NULL OR end_location = '') AND end_lat IS NOT NULL AND end_lon IS NOT NULL)
                    ORDER BY start_time_ms DESC
                    LIMIT 200
                    """
                )
                target_rows = [dict(r) for r in cur.fetchall()]
            cur.close()
            return named_rows, target_rows

        named_rows, target_rows = self._run_with_retry(_query_anchors_and_targets)
        if not named_rows or not target_rows:
            return 0

        anchors: List[Tuple[int, float, float, str]] = []
        for r in named_rows:
            rid = int(r.get("id") or 0)
            s_name = str(r.get("start_location") or "").strip()
            e_name = str(r.get("end_location") or "").strip()
            sc = _valid_coord(r.get("start_lat"), r.get("start_lon"))
            ec = _valid_coord(r.get("end_lat"), r.get("end_lon"))
            if s_name and sc is not None:
                anchors.append((rid, sc[0], sc[1], s_name))
            if e_name and ec is not None:
                # 若起终点名称不同但 end_lat/end_lon 与起点重合（<30m，如进隧道丢 GPS 或 0 点桩记录），不将该终点名绑定在起点坐标上
                same_spot_diff_name = (
                    bool(s_name)
                    and s_name != e_name
                    and sc is not None
                    and haversine_km(sc[0], sc[1], ec[0], ec[1]) < 0.03
                )
                if not same_spot_diff_name:
                    anchors.append((rid, ec[0], ec[1], e_name))
        if not anchors:
            return 0

        def _nearest_name(lat_f: float, lon_f: float, target_tid: int, allow_self: bool) -> Optional[str]:
            best_d = safe_radius + 1.0
            best_n: Optional[str] = None
            for a_tid, a_lat, a_lon, a_name in anchors:
                if a_tid == target_tid and not allow_self:
                    continue
                d = haversine_km(lat_f, lon_f, a_lat, a_lon)
                if d <= safe_radius and d < best_d:
                    best_d = d
                    best_n = a_name
            return best_n

        patches_by_vin: Dict[str, List[Dict[str, Any]]] = {}
        for t in target_rows:
            tid = int(t.get("id") or 0)
            if tid <= 0:
                continue
            allow_self = int(t.get("point_count") or 0) >= 2 or float(t.get("distance_km") or 0.0) >= 0.1
            s_patch: Optional[str] = None
            e_patch: Optional[str] = None
            if not str(t.get("start_location") or "").strip():
                sc = _valid_coord(t.get("start_lat"), t.get("start_lon"))
                if sc is not None:
                    s_patch = _nearest_name(sc[0], sc[1], tid, allow_self)
            if str(t.get("status") or "") == "completed" and not str(t.get("end_location") or "").strip():
                ec = _valid_coord(t.get("end_lat"), t.get("end_lon"))
                if ec is not None:
                    e_patch = _nearest_name(ec[0], ec[1], tid, allow_self)
            if s_patch or e_patch:
                row_vin = str(t.get("vin") or clean_vin).strip()
                patches_by_vin.setdefault(row_vin, []).append(
                    {
                        "trip_id": tid,
                        "start_location": s_patch,
                        "end_location": e_patch,
                        "overwrite": False,
                    }
                )

        total_updated = 0
        for row_vin, items in patches_by_vin.items():
            total_updated += self.update_trip_locations(row_vin, items)
        return total_updated

    @classmethod
    def _sanitize_vehicle_profile(cls, raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not isinstance(raw, dict):
            return None
        try:
            updated_at_ms = int(
                raw.get("updated_at_ms") if raw.get("updated_at_ms") is not None else (raw.get("updatedAtMs") or 0)
            )
        except (TypeError, ValueError):
            return None
        if updated_at_ms <= 0:
            return None

        def _s(key_snake: str, key_camel: str, max_len: int = 48) -> str:
            val = raw.get(key_snake) if raw.get(key_snake) is not None else raw.get(key_camel)
            if val is None or isinstance(val, bool):
                return ""
            return str(val).strip()[:max_len]

        power_raw = _s("power_type", "powerType", 24).lower()
        power_type = power_raw if power_raw in ("pure_electric", "range_extender") else ""

        battery_cap = cls._clean_opt_float(
            raw.get("battery_capacity_kwh") if raw.get("battery_capacity_kwh") is not None else raw.get("batteryCapacityKwh"),
            10.0,
            200.0,
        )
        fuel_tank = cls._clean_opt_float(
            raw.get("fuel_tank_liters") if raw.get("fuel_tank_liters") is not None else raw.get("fuelTankLiters"),
            10.0,
            120.0,
        )
        fuel_price = cls._clean_opt_float(
            raw.get("fuel_price") if raw.get("fuel_price") is not None else raw.get("fuelPrice"),
            3.0,
            20.0,
        )
        ac_eff = cls._clean_opt_float(
            raw.get("ac_charge_efficiency_pct") if raw.get("ac_charge_efficiency_pct") is not None else raw.get("acChargeEfficiencyPct"),
            50.0,
            100.0,
        )
        dc_eff = cls._clean_opt_float(
            raw.get("dc_charge_efficiency_pct") if raw.get("dc_charge_efficiency_pct") is not None else raw.get("dcChargeEfficiencyPct"),
            50.0,
            100.0,
        )
        nick_explicit_raw = (
            raw.get("nickname_explicit")
            if raw.get("nickname_explicit") is not None
            else raw.get("nicknameExplicit", False)
        )
        return {
            "updated_at_ms": updated_at_ms,
            "model_year": _s("model_year", "modelYear", 24),
            "power_type": power_type,
            "model": _s("model", "model", 32),
            "color": _s("color", "color", 32),
            "nickname": _s("nickname", "nickname", 32),
            "nickname_explicit": bool(int(nick_explicit_raw) if isinstance(nick_explicit_raw, (int, float)) else nick_explicit_raw),
            "battery_capacity_kwh": round(battery_cap, 2) if battery_cap is not None else None,
            "ac_charge_efficiency_pct": round(ac_eff, 1) if ac_eff is not None else None,
            "dc_charge_efficiency_pct": round(dc_eff, 1) if dc_eff is not None else None,
            "fuel_tank_liters": round(fuel_tank, 1) if fuel_tank is not None else None,
            "fuel_price": round(fuel_price, 2) if fuel_price is not None else None,
        }

    def get_vehicle_profile(self, vin: str) -> Optional[Dict[str, Any]]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return None

        def _exec(conn: Any) -> Optional[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql("SELECT profile_cipher FROM vehicle_profiles WHERE vin = %s"),
                (clean_vin,),
            )
            row = cur.fetchone()
            cur.close()
            if not row:
                return None
            try:
                return self.cipher.decrypt_json(str(row["profile_cipher"]))
            except Exception:
                return None

        return self._run_with_retry(_exec)

    def get_cached_battery_capacity_kwh(self, vin: str) -> Optional[float]:
        """读取用户已同步的精准电池容量（带写穿透内存缓存，仅在确实需要落盘计算度数时按需查询一次）。"""
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return None
        with self._lock:
            if clean_vin in self._profile_cap_by_vin:
                return self._profile_cap_by_vin[clean_vin]
        prof = self.get_vehicle_profile(clean_vin)
        cap = (
            float(prof["battery_capacity_kwh"])
            if (isinstance(prof, dict) and prof.get("battery_capacity_kwh") is not None)
            else None
        )
        with self._lock:
            self._profile_cap_by_vin[clean_vin] = cap
        return cap

    def get_charge_efficiency(self, vin: str, is_fast_charge: bool = False) -> float:
        """读取车辆档案中的交流/直流充电效率（百分比）；未设置时沿用零控 App 默认值 90% / 92%。"""
        clean_vin = (vin or "").strip()
        default_eff = 92.0 if is_fast_charge else 90.0
        if not clean_vin:
            return default_eff
        cache_key = (clean_vin, bool(is_fast_charge))
        with self._lock:
            if cache_key in self._profile_eff_by_vin:
                return self._profile_eff_by_vin[cache_key]
        prof = self.get_vehicle_profile(clean_vin)
        field = "dc_charge_efficiency_pct" if is_fast_charge else "ac_charge_efficiency_pct"
        val = prof.get(field) if isinstance(prof, dict) else None
        eff = self._clean_opt_float(val, 50.0, 100.0)
        result = round(eff, 1) if eff is not None else default_eff
        with self._lock:
            self._profile_eff_by_vin[cache_key] = result
        return result

    def sync_vehicle_profile(self, vin: str, profile: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            raise ValueError("vin 不能为空")
        clean_inc = self._sanitize_vehicle_profile(profile) if isinstance(profile, dict) else None

        def _exec(conn: Any) -> Dict[str, Any]:
            cur = conn.cursor()
            cur.execute(
                self._sql("SELECT profile_cipher, updated_at_ms FROM vehicle_profiles WHERE vin = %s"),
                (clean_vin,),
            )
            row = cur.fetchone()
            stored: Optional[Dict[str, Any]] = None
            stored_ts = int(row["updated_at_ms"] or 0) if row else 0
            if row:
                try:
                    stored = self.cipher.decrypt_json(str(row["profile_cipher"]))
                except Exception:
                    stored = None
                    stored_ts = 0

            final_profile = stored
            if clean_inc is not None and int(clean_inc["updated_at_ms"]) > stored_ts:
                # 若新提交的某项外观/能耗字段为空而旧档案已有值，平滑继承非空字段；
                # 仅当客户端显式标明 nickname_explicit=True 时才允许用 "" 清空云端已有昵称，防止新手机确认动力类型时误清空车主昵称
                merged_profile = dict(clean_inc)
                if stored is not None:
                    for opt_key in ("model_year", "power_type", "model", "color", "battery_capacity_kwh",
                                    "ac_charge_efficiency_pct", "dc_charge_efficiency_pct",
                                    "fuel_tank_liters", "fuel_price"):
                        if not merged_profile.get(opt_key) and stored.get(opt_key):
                            merged_profile[opt_key] = stored[opt_key]
                    if (not merged_profile.get("nickname")) and (not merged_profile.get("nickname_explicit")) and stored.get("nickname"):
                        merged_profile["nickname"] = stored["nickname"]
                cipher_text = self.cipher.encrypt_json(merged_profile)
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO vehicle_profiles (vin, profile_cipher, updated_at_ms)
                        VALUES (%s, %s, %s)
                        ON CONFLICT (vin) DO UPDATE SET
                            profile_cipher = EXCLUDED.profile_cipher,
                            updated_at_ms = EXCLUDED.updated_at_ms
                        """
                    ),
                    (clean_vin, cipher_text, int(merged_profile["updated_at_ms"])),
                )
                final_profile = merged_profile

            cur.close()
            return {"vin": clean_vin, "profile": final_profile}

        with self._write_lock:
            result = self._run_with_retry(_exec)
        prof_res = result.get("profile")
        if isinstance(prof_res, dict):
            with self._lock:
                self._profile_cap_by_vin[clean_vin] = (
                    float(prof_res["battery_capacity_kwh"])
                    if prof_res.get("battery_capacity_kwh") is not None
                    else None
                )
                self._profile_eff_by_vin.pop((clean_vin, False), None)
                self._profile_eff_by_vin.pop((clean_vin, True), None)
        return result

    def recalc_estimated_history(self, vin: str, capacity_kwh: float) -> Dict[str, Any]:
        """按新电池容量重算历史「ΔSOC × 容量」估算值；官方度数与手填实付金额保持不变。"""
        clean_vin = (vin or "").strip()
        cap = self._clean_opt_float(capacity_kwh, 10.0, 200.0)
        if not clean_vin or cap is None:
            return {"vin": clean_vin, "charges": 0, "trips": 0, "parked_drains": 0}

        def _exec(conn: Any) -> Dict[str, Any]:
            cur = conn.cursor()
            charges = 0
            cur.execute(
                self._sql(
                    "SELECT id, start_soc, end_soc, is_fast_charge, ext_json FROM charge_cycles "
                    "WHERE vin = %s AND energy_estimated = 1 AND start_soc IS NOT NULL AND end_soc IS NOT NULL "
                    "AND end_soc > start_soc"
                ),
                (clean_vin,),
            )
            for row in cur.fetchall():
                new_kwh = round((float(row["end_soc"]) - float(row["start_soc"])) / 100.0 * cap, 2)
                if new_kwh <= 0:
                    continue
                ext: Dict[str, Any] = {}
                try:
                    loaded = json.loads(row["ext_json"] or "{}")
                    if isinstance(loaded, dict):
                        ext = loaded
                except Exception:
                    ext = {}
                if ext.get("price_source") == "auto" and ext.get("auto_price_cny") is not None:
                    eff = self.get_charge_efficiency(clean_vin, bool(row["is_fast_charge"]))
                    ext["cost_cny"] = round(new_kwh * 100.0 / eff * float(ext["auto_price_cny"]), 2)
                cur.execute(
                    self._sql("UPDATE charge_cycles SET energy_kwh = %s, ext_json = %s WHERE id = %s"),
                    (new_kwh, json.dumps(ext, ensure_ascii=False, separators=(",", ":")), row["id"]),
                )
                charges += 1

            cur.execute(
                self._sql(
                    "SELECT id, start_soc, end_soc FROM trips WHERE vin = %s "
                    "AND driver_ec_kwh IS NULL AND ac_ec_kwh IS NULL AND other_ec_kwh IS NULL "
                    "AND energy_kwh IS NOT NULL AND start_soc IS NOT NULL AND end_soc IS NOT NULL "
                    "AND start_soc > end_soc"
                ),
                (clean_vin,),
            )
            trip_rows = cur.fetchall()
            for row in trip_rows:
                new_kwh = round((float(row["start_soc"]) - float(row["end_soc"])) / 100.0 * cap, 2)
                if new_kwh > 0:
                    cur.execute(self._sql("UPDATE trips SET energy_kwh = %s WHERE id = %s"), (new_kwh, row["id"]))

            cur.execute(
                self._sql(
                    "SELECT id, start_soc, end_soc FROM parked_drain_logs "
                    "WHERE vin = %s AND start_soc IS NOT NULL AND end_soc IS NOT NULL AND start_soc > end_soc"
                ),
                (clean_vin,),
            )
            drain_rows = cur.fetchall()
            for row in drain_rows:
                new_kwh = round((float(row["start_soc"]) - float(row["end_soc"])) / 100.0 * cap, 2)
                if new_kwh > 0:
                    cur.execute(
                        self._sql("UPDATE parked_drain_logs SET energy_kwh = %s WHERE id = %s"), (new_kwh, row["id"])
                    )
            cur.close()
            return {"vin": clean_vin, "capacity_kwh": cap, "charges": charges,
                    "trips": len(trip_rows), "parked_drains": len(drain_rows)}

        return self._run_with_retry(_exec)

    def record_parked_drain(
        self,
        vin: str,
        start_time_ms: int,
        end_time_ms: int,
        start_soc: float,
        end_soc: float,
        energy_kwh: float,
        sentry_active_ratio: float = 0.0,
        min_battery_temp_c: Optional[float] = None,
        start_range_km: Optional[float] = None,
        end_range_km: Optional[float] = None,
        start_cltc_range_km: Optional[float] = None,
        end_cltc_range_km: Optional[float] = None,
        odometer_km: Optional[float] = None,
        max_logs: int = 200,
    ) -> Optional[int]:
        """落盘单次有效驻车待机掉电记录（零经纬度坐标，按 start_time_ms 幂等防重）。"""
        clean_vin = (vin or "").strip()
        if not clean_vin or end_time_ms <= start_time_ms:
            return None
        dur_h = round((end_time_ms - start_time_ms) / 3_600_000.0, 2)
        soc_drop = round(float(start_soc) - float(end_soc), 1)
        # 与 poller 同步放宽到 0.1% SOC，覆盖长时驻车仅掉 0.1% 却对应约 2 km 续航的场景。
        if dur_h < 1.0 or soc_drop < 0.1 or energy_kwh <= 0.0:
            return None
        ratio = round(max(0.0, min(1.0, float(sentry_active_ratio))), 2)
        ts_now = now_ms()

        def _exec(conn: Any) -> int:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    SELECT id FROM parked_drain_logs
                    WHERE vin = %s AND ABS(start_time_ms - %s) <= 600000
                    LIMIT 1
                    """
                ),
                (clean_vin, int(start_time_ms)),
            )
            existing = cur.fetchone()
            if existing:
                row_id = int(existing["id"])
                cur.execute(
                    self._sql(
                        """
                        UPDATE parked_drain_logs SET
                            end_time_ms = %s,
                            duration_hours = %s,
                            start_soc = %s,
                            end_soc = %s,
                            soc_drop_pct = %s,
                            energy_kwh = %s,
                            sentry_active_ratio = %s,
                            min_battery_temp_c = COALESCE(%s, min_battery_temp_c),
                            start_range_km = COALESCE(%s, start_range_km),
                            end_range_km = COALESCE(%s, end_range_km),
                            start_cltc_range_km = COALESCE(%s, start_cltc_range_km),
                            end_cltc_range_km = COALESCE(%s, end_cltc_range_km),
                            odometer_km = COALESCE(%s, odometer_km)
                        WHERE id = %s
                        """
                    ),
                    (
                        int(end_time_ms),
                        dur_h,
                        round(float(start_soc), 1),
                        round(float(end_soc), 1),
                        soc_drop,
                        round(float(energy_kwh), 2),
                        ratio,
                        min_battery_temp_c,
                        start_range_km,
                        end_range_km,
                        start_cltc_range_km,
                        end_cltc_range_km,
                        odometer_km,
                        row_id,
                    ),
                )
            else:
                if self.is_sqlite:
                    cur.execute(
                        """
                        INSERT INTO parked_drain_logs (
                            vin, start_time_ms, end_time_ms, duration_hours,
                            start_soc, end_soc, soc_drop_pct, energy_kwh,
                            sentry_active_ratio, min_battery_temp_c, start_range_km, end_range_km,
                            start_cltc_range_km, end_cltc_range_km, odometer_km, created_at_ms
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            clean_vin,
                            int(start_time_ms),
                            int(end_time_ms),
                            dur_h,
                            round(float(start_soc), 1),
                            round(float(end_soc), 1),
                            soc_drop,
                            round(float(energy_kwh), 2),
                            ratio,
                            min_battery_temp_c,
                            start_range_km,
                            end_range_km,
                            start_cltc_range_km,
                            end_cltc_range_km,
                            odometer_km,
                            ts_now,
                        ),
                    )
                    row_id = int(cur.lastrowid)
                else:
                    cur.execute(
                        """
                        INSERT INTO parked_drain_logs (
                            vin, start_time_ms, end_time_ms, duration_hours,
                            start_soc, end_soc, soc_drop_pct, energy_kwh,
                            sentry_active_ratio, min_battery_temp_c, start_range_km, end_range_km,
                            start_cltc_range_km, end_cltc_range_km, odometer_km, created_at_ms
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        RETURNING id
                        """,
                        (
                            clean_vin,
                            int(start_time_ms),
                            int(end_time_ms),
                            dur_h,
                            round(float(start_soc), 1),
                            round(float(end_soc), 1),
                            soc_drop,
                            round(float(energy_kwh), 2),
                            ratio,
                            min_battery_temp_c,
                            start_range_km,
                            end_range_km,
                            start_cltc_range_km,
                            end_cltc_range_km,
                            odometer_km,
                            ts_now,
                        ),
                    )
                    row_id = int(cur.fetchone()["id"])

                # 滚动保留最近 max_logs 条
                cur.execute(
                    self._sql(
                        """
                        DELETE FROM parked_drain_logs
                        WHERE vin = %s AND id NOT IN (
                            SELECT id FROM parked_drain_logs
                            WHERE vin = %s
                            ORDER BY start_time_ms DESC
                            LIMIT %s
                        )
                        """
                    ),
                    (clean_vin, clean_vin, max(10, int(max_logs))),
                )
            cur.close()
            return row_id

        with self._write_lock:
            return self._run_with_retry(_exec)

    def list_parked_drains(self, vin: str, limit: int = 100) -> List[Dict[str, Any]]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return []
        safe_limit = max(1, min(int(limit), 200))

        def _exec(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    SELECT * FROM parked_drain_logs
                    WHERE vin = %s
                    ORDER BY start_time_ms DESC
                    LIMIT %s
                    """
                ),
                (clean_vin, safe_limit),
            )
            rows = [dict(r) for r in cur.fetchall()]
            cur.close()
            return rows

        return self._run_with_retry(_exec)

    def repair_missing_parked_drains_from_trips(self) -> int:
        """从相邻已完结行程的驻车空档（>=1h、掉电>=0.1%、里程未变且期间无补能）幂等回填漏记的驻车掉电。"""
        from leap_client import estimate_battery_capacity_kwh

        session = None
        try:
            session = self.load_session()
        except Exception:
            session = None

        def _scan(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                """
                SELECT id, vin, start_time_ms, end_time_ms, start_mileage, end_mileage, start_soc, end_soc, start_fuel_soc
                FROM trips
                WHERE status = 'completed'
                ORDER BY vin ASC, start_time_ms ASC, id ASC
                """
            )
            all_trips = [dict(r) for r in cur.fetchall()]
            if len(all_trips) < 2:
                cur.close()
                return []

            cur.execute("SELECT vin, start_time_ms, end_time_ms FROM charge_cycles")
            charges_by_vin: Dict[str, List[Tuple[int, int]]] = {}
            for cr in cur.fetchall():
                c_vin = str(cr["vin"] or "").strip()
                if c_vin:
                    charges_by_vin.setdefault(c_vin, []).append(
                        (int(cr["start_time_ms"] or 0), int(cr["end_time_ms"] or 0))
                    )

            cur.execute("SELECT vin, start_time_ms, end_time_ms FROM parked_drain_logs")
            existing_by_vin: Dict[str, List[Tuple[int, int]]] = {}
            for dr in cur.fetchall():
                d_vin = str(dr["vin"] or "").strip()
                if d_vin:
                    existing_by_vin.setdefault(d_vin, []).append(
                        (int(dr["start_time_ms"] or 0), int(dr["end_time_ms"] or 0))
                    )

            cur.close()

            by_vin: Dict[str, List[Dict[str, Any]]] = {}
            for tr in all_trips:
                v = str(tr.get("vin") or "").strip()
                if v:
                    by_vin.setdefault(v, []).append(tr)

            candidates: List[Dict[str, Any]] = []
            for v, v_trips in by_vin.items():
                v_charges = charges_by_vin.get(v, [])
                v_existing = existing_by_vin.get(v, [])
                for i in range(len(v_trips) - 1):
                    prev_t = v_trips[i]
                    next_t = v_trips[i + 1]
                    s_ms = int(prev_t.get("end_time_ms") or 0)
                    e_ms = int(next_t.get("start_time_ms") or 0)
                    dur_ms = e_ms - s_ms
                    if not (3_600_000 <= dur_ms <= 30 * 24 * 3_600_000):
                        continue
                    if prev_t.get("end_soc") is None or next_t.get("start_soc") is None:
                        continue
                    s_soc = float(prev_t["end_soc"])
                    e_soc = float(next_t["start_soc"])
                    soc_drop = round(s_soc - e_soc, 2)
                    if not (0.1 <= soc_drop <= 50.0):
                        continue
                    m1 = prev_t.get("end_mileage")
                    m2 = next_t.get("start_mileage")
                    if m1 is not None and m2 is not None and abs(float(m2) - float(m1)) > 1.0:
                        continue
                    has_charge = any(
                        cs <= (e_ms + 600_000) and ce >= (s_ms - 600_000)
                        for (cs, ce) in v_charges
                    )
                    if has_charge:
                        continue
                    already_logged = any(
                        abs(es - s_ms) <= 1_800_000 or (es < e_ms and ee > s_ms)
                        for (es, ee) in v_existing
                    )
                    if already_logged:
                        continue
                    candidates.append(
                        {
                            "vin": v,
                            "start_time_ms": s_ms,
                            "end_time_ms": e_ms,
                            "start_soc": s_soc,
                            "end_soc": e_soc,
                            "soc_drop": soc_drop,
                            "odometer_km": float(m1) if m1 is not None else (float(m2) if m2 is not None else None),
                            "has_fuel": prev_t.get("start_fuel_soc") is not None or next_t.get("start_fuel_soc") is not None,
                        }
                    )
            return candidates

        to_insert = self._run_with_retry(_scan)
        repaired = 0
        for item in to_insert:
            v = item["vin"]
            custom_cap = self.get_cached_battery_capacity_kwh(v)
            car_type = session.selected_car_type if (session and session.selected_vin == v) else ""
            cap = (
                custom_cap
                if (custom_cap is not None and 10.0 <= custom_cap <= 200.0)
                else estimate_battery_capacity_kwh(car_type, has_fuel=bool(item["has_fuel"]))
            )
            energy_kwh = round((float(item["soc_drop"]) / 100.0) * cap, 2)
            if energy_kwh <= 0.0:
                continue
            rid = self.record_parked_drain(
                vin=v,
                start_time_ms=int(item["start_time_ms"]),
                end_time_ms=int(item["end_time_ms"]),
                start_soc=float(item["start_soc"]),
                end_soc=float(item["end_soc"]),
                energy_kwh=energy_kwh,
                sentry_active_ratio=0.0,
                min_battery_temp_c=None,
                odometer_km=item["odometer_km"],
            )
            if rid is not None:
                repaired += 1
        return repaired

    def get_latest_parked_baseline_from_trips(
        self,
        vin: str,
        event_ts_ms: int,
        cur_mileage: Optional[float],
    ) -> Optional[Dict[str, Any]]:
        """当蓝绿滚动部署（新容器先于旧容器 SIGTERM 启动）或硬崩溃导致内存快照缺失时，从上一趟停稳终点或最近停充终点无缝接续驻车基线。"""
        clean_vin = (vin or "").strip()
        if not clean_vin or event_ts_ms <= 0:
            return None

        def _exec(conn: Any) -> Optional[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql("SELECT id FROM trips WHERE vin = %s AND status = 'active' LIMIT 1"),
                (clean_vin,),
            )
            if cur.fetchone() is not None:
                cur.close()
                return None

            cur.execute(
                self._sql(
                    """
                    SELECT end_time_ms, end_soc, end_mileage
                    FROM trips
                    WHERE vin = %s AND status = 'completed' AND end_soc IS NOT NULL
                    ORDER BY end_time_ms DESC, id DESC
                    LIMIT 1
                    """
                ),
                (clean_vin,),
            )
            last_trip = cur.fetchone()

            cur.execute(
                self._sql(
                    """
                    SELECT end_time_ms, end_soc, anchor_odometer_km, is_in_progress
                    FROM charge_cycles
                    WHERE vin = %s AND end_soc IS NOT NULL
                    ORDER BY end_time_ms DESC, id DESC
                    LIMIT 1
                    """
                ),
                (clean_vin,),
            )
            last_chg = cur.fetchone()
            cur.close()

            if last_chg is not None and int(last_chg["is_in_progress"] or 0) == 1:
                return None

            t_end = int(last_trip["end_time_ms"] or 0) if last_trip is not None else 0
            c_end = int(last_chg["end_time_ms"] or 0) if last_chg is not None else 0
            if t_end <= 0 and c_end <= 0:
                return None

            if c_end > t_end:
                base_ts = c_end
                base_soc = float(last_chg["end_soc"])
                base_odo = float(last_chg["anchor_odometer_km"]) if last_chg["anchor_odometer_km"] is not None else None
            else:
                base_ts = t_end
                base_soc = float(last_trip["end_soc"])
                base_odo = float(last_trip["end_mileage"]) if last_trip["end_mileage"] is not None else None

            if not (0.0 <= base_soc <= 100.0):
                return None
            if not (0 < (event_ts_ms - base_ts) <= 72 * 3_600_000):
                return None
            if (
                base_odo is not None
                and cur_mileage is not None
                and cur_mileage > 0.0
                and abs(cur_mileage - base_odo) > 1.0
            ):
                return None

            return {
                "start_ts_ms": base_ts,
                "last_ts_ms": base_ts,
                "last_flushed_ms": base_ts,
                "start_soc": base_soc,
                "last_soc": base_soc,
                "odometer_km": base_odo,
                "sentry_on_ms": 0,
                "sentry_total_ms": 0,
                "last_sentry_state": None,
                "last_sentry_ts_ms": 0,
                "sentry_samples_total": 0,
                "sentry_samples_on": 0,
                "min_temp_c": None,
            }

        return self._run_with_retry(_exec)

    def upsert_health_snapshot(
        self,
        vin: str,
        day_key: str,
        ts_ms: int,
        lf_kpa: Optional[float] = None,
        rf_kpa: Optional[float] = None,
        lr_kpa: Optional[float] = None,
        rr_kpa: Optional[float] = None,
        min_battery_temp_c: Optional[float] = None,
        odometer_km: Optional[float] = None,
        max_days: int = 120,
    ) -> None:
        """按自然日（YYYY-MM-DD）幂等写入或更新单条四轮胎压与电池最低温度快照（零坐标落库）。"""
        clean_vin = (vin or "").strip()
        clean_day = (day_key or "").strip()[:10]
        if not clean_vin or not re.match(r"^\d{4}-\d{2}-\d{2}$", clean_day):
            return
        has_any_tire = any(v is not None for v in (lf_kpa, rf_kpa, lr_kpa, rr_kpa))
        if not has_any_tire and min_battery_temp_c is None:
            return

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    SELECT ts_ms, lf_kpa, rf_kpa, lr_kpa, rr_kpa, min_battery_temp_c, odometer_km
                    FROM vehicle_health_snapshots
                    WHERE vin = %s AND day_key = %s
                    """
                ),
                (clean_vin, clean_day),
            )
            existing = cur.fetchone()
            if existing is not None:
                ex = dict(existing)
                ex_ts = int(ex.get("ts_ms") or 0)
                inc_ts = int(ts_ms)
                ex_tires = (ex.get("lf_kpa"), ex.get("rf_kpa"), ex.get("lr_kpa"), ex.get("rr_kpa"))
                inc_tires = (lf_kpa, rf_kpa, lr_kpa, rr_kpa)
                ex_cnt = sum(1 for v in ex_tires if v is not None)
                inc_cnt = sum(1 for v in inc_tires if v is not None)
                # 四轮原子热力组：有效轮数更多者优先；轮数相同时保留当日最早首趟冷胎基准
                if inc_cnt > ex_cnt or (inc_cnt == ex_cnt and inc_ts > 0 and (ex_ts <= 0 or inc_ts < ex_ts)):
                    merged_tires = inc_tires
                    merged_ts = inc_ts if inc_ts > 0 else ex_ts
                else:
                    merged_tires = ex_tires
                    merged_ts = ex_ts if ex_ts > 0 else inc_ts

                ex_temp = float(ex["min_battery_temp_c"]) if ex.get("min_battery_temp_c") is not None else None
                if ex_temp is not None and min_battery_temp_c is not None:
                    merged_temp: Optional[float] = min(ex_temp, float(min_battery_temp_c))
                else:
                    merged_temp = float(min_battery_temp_c) if min_battery_temp_c is not None else ex_temp

                ex_odo = float(ex["odometer_km"]) if ex.get("odometer_km") is not None else None
                if ex_odo is not None and odometer_km is not None:
                    merged_odo: Optional[float] = max(ex_odo, float(odometer_km))
                else:
                    merged_odo = float(odometer_km) if odometer_km is not None else ex_odo
            else:
                merged_tires = (lf_kpa, rf_kpa, lr_kpa, rr_kpa)
                merged_ts = int(ts_ms)
                merged_temp = float(min_battery_temp_c) if min_battery_temp_c is not None else None
                merged_odo = float(odometer_km) if odometer_km is not None else None

            cur.execute(
                self._sql(
                    """
                    INSERT INTO vehicle_health_snapshots (
                        vin, day_key, ts_ms, lf_kpa, rf_kpa, lr_kpa, rr_kpa,
                        min_battery_temp_c, odometer_km
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (vin, day_key) DO UPDATE SET
                        ts_ms = EXCLUDED.ts_ms,
                        lf_kpa = EXCLUDED.lf_kpa,
                        rf_kpa = EXCLUDED.rf_kpa,
                        lr_kpa = EXCLUDED.lr_kpa,
                        rr_kpa = EXCLUDED.rr_kpa,
                        min_battery_temp_c = EXCLUDED.min_battery_temp_c,
                        odometer_km = EXCLUDED.odometer_km
                    """
                ),
                (
                    clean_vin,
                    clean_day,
                    merged_ts,
                    merged_tires[0],
                    merged_tires[1],
                    merged_tires[2],
                    merged_tires[3],
                    merged_temp,
                    merged_odo,
                ),
            )
            cur.execute(
                self._sql(
                    """
                    DELETE FROM vehicle_health_snapshots
                    WHERE vin = %s AND day_key NOT IN (
                        SELECT day_key FROM vehicle_health_snapshots
                        WHERE vin = %s
                        ORDER BY day_key DESC
                        LIMIT %s
                    )
                    """
                ),
                (clean_vin, clean_vin, max(15, int(max_days))),
            )
            cur.close()

        with self._write_lock:
            self._run_with_retry(_exec)

    def list_health_snapshots(self, vin: str, limit: int = 90) -> List[Dict[str, Any]]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return []
        safe_limit = max(1, min(int(limit), 120))

        def _exec(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    SELECT day_key, ts_ms, lf_kpa, rf_kpa, lr_kpa, rr_kpa, min_battery_temp_c, odometer_km
                    FROM vehicle_health_snapshots
                    WHERE vin = %s
                    ORDER BY day_key DESC
                    LIMIT %s
                    """
                ),
                (clean_vin, safe_limit),
            )
            rows = [dict(r) for r in cur.fetchall()]
            cur.close()
            return rows

        return self._run_with_retry(_exec)

    # ---------- 官方云日/周/月统计与官方充电记录库表 ----------

    def upsert_official_daily_stats(self, vin: str, rows: List[Dict[str, Any]]) -> int:
        clean_vin = (vin or "").strip()
        if not clean_vin or not rows:
            return 0
        ts = now_ms()

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            for r in rows:
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO official_daily_stats (
                            vin, day_key, mileage_km, energy_kwh, drive_ec, ac_ec, other_ec,
                            mileage_source, ec_source, updated_at_ms
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (vin, day_key) DO UPDATE SET
                            mileage_km = EXCLUDED.mileage_km,
                            energy_kwh = EXCLUDED.energy_kwh,
                            drive_ec = EXCLUDED.drive_ec,
                            ac_ec = EXCLUDED.ac_ec,
                            other_ec = EXCLUDED.other_ec,
                            mileage_source = EXCLUDED.mileage_source,
                            ec_source = EXCLUDED.ec_source,
                            updated_at_ms = EXCLUDED.updated_at_ms
                        """
                    ),
                    (
                        clean_vin,
                        str(r["day_key"])[:10],
                        r.get("mileage_km"),
                        r.get("energy_kwh"),
                        r.get("drive_ec"),
                        r.get("ac_ec"),
                        r.get("other_ec"),
                        r.get("mileage_source") or "",
                        r.get("ec_source") or "",
                        r.get("updated_at_ms") or ts,
                    ),
                )
            cur.close()

        with self._write_lock:
            self._run_with_retry(_exec)
        return len(rows)

    def list_official_daily_stats(
        self,
        vin: str,
        start_day: Optional[str] = None,
        end_day: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return []
        clauses = ["vin = %s"]
        params: List[Any] = [clean_vin]
        if start_day:
            clauses.append("day_key >= %s")
            params.append(str(start_day)[:10])
        if end_day:
            clauses.append("day_key <= %s")
            params.append(str(end_day)[:10])
        where = " AND ".join(clauses)

        def _exec(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    f"SELECT * FROM official_daily_stats WHERE {where} ORDER BY day_key ASC"
                ),
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]
            cur.close()
            return rows

        return self._run_with_retry(_exec)

    def earliest_official_daily_day(self, vin: str) -> Optional[str]:
        """返回该 VIN 已入库的最早官方完整日，用于跨重启判断 100 天首采是否已完成。"""
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return None

        def _exec(conn: Any) -> Optional[str]:
            cur = conn.cursor()
            cur.execute(
                self._sql("SELECT MIN(day_key) AS earliest FROM official_daily_stats WHERE vin = %s"),
                (clean_vin,),
            )
            row = cur.fetchone()
            cur.close()
            if not row:
                return None
            val = dict(row).get("earliest")
            return str(val)[:10] if val else None

        return self._run_with_retry(_exec)

    def upsert_official_charges(self, vin: str, rows: List[Dict[str, Any]]) -> int:
        clean_vin = (vin or "").strip()
        if not clean_vin or not rows:
            return 0
        ts = now_ms()

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            for r in rows:
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO official_charges (
                            vin, charge_id, start_time_ms, end_time_ms, charge_type, energy_kwh,
                            matched_ledger_energy_kwh, delta_kwh, matched, soc_start, soc_end,
                            raw_keys_json, updated_at_ms
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (vin, charge_id) DO UPDATE SET
                            start_time_ms = EXCLUDED.start_time_ms,
                            end_time_ms = EXCLUDED.end_time_ms,
                            charge_type = EXCLUDED.charge_type,
                            energy_kwh = EXCLUDED.energy_kwh,
                            matched_ledger_energy_kwh = EXCLUDED.matched_ledger_energy_kwh,
                            delta_kwh = EXCLUDED.delta_kwh,
                            matched = EXCLUDED.matched,
                            soc_start = EXCLUDED.soc_start,
                            soc_end = EXCLUDED.soc_end,
                            raw_keys_json = EXCLUDED.raw_keys_json,
                            updated_at_ms = EXCLUDED.updated_at_ms
                        """
                    ),
                    (
                        clean_vin,
                        str(r["charge_id"]),
                        int(r["start_time_ms"]),
                        int(r["end_time_ms"]),
                        r.get("charge_type"),
                        r.get("energy_kwh"),
                        r.get("matched_ledger_energy_kwh"),
                        r.get("delta_kwh"),
                        int(r.get("matched") or 0),
                        r.get("soc_start"),
                        r.get("soc_end"),
                        json.dumps(r.get("raw_keys_json"), ensure_ascii=False)
                        if isinstance(r.get("raw_keys_json"), (list, dict))
                        else r.get("raw_keys_json"),
                        r.get("updated_at_ms") or ts,
                    ),
                )
            cur.close()

        with self._write_lock:
            self._run_with_retry(_exec)
        return len(rows)

    def list_official_charges(
        self,
        vin: str,
        start_ms: Optional[int] = None,
        end_ms: Optional[int] = None,
        limit: int = 200,
    ) -> List[Dict[str, Any]]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return []
        clauses = ["vin = %s"]
        params: List[Any] = [clean_vin]
        if start_ms:
            clauses.append("end_time_ms >= %s")
            params.append(int(start_ms))
        if end_ms:
            clauses.append("start_time_ms <= %s")
            params.append(int(end_ms))
        where = " AND ".join(clauses)

        def _exec(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    f"SELECT * FROM official_charges WHERE {where} ORDER BY start_time_ms DESC LIMIT %s"
                ),
                tuple(params) + (max(1, min(int(limit), 500)),),
            )
            rows = [dict(r) for r in cur.fetchall()]
            cur.close()
            return rows

        return self._run_with_retry(_exec)

    def upsert_official_period_stats(self, vin: str, rows: List[Dict[str, Any]]) -> int:
        clean_vin = (vin or "").strip()
        if not clean_vin or not rows:
            return 0
        ts = now_ms()

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            for r in rows:
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO official_period_stats (
                            vin, period_type, period_key, start_day, end_day, mileage_km, energy_kwh,
                            drive_ec, ac_ec, other_ec, avg_kwh_per_100km, days_count, updated_at_ms
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (vin, period_type, period_key) DO UPDATE SET
                            start_day = EXCLUDED.start_day,
                            end_day = EXCLUDED.end_day,
                            mileage_km = EXCLUDED.mileage_km,
                            energy_kwh = EXCLUDED.energy_kwh,
                            drive_ec = EXCLUDED.drive_ec,
                            ac_ec = EXCLUDED.ac_ec,
                            other_ec = EXCLUDED.other_ec,
                            avg_kwh_per_100km = EXCLUDED.avg_kwh_per_100km,
                            days_count = EXCLUDED.days_count,
                            updated_at_ms = EXCLUDED.updated_at_ms
                        """
                    ),
                    (
                        clean_vin,
                        str(r["period_type"]),
                        str(r["period_key"]),
                        str(r["start_day"])[:10],
                        str(r["end_day"])[:10],
                        r.get("mileage_km"),
                        r.get("energy_kwh"),
                        r.get("drive_ec"),
                        r.get("ac_ec"),
                        r.get("other_ec"),
                        r.get("avg_kwh_per_100km"),
                        int(r.get("days_count") or 0),
                        r.get("updated_at_ms") or ts,
                    ),
                )
            cur.close()

        with self._write_lock:
            self._run_with_retry(_exec)
        return len(rows)

    def list_official_period_stats(
        self, vin: str, period_type: Optional[str] = None, limit: int = 60
    ) -> List[Dict[str, Any]]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return []
        clauses = ["vin = %s"]
        params: List[Any] = [clean_vin]
        if period_type:
            clauses.append("period_type = %s")
            params.append(str(period_type))
        where = " AND ".join(clauses)

        def _exec(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    f"SELECT * FROM official_period_stats WHERE {where} ORDER BY period_key DESC LIMIT %s"
                ),
                tuple(params) + (max(1, min(int(limit), 200)),),
            )
            rows = [dict(r) for r in cur.fetchall()]
            cur.close()
            return rows

        return self._run_with_retry(_exec)

    def add_official_sync_log(
        self,
        vin: str,
        status: str,
        started_at_ms: int,
        days_synced: int = 0,
        charges_synced: int = 0,
        error: Optional[str] = None,
        finished_at_ms: Optional[int] = None,
    ) -> int:
        ts = now_ms()

        def _exec(conn: Any) -> Any:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    INSERT INTO official_sync_log (
                        vin, started_at_ms, finished_at_ms, status, days_synced, charges_synced, error, created_at_ms
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    """
                ),
                (
                    (vin or "").strip(),
                    int(started_at_ms or ts),
                    int(finished_at_ms or ts),
                    str(status or "ok")[:32],
                    int(days_synced or 0),
                    int(charges_synced or 0),
                    (str(error) if error else "")[:500],
                    ts,
                ),
            )
            try:
                cur.execute("SELECT LASTVAL()" if not self.is_sqlite else "SELECT LAST_INSERT_ROWID()")
                row = cur.fetchone()
                new_id = int(row[0]) if row else 0
            except Exception:
                new_id = 0
            cur.close()
            return new_id

        with self._write_lock:
            return int(self._run_with_retry(_exec) or 0)

    def list_official_sync_logs(self, vin: str, limit: int = 10) -> List[Dict[str, Any]]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return []

        def _exec(conn: Any) -> List[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    SELECT * FROM official_sync_log
                    WHERE vin = %s
                    ORDER BY id DESC
                    LIMIT %s
                    """
                ),
                (clean_vin, max(1, min(int(limit), 50))),
            )
            rows = [dict(r) for r in cur.fetchall()]
            cur.close()
            return rows

        return self._run_with_retry(_exec)

    # ---------- 官方累计快照（总里程/总能耗/交付天数/能耗排名/增程油耗） ----------

    def upsert_official_lifetime_stats(self, vin: str, rows: List[Dict[str, Any]]) -> int:
        clean_vin = (vin or "").strip()
        if not clean_vin or not rows:
            return 0
        ts = now_ms()

        def _exec(conn: Any) -> None:
            cur = conn.cursor()
            for r in rows:
                cur.execute(
                    self._sql(
                        """
                        INSERT INTO official_lifetime_stats (
                            vin, day_key, total_km, total_kwh, delivery_days,
                            rank_percentile, rank_efficiency, fuel_average, sources_json, updated_at_ms
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (vin, day_key) DO UPDATE SET
                            total_km = EXCLUDED.total_km,
                            total_kwh = EXCLUDED.total_kwh,
                            delivery_days = EXCLUDED.delivery_days,
                            rank_percentile = EXCLUDED.rank_percentile,
                            rank_efficiency = EXCLUDED.rank_efficiency,
                            fuel_average = EXCLUDED.fuel_average,
                            sources_json = EXCLUDED.sources_json,
                            updated_at_ms = EXCLUDED.updated_at_ms
                        """
                    ),
                    (
                        clean_vin,
                        str(r["day_key"])[:10],
                        r.get("total_km"),
                        r.get("total_kwh"),
                        r.get("delivery_days"),
                        r.get("rank_percentile"),
                        r.get("rank_efficiency"),
                        r.get("fuel_average"),
                        r.get("sources_json") or "{}",
                        r.get("updated_at_ms") or ts,
                    ),
                )
            cur.close()

        with self._write_lock:
            self._run_with_retry(_exec)
        return len(rows)

    def get_latest_official_lifetime_stats(self, vin: str) -> Optional[Dict[str, Any]]:
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return None

        def _exec(conn: Any) -> Optional[Dict[str, Any]]:
            cur = conn.cursor()
            cur.execute(
                self._sql(
                    """
                    SELECT * FROM official_lifetime_stats
                    WHERE vin = %s
                    ORDER BY day_key DESC
                    LIMIT 1
                    """
                ),
                (clean_vin,),
            )
            row = cur.fetchone()
            cur.close()
            return dict(row) if row else None

        return self._run_with_retry(_exec)
