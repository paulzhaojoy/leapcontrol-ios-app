"""智能变速行车轨迹采集器与行程切分状态机。

采集策略：
1. 行车态（挂 D/R 档或车速 > 0 或里程推进）：每 POLL_DRIVING_SEC（默认 15s）采样一次；
2. 上电待命、停车结单缓冲期、或 App 打开/解锁联动预备（5 分钟）：每 POLL_STANDBY_SEC（默认 30s）采样一次；
3. 白天停车休眠态（07:00~23:30 北京时间）：每 POLL_PARKED_SEC（默认 90s）并叠加 ±15% 随机抖动（约 76~104s），既可捕捉前 1 公里内起步又打破固定秒表特征；
4. 深夜静默休眠态（23:30~07:00 北京时间）：自动降频至 POLL_NIGHT_PARKED_SEC（默认 600s / 10 分钟）叠加随机抖动，大幅压低全天请求量；
5. 过滤 GPS 异常跳变与原地重复噪点；回 P 档静止满 PARK_FINISH_SEC（默认 120s）自动结单。
"""

from __future__ import annotations

import json
import math
import os
import random
import threading
import traceback
import time
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

import requests

from db import TrackerDatabase
from leap_client import (
    ACCESS_REFRESH_LEEWAY_MS,
    BACKUP_TOKEN_REFRESH_SEC,
    DRIVING_GEARS,
    LeapApiError,
    LeapClient,
    LeapSession,
    TelemetrySample,
    estimate_battery_capacity_kwh,
    haversine_km,
    now_ms,
)

SHANGHAI_TZ = timezone(timedelta(hours=8))
CHARGE_SLICE_BUCKET_MS = 5 * 60_000  # 5 分钟对齐时间轴切片（兼容所有 15/30/60 分钟分时电价节点）
MAX_CHARGE_STEP_INTEGRATION_MS = 30 * 60_000
MIN_ACTIVE_CHARGING_POWER_KW = 0.30


def distribute_energy_into_5m_buckets(
    buckets: Dict[int, List[float]],
    start_ms: int,
    end_ms: int,
    delta_kwh: float,
) -> None:
    """将时间区间 [start_ms, end_ms] 内充入的电量按重叠毫秒比例切入 5 分钟分桶，并保留桶内真实有效起止边界。"""
    if delta_kwh <= 0.0 or end_ms <= start_ms or start_ms <= 0:
        return
    total_ms = end_ms - start_ms
    cursor = start_ms
    while cursor < end_ms:
        b_start = (cursor // CHARGE_SLICE_BUCKET_MS) * CHARGE_SLICE_BUCKET_MS
        b_end = min(end_ms, b_start + CHARGE_SLICE_BUCKET_MS)
        step = max(1, b_end - cursor)
        part_kwh = delta_kwh * (float(step) / float(total_ms))
        existing = buckets.get(b_start)
        if existing is None:
            buckets[b_start] = [float(cursor), float(b_end), part_kwh]
        else:
            existing[0] = min(existing[0], float(cursor))
            existing[1] = max(existing[1], float(b_end))
            existing[2] = existing[2] + part_kwh
        cursor = b_end


def export_energy_slices(buckets: Dict[int, List[float]], max_buckets: int = 288) -> List[Dict[str, Any]]:
    """导出按时间升序排列的紧凑 5 分钟电量切片数组（首尾半桶保留精确有效起止毫秒，避免窗口二次裁剪打折）。"""
    if not buckets:
        return []
    out: List[Dict[str, Any]] = []
    for b_start in sorted(buckets.keys()):
        entry = buckets[b_start]
        s_ms = int(entry[0])
        e_ms = max(s_ms + 1_000, int(entry[1]))
        val = round(float(entry[2]), 4)
        if val >= 0.0005:
            out.append({"s": s_ms, "e": e_ms, "kwh": val})
    if len(out) > max_buckets:
        out = out[-max_buckets:]
    return out


def _append_curve_point(
    arr: List[Dict[str, Any]], t_ms: int, val: Optional[float], max_points: int = 2000
) -> None:
    """追加 {t, v} 曲线采样点：同时间戳覆盖、保持时间升序、限长。"""
    if val is None:
        return
    try:
        v = float(val)
    except (TypeError, ValueError):
        return
    if not math.isfinite(v):
        return
    pt = {"t": int(t_ms), "v": round(v, 2)}
    if arr and int(arr[-1]["t"]) == pt["t"]:
        arr[-1] = pt
        return
    if not arr or pt["t"] > int(arr[-1]["t"]):
        arr.append(pt)
    else:
        for i, old in enumerate(arr):
            if int(old["t"]) >= pt["t"]:
                arr[i] = pt
                break
        else:
            arr.append(pt)
    if len(arr) > max_points:
        del arr[:-max_points]


def _charge_cycle_ext(watch: Dict[str, Any], end_ts_ms: int) -> Dict[str, Any]:
    """从充电监控构造逐点曲线与里程/地点扩展字段，交由 db.derive_charge_cycle_fields 统一计算派生指标。"""
    ext: Dict[str, Any] = {}
    t_samples = watch.get("temp_samples") or []
    c_samples = watch.get("range_samples") or watch.get("cltc_samples") or []
    if t_samples:
        ext["temp_samples"] = t_samples
    if c_samples:
        ext["range_samples"] = c_samples
    cltc_start = watch.get("cltc_start_km")
    cltc_end = watch.get("cltc_end_km")
    if cltc_start is not None:
        ext["cltc_start_km"] = round(float(cltc_start), 1)
    if cltc_end is not None:
        ext["cltc_end_km"] = round(float(cltc_end), 1)
    start_odo = watch.get("start_mileage_km")
    if start_odo is not None:
        ext["start_mileage_km"] = round(float(start_odo), 1)
    end_odo = watch.get("end_mileage_km") or watch.get("anchor_mileage_km")
    if end_odo is not None:
        ext["end_mileage_km"] = round(float(end_odo), 1)
    start_ts = int(watch.get("start_ts_ms") or 0)
    if end_ts_ms > start_ts:
        ext["duration_min"] = round((end_ts_ms - start_ts) / 60000.0, 1)
    sample_count = int(watch.get("sample_count") or 0)
    if sample_count > 0:
        ext["sample_count"] = sample_count
    lat = watch.get("start_lat")
    lon = watch.get("start_lon")
    if lat is not None and lon is not None:
        ext["start_lat"] = round(float(lat), 5)
        ext["start_lon"] = round(float(lon), 5)
    loc = watch.get("location_text")
    if loc:
        ext["location_text"] = loc
    elif lat is not None and lon is not None:
        # 未配置 AMAP_WEB_KEY 时不请求外网：透传高德格式「经度,纬度」，由手机端用本机高德 Key 反查地址
        ext["location_text"] = f"{float(lon):.5f},{float(lat):.5f}"
    return ext


@dataclass
class PollerConfig:
    driving_interval_sec: int = 15
    standby_interval_sec: int = 30
    charging_interval_sec: int = 90
    parked_interval_sec: int = 90
    night_parked_interval_sec: int = 600
    night_start_minute: int = 23 * 60 + 30  # 23:30 Asia/Shanghai
    night_end_minute: int = 7 * 60  # 07:00 Asia/Shanghai
    parked_jitter_ratio: float = 0.15
    boost_duration_sec: int = 300
    park_finish_sec: int = 120
    min_move_meters: float = 5.0
    stationary_heartbeat_ms: int = 60_000
    max_jump_km: float = 500.0
    max_jump_window_ms: int = 5 * 60 * 1000
    max_plausible_speed_kmh: float = 320.0
    start_point_max_age_ms: int = 15 * 60 * 1000
    start_ts_max_gap_ms: int = 3 * 60 * 1000

    @classmethod
    def from_env(cls) -> "PollerConfig":
        def _env_int(name: str, default: int, low: int, high: int) -> int:
            raw = os.getenv(name, "").strip()
            try:
                val = int(raw) if raw else default
            except ValueError:
                val = default
            return max(low, min(high, val))

        def _env_float(name: str, default: float, low: float, high: float) -> float:
            raw = os.getenv(name, "").strip()
            try:
                val = float(raw) if raw else default
            except ValueError:
                val = default
            return max(low, min(high, val))

        return cls(
            driving_interval_sec=_env_int("POLL_DRIVING_SEC", 15, 5, 120),
            standby_interval_sec=_env_int("POLL_STANDBY_SEC", 30, 10, 300),
            charging_interval_sec=_env_int("POLL_CHARGING_SEC", 90, 30, 600),
            parked_interval_sec=_env_int("POLL_PARKED_SEC", 90, 30, 1800),
            night_parked_interval_sec=_env_int("POLL_NIGHT_PARKED_SEC", 600, 60, 3600),
            parked_jitter_ratio=_env_float("POLL_JITTER_RATIO", 0.15, 0.0, 0.40),
            boost_duration_sec=_env_int("POLL_BOOST_DURATION_SEC", 300, 60, 600),
            park_finish_sec=_env_int("PARK_FINISH_SEC", 120, 30, 900),
        )


def is_night_quiet_window(ts_ms: int, config: PollerConfig) -> bool:
    """判断给定时间戳（按北京时间 UTC+8）是否处于深夜低频巡检窗口。"""
    start = config.night_start_minute
    end = config.night_end_minute
    if start == end or config.night_parked_interval_sec <= 0:
        return False
    dt = datetime.fromtimestamp(ts_ms / 1000.0, tz=SHANGHAI_TZ)
    minute_of_day = dt.hour * 60 + dt.minute
    if start > end:
        return minute_of_day >= start or minute_of_day < end
    return start <= minute_of_day < end


def resolve_parked_interval_sec(ts_ms: int, config: PollerConfig) -> int:
    """根据北京时间昼夜时段返回停车休眠巡检基准间隔（秒）。"""
    if is_night_quiet_window(ts_ms, config):
        return config.night_parked_interval_sec
    return config.parked_interval_sec


def apply_poll_jitter(
    base_sec: int,
    jitter_ratio: float,
    rand_fn: Optional[Callable[[], float]] = None,
) -> int:
    """为停车巡检间隔注入对称随机抖动，打破固定等间隔机械特征。"""
    if base_sec <= 0 or jitter_ratio <= 0.0:
        return base_sec
    r = rand_fn() if rand_fn is not None else random.random()
    r = max(0.0, min(1.0, float(r)))
    factor = 1.0 + (r * 2.0 - 1.0) * jitter_ratio
    return max(10, int(round(base_sec * factor)))


def is_location_jump(
    prev_lat: float,
    prev_lon: float,
    prev_ts_ms: int,
    lat: float,
    lon: float,
    ts_ms: int,
    config: PollerConfig,
) -> bool:
    dist_km = haversine_km(prev_lat, prev_lon, lat, lon)
    elapsed_ms = ts_ms - prev_ts_ms
    if 0 <= elapsed_ms <= config.max_jump_window_ms and dist_km > config.max_jump_km:
        return True
    if elapsed_ms >= 1000:
        implied_speed = dist_km / (elapsed_ms / 3_600_000.0)
        if implied_speed > config.max_plausible_speed_kmh and dist_km > 0.3:
            return True
    return False


class TripSegmentProcessor:
    """无网络依赖的纯轨迹切分与写库处理器（便于独立单元测试）。"""

    def __init__(self, db: TrackerDatabase, config: Optional[PollerConfig] = None):
        self.db = db
        self.config = config or PollerConfig()
        self._last_sample_by_vin: Dict[str, TelemetrySample] = {}
        self._parked_since_by_vin: Dict[str, int] = {}
        self._parked_end_ts_by_vin: Dict[str, int] = {}
        self._gps_dist_by_trip_id: Dict[int, float] = {}
        self._charge_watch_by_vin: Dict[str, Dict[str, Any]] = {}
        self._parked_watch_by_vin: Dict[str, Dict[str, Any]] = {}
        self._last_health_snap_by_vin: Dict[str, Tuple[str, bool, Optional[float]]] = {}
        self._resumed_vins: set[str] = set()
        self._boost_until_ms: int = 0
        # 手动结束行程后的「旧数据冻结」保护：地库无信号时车机上报的 sts/速度是冻结值，
        # 若不拦截会立刻按旧行驶态重新开单。随 DB meta 持久化，服务重启也生效。
        self._manual_stop_by_vin: Dict[str, Dict[str, Any]] = {}
        # 充电地点解析回调（由 BackgroundTrackPoller 注入，保持本处理器无网络依赖）
        self.poi_resolver: Optional[Callable[[float, float], Optional[str]]] = None

    def latest_sample(self, vin: Optional[str] = None) -> Optional[TelemetrySample]:
        clean = (vin or "").strip()
        if clean:
            return self._last_sample_by_vin.get(clean)
        if len(self._last_sample_by_vin) == 1:
            return next(iter(self._last_sample_by_vin.values()))
        if self._last_sample_by_vin:
            return max(self._last_sample_by_vin.values(), key=lambda s: s.received_at_ms or s.ts_ms)
        return None

    def clear_samples(self) -> None:
        self._last_sample_by_vin.clear()

    def register_manual_stop(
        self,
        vin: str,
        trip_id: Optional[int] = None,
        freeze_ts_ms: int = 0,
        freeze_mileage_km: Optional[float] = None,
        freeze_gear: str = "",
    ) -> None:
        """手动结束行程后登记冻结基线：只有出现真实位移/里程增加/挡位切换才允许下一段行程开单。"""
        clean = (vin or "").strip()
        if not clean:
            return
        guard: Dict[str, Any] = {
            "freeze_ts_ms": int(freeze_ts_ms or 0),
            "freeze_mileage_km": float(freeze_mileage_km) if freeze_mileage_km is not None else None,
            "freeze_gear": str(freeze_gear or "").strip().upper(),
            "created_at_ms": now_ms(),
            "trip_id": int(trip_id or 0),
        }
        self._manual_stop_by_vin[clean] = guard
        try:
            self.db.set_meta(f"manual_stop_guard_{clean}", json.dumps(guard, ensure_ascii=False))
        except Exception:
            pass
        self._parked_since_by_vin.pop(clean, None)
        self._parked_end_ts_by_vin.pop(clean, None)
        if trip_id is not None:
            self._gps_dist_by_trip_id.pop(int(trip_id), None)

    def clear_manual_stops(self) -> None:
        """清空手动结束保护（换绑车辆/凭据时调用）。"""
        for vin in list(self._manual_stop_by_vin):
            try:
                self.db.set_meta(f"manual_stop_guard_{vin}", "")
            except Exception:
                pass
        self._manual_stop_by_vin.clear()

    def _manual_stop_guard(self, vin: str, sample: TelemetrySample) -> Optional[Dict[str, Any]]:
        """读取并按需清除手动结束保护；返回非 None 表示当前样本仍是车机冻结旧值。"""
        guard = self._manual_stop_by_vin.get(vin)
        if guard is None:
            try:
                raw = self.db.get_meta(f"manual_stop_guard_{vin}", "")
                if raw:
                    loaded = json.loads(raw)
                    if isinstance(loaded, dict):
                        guard = loaded
                        self._manual_stop_by_vin[vin] = guard
            except Exception:
                guard = None
        if guard is None:
            return None

        freeze_ts = int(guard.get("freeze_ts_ms") or 0)
        freeze_odo = guard.get("freeze_mileage_km")
        freeze_gear = str(guard.get("freeze_gear") or "").strip().upper()
        created = int(guard.get("created_at_ms") or 0)
        fresh_ts = freeze_ts > 0 and sample.ts_ms > freeze_ts
        fresh_odo = (
            freeze_odo is not None
            and sample.mileage_km is not None
            and (sample.mileage_km - float(freeze_odo)) >= 0.1
        )
        # 时间戳推进本身不能证明车真的动了（网关可能把冻结状态换个时间戳上报）：
        # 必须同时出现里程增加、GPS 位移，或从驻车挡切到行驶挡，才判定下一段行程真正开始。
        gps_moved = False
        if fresh_ts and sample.lat is not None and sample.lon is not None:
            try:
                base = self.db.get_last_point(int(guard.get("trip_id") or 0))
                if base and base.get("lat") is not None and base.get("lon") is not None:
                    gps_moved = haversine_km(
                        float(base["lat"]), float(base["lon"]), sample.lat, sample.lon
                    ) * 1000.0 >= self.config.min_move_meters
            except Exception:
                gps_moved = False
        gear_engaged = (
            fresh_ts
            and sample.is_driving
            and freeze_gear not in DRIVING_GEARS
            and str(sample.gear or "").strip().upper() in DRIVING_GEARS
        )
        # 保护最长 7 天；之后车机若仍无信号，按正常状态机处理，避免永久压制采集。
        expired = created > 0 and (now_ms() - created) > 7 * 24 * 3_600_000
        if fresh_odo or gps_moved or gear_engaged or expired:
            self._manual_stop_by_vin.pop(vin, None)
            try:
                self.db.set_meta(f"manual_stop_guard_{vin}", "")
            except Exception:
                pass
            return None
        return guard

    def _ensure_runtime_watches_resumed(
        self,
        vin: str,
        event_ts: int,
        cur_mileage: Optional[float],
        cur_charge_state: Optional[int],
    ) -> None:
        """进程冷启动/重部署后首次收到该 VIN 采样时，一次性恢复停机前暂存或未完结的充电切片与驻车掉电监控（日常轮询 0 额外查库）。"""
        if not vin or vin in self._resumed_vins:
            return
        db_access_ok = True

        # 1. 恢复活跃充电监控（优先从优雅停机快照恢复，硬崩溃时兜底从库内 is_in_progress 充电周期恢复）
        if vin not in self._charge_watch_by_vin:
            restored_cw: Optional[Dict[str, Any]] = None
            raw_cw = ""
            try:
                raw_cw = self.db.get_meta(f"runtime_charge_watch_{vin}", "")
                if raw_cw:
                    self.db.set_meta(f"runtime_charge_watch_{vin}", "")
            except Exception:
                db_access_ok = False
                raw_cw = ""

            if raw_cw:
                try:
                    cw = json.loads(raw_cw)
                    last_ts = int(cw.get("last_sample_ts_ms") or 0)
                    odo = float(cw.get("anchor_mileage_km") or 0.0)
                    if (
                        odo > 0.0
                        and 0 <= (event_ts - last_ts) <= 24 * 3_600_000
                        and (cur_mileage is None or cur_mileage <= 0.0 or abs(cur_mileage - odo) <= 0.8)
                    ):
                        raw_b = cw.get("slice_buckets") or {}
                        buckets: Dict[int, List[float]] = {}
                        for k_str, v_arr in raw_b.items():
                            if isinstance(v_arr, list) and len(v_arr) == 3:
                                buckets[int(k_str)] = [float(v_arr[0]), float(v_arr[1]), float(v_arr[2])]
                        cw["slice_buckets"] = buckets
                        restored_cw = cw
                except Exception:
                    restored_cw = None

            if restored_cw is None:
                try:
                    ledger = self.db.get_charge_ledger(vin, max_cycles=1)
                    anchor = ledger.get("anchor")
                    cycles = ledger.get("cycles") or []
                    top_c = cycles[0] if cycles else None
                    if top_c and (top_c.get("is_in_progress") or (anchor and anchor.get("is_in_progress"))):
                        c_end = int(top_c.get("end_time_ms") or 0)
                        odo_val = top_c.get("anchor_odometer_km") or (anchor.get("anchor_mileage_km") if anchor else None)
                        if (
                            odo_val is not None
                            and float(odo_val) > 0.0
                            and 0 <= (event_ts - c_end) <= 18 * 3_600_000
                            and (cur_mileage is None or cur_mileage <= 0.0 or abs(cur_mileage - float(odo_val)) <= 0.8)
                        ):
                            buckets = {}
                            for sl in top_c.get("energy_slices") or []:
                                s_ms, e_ms, kwh = int(sl["s"]), int(sl["e"]), float(sl["kwh"])
                                b_key = (s_ms // CHARGE_SLICE_BUCKET_MS) * CHARGE_SLICE_BUCKET_MS
                                prev_b = buckets.get(b_key)
                                if prev_b is None:
                                    buckets[b_key] = [float(s_ms), float(e_ms), kwh]
                                else:
                                    prev_b[0] = min(prev_b[0], float(s_ms))
                                    prev_b[1] = max(prev_b[1], float(e_ms))
                                    prev_b[2] += kwh
                            s_soc = float(top_c["start_soc"]) if top_c.get("start_soc") is not None else float(top_c.get("end_soc") or 0.0)
                            e_soc = float(top_c["end_soc"]) if top_c.get("end_soc") is not None else s_soc
                            top_ext = top_c.get("ext") or {}
                            restored_cw = {
                                "temp_samples": top_ext.get("temp_samples") or [],
                                "range_samples": top_ext.get("range_samples") or top_ext.get("cltc_samples") or [],
                                "cltc_start_km": top_ext.get("cltc_start_km"),
                                "cltc_end_km": top_ext.get("cltc_end_km"),
                                "start_mileage_km": top_ext.get("start_mileage_km"),
                                "end_mileage_km": top_ext.get("end_mileage_km"),
                                "location_text": top_ext.get("location_text"),
                                "start_lat": top_ext.get("start_lat"),
                                "start_lon": top_ext.get("start_lon"),
                                "anchor_mileage_km": float(odo_val),
                                "start_ts_ms": int(top_c["start_time_ms"]),
                                "last_end_ts_ms": c_end,
                                "start_soc": s_soc,
                                "max_soc": e_soc,
                                "is_fast_charge": bool(top_c.get("is_fast_charge")),
                                "in_progress": True,
                                "last_persisted_soc": e_soc,
                                "last_persisted_state": 1,
                                "last_sample_ts_ms": c_end,
                                "last_sample_state": 1,
                                "last_sample_power_kw": None,
                                "last_sample_soc": e_soc,
                                "slice_buckets": buckets,
                            }
                except Exception:
                    db_access_ok = False
                    restored_cw = None

            if restored_cw is not None:
                self._charge_watch_by_vin[vin] = restored_cw

        # 2. 恢复长时锁车驻车掉电与哨兵监控快照
        if vin not in self._parked_watch_by_vin:
            raw_pw = ""
            try:
                raw_pw = self.db.get_meta(f"runtime_parked_watch_{vin}", "")
                if raw_pw:
                    self.db.set_meta(f"runtime_parked_watch_{vin}", "")
            except Exception:
                db_access_ok = False
                raw_pw = ""

            if raw_pw:
                try:
                    pw = json.loads(raw_pw)
                    last_ts = int(pw.get("last_ts_ms") or 0)
                    odo_prev = pw.get("odometer_km")
                    if (
                        last_ts > 0
                        and 0 <= (event_ts - last_ts) <= 72 * 3_600_000
                        and (
                            odo_prev is None
                            or cur_mileage is None
                            or cur_mileage <= 0.0
                            or abs(cur_mileage - float(odo_prev)) <= 0.8
                        )
                    ):
                        self._parked_watch_by_vin[vin] = pw
                except Exception:
                    pass
            elif cur_charge_state not in (1, 6):
                # 蓝绿热部署或硬崩溃重启兜底：旧容器尚未停机刷盘时，自动从上一趟已完结行程终点（或最近停充终点）无缝恢复驻车起点
                try:
                    fallback_pw = self.db.get_latest_parked_baseline_from_trips(
                        vin=vin,
                        event_ts_ms=event_ts,
                        cur_mileage=cur_mileage,
                    )
                    if fallback_pw is not None:
                        self._parked_watch_by_vin[vin] = fallback_pw
                except Exception:
                    db_access_ok = False

        if db_access_ok:
            self._resumed_vins.add(vin)

    def flush_runtime_watches(self) -> None:
        """收到 SIGTERM / 停机重启前，将内存中尚未刷盘的充电切片与驻车掉电状态无损持久化，防止容器重部署丢失半途数据。"""
        for vin, watch in list(self._charge_watch_by_vin.items()):
            try:
                serializable = dict(watch)
                raw_b = watch.get("slice_buckets") or {}
                serializable["slice_buckets"] = {str(k): list(v) for k, v in raw_b.items()}
                self.db.set_meta(f"runtime_charge_watch_{vin}", json.dumps(serializable, separators=(",", ":")))

                slices_out = export_energy_slices(raw_b)
                measured_sum = round(sum(float(x["kwh"]) for x in slices_out), 2)
                soc_gain = max(0.0, float(watch.get("max_soc") or 0.0) - float(watch.get("start_soc") or 0.0))
                prev_s = self._last_sample_by_vin.get(vin)
                custom_cap = self.db.get_cached_battery_capacity_kwh(vin)
                cap = (
                    custom_cap
                    if (custom_cap is not None and 10.0 <= custom_cap <= 200.0)
                    else estimate_battery_capacity_kwh(
                        prev_s.car_type if prev_s else "",
                        has_fuel=(prev_s.fuel_soc is not None if prev_s else False),
                    )
                )
                eff = 0.94 if bool(watch.get("is_fast_charge")) else 0.92
                est_kwh = round(((soc_gain / 100.0) * cap) / eff, 2) if soc_gain > 0.0 else 0.0
                if est_kwh <= 0.0 and measured_sum >= 0.5:
                    est_kwh = measured_sum
                already_persisted = float(watch.get("last_persisted_soc") or -1.0) >= 0.0
                if already_persisted or est_kwh >= 1.5:
                    in_prog = bool(watch.get("in_progress"))
                    s_soc = float(watch["start_soc"]) if soc_gain >= 0.5 else None
                    e_soc = float(watch["max_soc"])
                    anchor_payload = {
                        "anchor_mileage_km": float(watch["anchor_mileage_km"]),
                        "charge_start_ms": int(watch["start_ts_ms"]),
                        "charge_end_ms": int(watch["last_end_ts_ms"]),
                        "start_soc": s_soc,
                        "charged_to_soc": e_soc,
                        "charged_energy_kwh": max(est_kwh, measured_sum) if max(est_kwh, measured_sum) >= 1.5 else None,
                        "is_approximate": False,
                        "is_in_progress": in_prog,
                    }
                    cycle_item: Dict[str, Any] = {
                        "start_time_ms": int(watch["start_ts_ms"]),
                        "end_time_ms": int(watch["last_end_ts_ms"]),
                        "is_fast_charge": bool(watch["is_fast_charge"]),
                        "energy_kwh": max(est_kwh, measured_sum, 0.1),
                        "energy_estimated": True,
                        "start_soc": s_soc,
                        "end_soc": e_soc,
                        "soc_estimated": in_prog,
                        "anchor_odometer_km": float(watch["anchor_mileage_km"]),
                        "is_in_progress": in_prog,
                    }
                    if slices_out:
                        cycle_item["energy_slices"] = slices_out
                    cycle_item["ext"] = _charge_cycle_ext(watch, int(watch["last_end_ts_ms"]))
                    self.db.sync_charge_ledger(
                        vin=vin,
                        anchor=anchor_payload,
                        cycles=[cycle_item] if max(est_kwh, measured_sum) >= 1.5 else None,
                    )
            except Exception:
                pass

        for vin, pwatch in list(self._parked_watch_by_vin.items()):
            try:
                self.db.set_meta(f"runtime_parked_watch_{vin}", json.dumps(pwatch, separators=(",", ":")))
            except Exception:
                pass

    def activate_boost(self, duration_sec: Optional[int] = None, now_epoch_ms: Optional[int] = None) -> int:
        dur = self.config.boost_duration_sec if duration_sec is None else max(60, min(600, int(duration_sec)))
        cur_ms = now_ms() if now_epoch_ms is None else int(now_epoch_ms)
        target = cur_ms + dur * 1000
        if target > self._boost_until_ms:
            self._boost_until_ms = target
        return self._boost_until_ms

    def is_boost_active(self, now_epoch_ms: Optional[int] = None) -> bool:
        cur_ms = now_ms() if now_epoch_ms is None else int(now_epoch_ms)
        return self._boost_until_ms > cur_ms

    def boost_remaining_sec(self, now_epoch_ms: Optional[int] = None) -> int:
        cur_ms = now_ms() if now_epoch_ms is None else int(now_epoch_ms)
        remain_ms = self._boost_until_ms - cur_ms
        return max(0, int(round(remain_ms / 1000.0))) if remain_ms > 0 else 0

    def _compute_distance_km(
        self,
        trip: Dict[str, Any],
        last_pt: Optional[Dict[str, Any]],
        sample: TelemetrySample,
        record_gps_step: bool = True,
    ) -> float:
        tid = int(trip.get("id") or 0)
        if tid > 0 and tid not in self._gps_dist_by_trip_id:
            self._gps_dist_by_trip_id[tid] = self.db.compute_gps_track_distance_km(
                tid, max_jump_km=self.config.max_jump_km
            )
        gps_dist = self._gps_dist_by_trip_id.get(tid, float(trip.get("distance_km") or 0.0))
        if record_gps_step and last_pt and sample.lat is not None and sample.lon is not None:
            step = haversine_km(
                float(last_pt["lat"]),
                float(last_pt["lon"]),
                sample.lat,
                sample.lon,
            )
            if 0.0 <= step <= self.config.max_jump_km:
                gps_dist = round(gps_dist + step, 4)
                if tid > 0:
                    self._gps_dist_by_trip_id[tid] = gps_dist

        start_mileage = trip.get("start_mileage")
        if start_mileage is not None and sample.mileage_km is not None:
            delta = sample.mileage_km - float(start_mileage)
            if 0.0 <= delta <= 3000.0:
                # 零跑 1318 总里程表为 1km 整数精度：当未跨过整数进位点（delta == 0）且存在合理 GPS 轨迹位移时，采用 GPS 实测距离防吞单
                if delta < 0.05 and 0.05 <= gps_dist <= 1.35:
                    return round(gps_dist, 3)
                return round(delta, 3)

        return round(gps_dist, 3)

    def _valid_for_trip(
        self,
        last_pt: Optional[Dict[str, Any]],
        sample: TelemetrySample,
    ) -> Tuple[bool, float]:
        """校验新点是否可追加到当前行程，返回 (是否有效, 距上一点位移米)。"""
        if sample.lat is None or sample.lon is None:
            return False, 0.0
        if last_pt is None:
            return True, 0.0
        prev_lat = float(last_pt["lat"])
        prev_lon = float(last_pt["lon"])
        prev_ts = int(last_pt["ts_ms"])
        if sample.ts_ms < prev_ts:
            return False, 0.0
        if is_location_jump(prev_lat, prev_lon, prev_ts, sample.lat, sample.lon, sample.ts_ms, self.config):
            return False, 0.0
        dist_m = haversine_km(prev_lat, prev_lon, sample.lat, sample.lon) * 1000.0
        return True, dist_m

    def process_sample(self, sample: TelemetrySample) -> Dict[str, Any]:
        """处理单次车况样本，返回本次处理结果与建议下次轮询间隔（秒）。"""
        vin = sample.vin
        prev_sample = self._last_sample_by_vin.get(vin)
        active_trip = self.db.get_active_trip(vin)

        mileage_moved = (
            prev_sample is not None
            and prev_sample.mileage_km is not None
            and sample.mileage_km is not None
            and (sample.mileage_km - prev_sample.mileage_km) >= 0.1
        )
        explicitly_parked = (not sample.is_driving) and (sample.gear in {"P", "PARK", "P挡", "0"})
        effective_driving = sample.is_driving or (mileage_moved and not explicitly_parked)
        # 手动结束后车机仍上报冻结的「行驶中」旧值（地库无信号）时，强制按驻车态处理，
        # 防止刚结束的行程被立刻重新开单；车机时间戳推进或里程增加后自动解除保护。
        if self._manual_stop_guard(vin, sample) is not None:
            effective_driving = False

        point_recorded = False
        trip_id: Optional[int] = int(active_trip["id"]) if active_trip else None
        action = "parked_idle"

        if effective_driving:
            self._parked_since_by_vin.pop(vin, None)
            self._parked_end_ts_by_vin.pop(vin, None)
            self._boost_until_ms = 0

            # 地库无信号出发时首帧可能拿不到表显续航：一旦采到第一个有效值即回填为起始表显续航 / CLTC 续航。
            if active_trip is not None and active_trip.get("start_range_km") is None and sample.remaining_range_km is not None:
                self.db.backfill_trip_start_range(int(active_trip["id"]), sample.remaining_range_km, vin=vin)
                active_trip["start_range_km"] = sample.remaining_range_km
            if active_trip is not None and active_trip.get("start_cltc_range_km") is None and sample.cltc_range_km is not None:
                self.db.backfill_trip_start_cltc_range(int(active_trip["id"]), sample.cltc_range_km, vin=vin)
                active_trip["start_cltc_range_km"] = sample.cltc_range_km

            if active_trip is None:
                # 优先借用紧邻的上一驻车有效点作为行程起跑点（保留精准车位坐标、起点里程与电量），
                # 但若车辆此前隔夜/长时休眠导致 prev_sample.ts_ms（车机 sts）远早于本次起步时刻，
                # 则将起跑点时间戳校准至本次起步附近，严禁把昨晚休眠时间当成本趟出发时刻。
                seed_sample: Optional[TelemetrySample] = None
                if (
                    prev_sample is not None
                    and prev_sample.lat is not None
                    and prev_sample.lon is not None
                    and 0 <= sample.received_at_ms - prev_sample.received_at_ms <= self.config.start_point_max_age_ms
                ):
                    if sample.lat is None or sample.lon is None or not is_location_jump(
                        prev_sample.lat,
                        prev_sample.lon,
                        prev_sample.received_at_ms,
                        sample.lat,
                        sample.lon,
                        sample.received_at_ms,
                        self.config,
                    ):
                        ts_gap = sample.ts_ms - prev_sample.ts_ms
                        if 0 <= ts_gap <= self.config.start_ts_max_gap_ms:
                            seed_sample = prev_sample
                        else:
                            poll_gap_ms = max(
                                1_000,
                                min(
                                    sample.received_at_ms - prev_sample.received_at_ms,
                                    self.config.start_ts_max_gap_ms,
                                ),
                            )
                            moved_km = (
                                haversine_km(prev_sample.lat, prev_sample.lon, sample.lat, sample.lon)
                                if (sample.lat is not None and sample.lon is not None)
                                else 0.0
                            )
                            if moved_km > 0.05:
                                est_drive_ms = int((moved_km / 25.0) * 3_600_000)
                                offset_ms = max(5_000, min(est_drive_ms, poll_gap_ms))
                            else:
                                offset_ms = 1_000
                            seed_sample = replace(prev_sample, ts_ms=max(0, sample.ts_ms - offset_ms))

                start_ref = seed_sample or sample
                eff_start_mileage = start_ref.mileage_km
                eff_start_soc = start_ref.soc
                eff_start_fuel_soc = start_ref.fuel_soc
                eff_start_range_km = start_ref.remaining_range_km
                eff_start_cltc_range_km = start_ref.cltc_range_km
                # 地库无 GPS（prev_sample.lat is None）或早晨首次出车距上次夜间巡检略超 15 分钟时，
                # 只要上一驻车样本在 30 分钟内、里程连续且期间未补能，仍继承驻车基线的真实起点里程与起点电量，
                # 避免把驶出地库爬坡后的已掉电读数错当成 start_soc 导致 1km 级短途耗电归零。
                if (
                    seed_sample is None
                    and prev_sample is not None
                    and not prev_sample.is_driving
                    and 0 <= (sample.received_at_ms - prev_sample.received_at_ms) <= 30 * 60 * 1000
                    and prev_sample.mileage_km is not None
                    and (
                        sample.mileage_km is None
                        or 0.0 <= (sample.mileage_km - prev_sample.mileage_km) <= 2.0
                    )
                ):
                    eff_start_mileage = prev_sample.mileage_km
                    if prev_sample.soc is not None and (
                        sample.soc is None or 0.0 <= (prev_sample.soc - sample.soc) <= 3.0
                    ):
                        eff_start_soc = prev_sample.soc
                    if prev_sample.fuel_soc is not None and (
                        sample.fuel_soc is None or 0.0 <= (prev_sample.fuel_soc - sample.fuel_soc) <= 3.0
                    ):
                        eff_start_fuel_soc = prev_sample.fuel_soc
                    # 同理继承上一驻车基线的表显续航 / CLTC 续航，避免无信号出发时起始续航为空。
                    if prev_sample.remaining_range_km is not None and (
                        sample.remaining_range_km is None
                        or 0.0 <= (prev_sample.remaining_range_km - sample.remaining_range_km) <= 30.0
                    ):
                        eff_start_range_km = prev_sample.remaining_range_km
                    if prev_sample.cltc_range_km is not None and (
                        sample.cltc_range_km is None
                        or 0.0 <= (prev_sample.cltc_range_km - sample.cltc_range_km) <= 30.0
                    ):
                        eff_start_cltc_range_km = prev_sample.cltc_range_km

                trip_id = self.db.create_trip(
                    vin=vin,
                    start_time_ms=start_ref.ts_ms,
                    start_lat=start_ref.lat,
                    start_lon=start_ref.lon,
                    start_mileage=eff_start_mileage,
                    start_soc=eff_start_soc,
                    initial_point=start_ref if (start_ref.lat is not None and start_ref.lon is not None) else None,
                    start_fuel_soc=eff_start_fuel_soc,
                    start_range_km=eff_start_range_km,
                    start_cltc_range_km=eff_start_cltc_range_km,
                )
                active_trip = self.db.get_active_trip(vin)
                # 若开单瞬间仍无表显续航，则把采到的第一个有效续航回填为起始表显续航 / CLTC 续航。
                if active_trip is not None and active_trip.get("start_range_km") is None and sample.remaining_range_km is not None:
                    self.db.backfill_trip_start_range(trip_id, sample.remaining_range_km, vin=vin)
                    active_trip["start_range_km"] = sample.remaining_range_km
                if active_trip is not None and active_trip.get("start_cltc_range_km") is None and sample.cltc_range_km is not None:
                    self.db.backfill_trip_start_cltc_range(trip_id, sample.cltc_range_km, vin=vin)
                    active_trip["start_cltc_range_km"] = sample.cltc_range_km
                point_recorded = start_ref.lat is not None and start_ref.lon is not None
                action = "trip_started"

                if seed_sample is None and active_trip is not None:
                    init_dist = self._compute_distance_km(active_trip, None, sample, record_gps_step=False)
                    self.db.update_active_trip_telemetry(
                        trip_id=trip_id,
                        vin=vin,
                        end_mileage=sample.mileage_km,
                        end_soc=sample.soc,
                        distance_km=init_dist if init_dist > 0.0 else None,
                        end_fuel_soc=sample.fuel_soc,
                    )

                # 如果起跑点来自 prev_sample，则继续尝试写入本次 sample
                if seed_sample is not None and active_trip is not None:
                    last_pt = self.db.get_last_point(trip_id)
                    valid, dist_m = self._valid_for_trip(last_pt, sample)
                    if valid and (last_pt is None or dist_m >= self.config.min_move_meters):
                        dist_km = self._compute_distance_km(active_trip, last_pt, sample)
                        self.db.append_point(trip_id, sample, distance_km=dist_km)
                        point_recorded = True

                if point_recorded:
                    try:
                        self.db.auto_inherit_known_trip_locations(vin=vin)
                    except Exception:
                        pass
            else:
                assert trip_id is not None
                last_pt = self.db.get_last_point(trip_id)
                was_first_gps_point = last_pt is None
                valid, dist_m = self._valid_for_trip(last_pt, sample)
                if valid:
                    should_append = False
                    if last_pt is None:
                        should_append = True
                    elif dist_m >= self.config.min_move_meters:
                        should_append = True
                    elif sample.ts_ms - int(last_pt["ts_ms"]) >= self.config.stationary_heartbeat_ms:
                        should_append = True

                    if should_append:
                        dist_km = self._compute_distance_km(active_trip, last_pt, sample)
                        self.db.append_point(trip_id, sample, distance_km=dist_km)
                        point_recorded = True
                        action = "point_recorded"
                        if was_first_gps_point:
                            try:
                                self.db.auto_inherit_known_trip_locations(vin=vin)
                            except Exception:
                                pass
                    else:
                        action = "driving_dedup"
                else:
                    action = "driving_invalid_coord"

            next_interval = self.config.driving_interval_sec
        else:
            # 非行车态
            if active_trip is not None:
                assert trip_id is not None
                last_pt = self.db.get_last_point(trip_id)
                valid, dist_m = self._valid_for_trip(last_pt, sample)
                parked_since = self._parked_since_by_vin.get(vin)
                is_stopped_speed = sample.speed_kmh is None or sample.speed_kmh <= 0.0
                last_activity_ts = (
                    int(last_pt["ts_ms"])
                    if last_pt is not None
                    else int(active_trip.get("start_time_ms") or 0)
                )
                # 服务重启兜底：重启后内存无前序样本（prev_sample is None），若遗留 active 行程已无明显新位移且距离最后轨迹点超时，直接按原最后活动时刻结单
                stale_after_restart = (
                    prev_sample is None
                    and parked_since is None
                    and dist_m < self.config.min_move_meters
                    and last_activity_ts > 0
                    and (sample.received_at_ms - last_activity_ts) >= self.config.park_finish_sec * 1000
                )
                # 首次挂入 P 挡停稳收尾补点：倒车入库最后 1~2 米停稳时位移可能不足 5 米，
                # 只要非重启过期补单、上一已存点仍处于运动态（车速 > 0 或在 D/R 行车挡）且当前已明确挂 P 挡静止，豁免 5 米门槛补写 1 个 0 km/h 终点驻车点；
                # 补写该点后 last_pt 即变为 P 挡 0 km/h，后续冷却期静止轮询自动保持去重不再重复写点。
                last_pt_was_moving = (
                    last_pt is not None
                    and (
                        (last_pt.get("speed_kmh") is not None and float(last_pt["speed_kmh"]) > 0.0)
                        or str(last_pt.get("gear") or "").strip().upper() in DRIVING_GEARS
                    )
                )
                is_final_park_stop_point = (
                    not stale_after_restart
                    and explicitly_parked
                    and is_stopped_speed
                    and last_pt_was_moving
                    and last_pt is not None
                    and sample.ts_ms > int(last_pt["ts_ms"])
                )
                updated_dist: Optional[float] = None
                if valid and (last_pt is None or dist_m >= self.config.min_move_meters or is_final_park_stop_point):
                    updated_dist = self._compute_distance_km(active_trip, last_pt, sample)
                    self.db.append_point(trip_id, sample, distance_km=updated_dist)
                    point_recorded = True

                # 三条件安全锁：挂 P 挡 + 车速为 0 + 整车已下电（1944 == 0）直接判定停稳结单，
                # 避免下车锁车后仍硬等 120s 缓冲期导致 App 长时间误显示「正在行驶中」；
                # 若整车仍通电（1944 == 1，如长红灯/路边临时停靠等人），继续保留 120s 防拆单缓冲期。
                powered_off_parked = (
                    explicitly_parked
                    and is_stopped_speed
                    and sample.vehicle_state == 0
                )
                cooldown_elapsed = (
                    parked_since is not None
                    and (sample.received_at_ms - parked_since) >= self.config.park_finish_sec * 1000
                )
                if powered_off_parked or cooldown_elapsed or stale_after_restart:
                    final_dist = (
                        updated_dist
                        if updated_dist is not None
                        else self._compute_distance_km(active_trip, last_pt, sample, record_gps_step=False)
                    )
                    if point_recorded:
                        parked_end_ts = sample.ts_ms
                    elif self._parked_end_ts_by_vin.get(vin):
                        parked_end_ts = self._parked_end_ts_by_vin[vin]
                    elif stale_after_restart and last_activity_ts > 0:
                        parked_end_ts = last_activity_ts
                    else:
                        parked_end_ts = sample.ts_ms
                    est_trip_kwh: Optional[float] = None
                    start_soc_ref = active_trip.get("start_soc") if active_trip else None
                    if start_soc_ref is not None and sample.soc is not None:
                        soc_drop = float(start_soc_ref) - float(sample.soc)
                        if 0.0 < soc_drop < 100.0:
                            custom_cap = self.db.get_cached_battery_capacity_kwh(vin)
                            cap = (
                                custom_cap
                                if (custom_cap is not None and 10.0 <= custom_cap <= 200.0)
                                else estimate_battery_capacity_kwh(sample.car_type, has_fuel=(sample.fuel_soc is not None))
                            )
                            est_trip_kwh = round(soc_drop / 100.0 * float(cap), 2)
                    # 自动结束已明确拿到当前帧（下电停稳 / 驻车冷却 / 重启补结单），
                    # 结束 CLTC 与结束表显续航一样直接取当前帧，不做跨帧借用。
                    self.db.complete_trip(
                        trip_id=trip_id,
                        end_time_ms=parked_end_ts,
                        end_mileage=sample.mileage_km,
                        end_soc=sample.soc,
                        distance_km=final_dist,
                        end_fuel_soc=sample.fuel_soc,
                        end_range_km=sample.remaining_range_km,
                        end_cltc_range_km=sample.cltc_range_km,
                        energy_kwh=est_trip_kwh,
                    )
                    try:
                        self.db.auto_inherit_known_trip_locations(vin=vin)
                    except Exception:
                        pass
                    self._gps_dist_by_trip_id.pop(trip_id, None)
                    self._parked_since_by_vin.pop(vin, None)
                    self._parked_end_ts_by_vin.pop(vin, None)
                    action = "trip_completed"
                    next_interval = (
                        self.config.standby_interval_sec
                        if sample.vehicle_state == 1
                        else resolve_parked_interval_sec(sample.received_at_ms, self.config)
                    )
                else:
                    if not point_recorded:
                        cooldown_dist = self._compute_distance_km(active_trip, last_pt, sample, record_gps_step=False)
                        self.db.update_active_trip_telemetry(
                            trip_id=trip_id,
                            vin=vin,
                            end_mileage=sample.mileage_km,
                            end_soc=sample.soc,
                            distance_km=cooldown_dist,
                            end_fuel_soc=sample.fuel_soc,
                        )
                    if parked_since is None:
                        self._parked_since_by_vin[vin] = sample.received_at_ms
                        self._parked_end_ts_by_vin[vin] = sample.ts_ms
                    action = "park_cooldown"
                    next_interval = self.config.standby_interval_sec
            else:
                self._parked_since_by_vin.pop(vin, None)
                self._parked_end_ts_by_vin.pop(vin, None)
                if self.is_boost_active(sample.received_at_ms):
                    action = "parked_boost"
                    next_interval = self.config.standby_interval_sec
                elif sample.charge_state == 1:
                    action = "charging_active"
                    next_interval = self.config.charging_interval_sec
                elif sample.vehicle_state == 1:
                    action = "standby_ready"
                    next_interval = self.config.standby_interval_sec
                else:
                    action = "parked_idle"
                    next_interval = resolve_parked_interval_sec(sample.received_at_ms, self.config)

        # 每次行车主态轮询成功都计一次有效采样（含 GPS 去重轮询），用于行程采样比率
        if trip_id is not None and action in (
            "trip_started", "point_recorded", "driving_dedup", "driving_invalid_coord",
            "park_cooldown", "trip_completed",
        ):
            self.db.bump_trip_sample_count(int(trip_id))
        event_res_ts = sample.received_at_ms if sample.received_at_ms > 0 else sample.ts_ms
        self._ensure_runtime_watches_resumed(vin, event_res_ts, sample.mileage_km, sample.charge_state)
        self._observe_charge_sample(sample, prev_sample, effective_driving)
        self._observe_parked_drain(sample, effective_driving, active_trip_present=(action in ("trip_started", "point_recorded", "driving_dedup", "driving_invalid_coord", "park_cooldown")))
        self._observe_daily_health_snapshot(sample, effective_driving)
        self._last_sample_by_vin[vin] = sample
        return {
            "action": action,
            "trip_id": trip_id,
            "point_recorded": point_recorded,
            "is_driving": effective_driving,
            "has_location": sample.lat is not None and sample.lon is not None,
            "gear": sample.gear,
            "speed_kmh": sample.speed_kmh,
            "soc": sample.soc,
            "ts_ms": sample.ts_ms,
            "boost_active": self.is_boost_active(sample.received_at_ms),
            "next_interval_sec": next_interval,
        }

    def _capture_charge_curve_samples(
        self,
        watch: Dict[str, Any],
        sample: TelemetrySample,
        event_ts: int,
        eff_mileage: Optional[float],
    ) -> None:
        """充电期间逐点记录电池温度、动态续航（3260）、CLTC 起止（3257）、结束里程与自动地点。"""
        _append_curve_point(watch.setdefault("temp_samples", []), event_ts, sample.min_battery_temp_c)
        dyn_range = sample.dynamic_range_km if sample.dynamic_range_km is not None else sample.remaining_range_km
        _append_curve_point(watch.setdefault("range_samples", []), event_ts, dyn_range)
        cltc = getattr(sample, "cltc_range_km", None)
        if cltc is not None:
            if watch.get("cltc_start_km") is None:
                watch["cltc_start_km"] = round(float(cltc), 1)
            watch["cltc_end_km"] = round(float(cltc), 1)
        if eff_mileage is not None and eff_mileage > 0.0:
            watch["end_mileage_km"] = round(float(eff_mileage), 1)
        if not watch.get("location_text") and sample.lat is not None and sample.lon is not None:
            resolver = getattr(self, "poi_resolver", None)
            if resolver is not None:
                try:
                    loc = resolver(float(sample.lat), float(sample.lon))
                except Exception:
                    loc = None
                if loc:
                    watch["location_text"] = loc

    def _observe_charge_sample(
        self,
        sample: TelemetrySample,
        prev_sample: Optional[TelemetrySample],
        effective_driving: bool,
    ) -> None:
        """在现有轮询中顺带捕获充电总里程锚点与起止 SOC（普通驻车休眠 0 数据库访问，零坐标落库）。"""
        if sample.soc is None or not (0.0 <= sample.soc <= 100.0):
            return

        vin = sample.vin
        watch = self._charge_watch_by_vin.get(vin)
        eff_mileage: Optional[float] = (
            sample.mileage_km
            if (sample.mileage_km is not None and sample.mileage_km > 0.0)
            else (
                float(watch["anchor_mileage_km"])
                if watch is not None
                else (
                    prev_sample.mileage_km
                    if (
                        prev_sample is not None
                        and not prev_sample.is_driving
                        and prev_sample.mileage_km is not None
                        and prev_sample.mileage_km > 0.0
                    )
                    else None
                )
            )
        )
        if eff_mileage is None or eff_mileage <= 0.0:
            return

        event_ts = sample.received_at_ms if sample.received_at_ms > 0 else sample.ts_ms
        is_charging_or_completed = (not effective_driving) and (sample.charge_state in (1, 2))

        def _resolve_battery_cap() -> float:
            custom_cap = self.db.get_cached_battery_capacity_kwh(vin)
            if custom_cap is not None and 10.0 <= custom_cap <= 200.0:
                return custom_cap
            return estimate_battery_capacity_kwh(sample.car_type, has_fuel=(sample.fuel_soc is not None))

        def _estimate_kwh(soc_gain: float, is_fast: bool) -> float:
            if soc_gain <= 0.0:
                return 0.0
            cap = _resolve_battery_cap()
            eff = 0.94 if is_fast else 0.92
            return round(((soc_gain / 100.0) * cap) / eff, 2)

        def _valid_power(val: Optional[float]) -> Optional[float]:
            if val is not None and val >= MIN_ACTIVE_CHARGING_POWER_KW:
                return float(val)
            return None

        def _integrate_step(w: Dict[str, Any], cur_ts: int, cur_state: Optional[int], cur_power_raw: Optional[float], cur_soc: float) -> None:
            prev_ts = int(w.get("last_sample_ts_ms") or 0)
            prev_state = w.get("last_sample_state")
            prev_power = _valid_power(w.get("last_sample_power_kw"))
            prev_soc = float(w.get("last_sample_soc") if w.get("last_sample_soc") is not None else cur_soc)
            cur_power = _valid_power(cur_power_raw)
            is_fast = bool(w.get("is_fast_charge"))
            buckets: Dict[int, List[float]] = w.setdefault("slice_buckets", {})

            raw_dt = cur_ts - prev_ts
            if prev_ts > 0 and raw_dt > 0:
                dt_ms = min(raw_dt, MAX_CHARGE_STEP_INTEGRATION_MS)
                soc_delta = max(0.0, cur_soc - prev_soc)
                if prev_state == 1 and cur_state == 1:
                    span_start = cur_ts - dt_ms
                    if prev_power is not None and cur_power is not None:
                        step_kwh = ((prev_power + cur_power) * 0.5) * (dt_ms / 3_600_000.0)
                    elif prev_power is not None or cur_power is not None:
                        p = prev_power if prev_power is not None else cur_power
                        assert p is not None
                        step_kwh = p * (dt_ms / 3_600_000.0)
                    elif soc_delta > 0.0:
                        step_kwh = _estimate_kwh(soc_delta, is_fast)
                    else:
                        step_kwh = 0.0
                    distribute_energy_into_5m_buckets(buckets, span_start, cur_ts, step_kwh)
                elif prev_state == 1 and cur_state != 1:
                    # 从正在充电切换至已充满(2)或拔枪停止：仅对实际停充前的有效尾巴积分，充满未拔枪阶段 0 积分
                    if prev_power is not None:
                        if soc_delta > 0.0:
                            est_tail_kwh = _estimate_kwh(soc_delta, is_fast)
                            tail_ms = max(1_000, min(dt_ms, int(round((est_tail_kwh / prev_power) * 3_600_000.0))))
                            step_kwh = prev_power * (tail_ms / 3_600_000.0)
                        else:
                            tail_ms = max(1_000, min(dt_ms // 2, 60_000))
                            step_kwh = (prev_power * 0.5) * (tail_ms / 3_600_000.0)
                        distribute_energy_into_5m_buckets(buckets, prev_ts, min(cur_ts, prev_ts + tail_ms), step_kwh)
                    elif soc_delta > 0.0:
                        step_kwh = _estimate_kwh(soc_delta, is_fast)
                        distribute_energy_into_5m_buckets(buckets, cur_ts - dt_ms, cur_ts, step_kwh)
                elif prev_state != 1 and cur_state == 1:
                    # 从预约等待/暂停进入正式通电：反推真实启动偏移，绝不把预约空等时长摊入前一时段
                    if cur_power is not None and soc_delta > 0.0:
                        est_lead_kwh = _estimate_kwh(soc_delta, is_fast)
                        lead_ms = max(1_000, min(dt_ms, int(round((est_lead_kwh / cur_power) * 3_600_000.0))))
                        step_kwh = cur_power * (lead_ms / 3_600_000.0)
                        distribute_energy_into_5m_buckets(buckets, cur_ts - lead_ms, cur_ts, step_kwh)
                    elif cur_power is not None:
                        lead_ms = max(1_000, min(dt_ms // 2, 60_000))
                        step_kwh = cur_power * (lead_ms / 3_600_000.0)
                        distribute_energy_into_5m_buckets(buckets, cur_ts - lead_ms, cur_ts, step_kwh)
                    elif soc_delta > 0.0:
                        step_kwh = _estimate_kwh(soc_delta, is_fast)
                        distribute_energy_into_5m_buckets(buckets, cur_ts - dt_ms, cur_ts, step_kwh)

            w["last_sample_ts_ms"] = max(prev_ts, cur_ts)
            w["last_sample_state"] = cur_state
            w["last_sample_power_kw"] = cur_power_raw
            w["last_sample_soc"] = cur_soc

        if is_charging_or_completed:
            if watch is None or abs(eff_mileage - float(watch["anchor_mileage_km"])) > 0.5:
                base_soc = sample.soc
                base_start_ts = event_ts
                init_buckets: Dict[int, List[float]] = {}
                is_fast_init = bool(sample.is_fast_charge is True)
                if (
                    prev_sample is not None
                    and not prev_sample.is_driving
                    and prev_sample.mileage_km is not None
                    and abs(eff_mileage - prev_sample.mileage_km) <= 0.5
                    and prev_sample.soc is not None
                    and 0.0 <= prev_sample.soc <= sample.soc
                ):
                    base_soc = prev_sample.soc
                    prev_ev_ts = prev_sample.received_at_ms if prev_sample.received_at_ms > 0 else prev_sample.ts_ms
                    gap_ms = event_ts - prev_ev_ts
                    if sample.charge_state == 1 and 0 < gap_ms <= MAX_CHARGE_STEP_INTEGRATION_MS:
                        cur_p = _valid_power(sample.charging_power_kw)
                        soc_lead = max(0.0, sample.soc - base_soc)
                        if cur_p is not None and soc_lead > 0.0:
                            est_lead_kwh = _estimate_kwh(soc_lead, is_fast_init)
                            lead_ms = max(1_000, min(gap_ms, int(round((est_lead_kwh / cur_p) * 3_600_000.0))))
                            base_start_ts = event_ts - lead_ms
                            distribute_energy_into_5m_buckets(
                                init_buckets, base_start_ts, event_ts, cur_p * (lead_ms / 3_600_000.0)
                            )
                        elif soc_lead > 0.0:
                            lead_ms = min(gap_ms, 15 * 60_000)
                            base_start_ts = event_ts - lead_ms
                            distribute_energy_into_5m_buckets(
                                init_buckets, base_start_ts, event_ts, _estimate_kwh(soc_lead, is_fast_init)
                            )
                watch = {
                                "temp_samples": [],
                                "range_samples": [],
                                "cltc_start_km": None,
                                "cltc_end_km": None,
                                "start_mileage_km": eff_mileage,
                    "end_mileage_km": eff_mileage,
                    "start_lat": sample.lat,
                    "start_lon": sample.lon,
                    "location_text": None,
                    "anchor_mileage_km": eff_mileage,
                    "start_ts_ms": base_start_ts,
                    "last_end_ts_ms": event_ts,
                    "start_soc": base_soc,
                    "max_soc": sample.soc,
                    "is_fast_charge": is_fast_init,
                    "in_progress": sample.charge_state == 1,
                    "last_persisted_soc": -1.0,
                    "last_persisted_state": None,
                    "last_sample_ts_ms": event_ts,
                    "last_sample_state": sample.charge_state,
                    "last_sample_power_kw": sample.charging_power_kw,
                    "last_sample_soc": sample.soc,
                    "slice_buckets": init_buckets,
                    "sample_count": 0,
                }
                self._charge_watch_by_vin[vin] = watch
                self._capture_charge_curve_samples(watch, sample, event_ts, eff_mileage)
            else:
                if sample.is_fast_charge is True:
                    watch["is_fast_charge"] = True
                prev_state_before = watch.get("last_sample_state")
                _integrate_step(watch, event_ts, sample.charge_state, sample.charging_power_kw, sample.soc)
                watch["anchor_mileage_km"] = max(float(watch["anchor_mileage_km"]), eff_mileage)
                # 仅在真正充电中、刚完成停充跳变或电量实质上升(>=1.0%)时推进结束时间；过滤清晨回温 0.1~0.3% BMS 温漂
                significant_soc_advance = (sample.soc - float(watch["max_soc"])) >= 1.0
                if sample.charge_state == 1 or prev_state_before == 1 or significant_soc_advance:
                    watch["last_end_ts_ms"] = max(int(watch["last_end_ts_ms"]), event_ts)
                watch["max_soc"] = max(float(watch["max_soc"]), sample.soc)
            watch["start_soc"] = min(float(watch["start_soc"]), sample.soc)
            watch["in_progress"] = sample.charge_state == 1
            # 每次充电态轮询计一次有效采样，用于充电采样比率
            watch["sample_count"] = int(watch.get("sample_count") or 0) + 1
            self._capture_charge_curve_samples(watch, sample, event_ts, eff_mileage)

            soc_gain = float(watch["max_soc"]) - float(watch["start_soc"])
            slices_out = export_energy_slices(watch.get("slice_buckets") or {})
            measured_sum = round(sum(float(x["kwh"]) for x in slices_out), 2)
            est_kwh = _estimate_kwh(soc_gain, bool(watch["is_fast_charge"]))
            if est_kwh <= 0.0 and measured_sum >= 0.5:
                est_kwh = measured_sum
            already_persisted = float(watch["last_persisted_soc"]) >= 0.0
            should_persist = (
                (not already_persisted and (soc_gain >= 2.0 or (sample.charge_state == 2 and est_kwh >= 1.5)))
                or (sample.charge_state == 2 and watch["last_persisted_state"] != 2 and (already_persisted or est_kwh >= 1.5))
                or (already_persisted and (float(watch["max_soc"]) - float(watch["last_persisted_soc"])) >= 3.0)
            )
            if should_persist:
                in_prog = bool(watch["in_progress"])
                s_soc = float(watch["start_soc"]) if soc_gain >= 0.5 else None
                e_soc = float(watch["max_soc"])
                anchor_payload = {
                    "anchor_mileage_km": float(watch["anchor_mileage_km"]),
                    "charge_start_ms": int(watch["start_ts_ms"]),
                    "charge_end_ms": int(watch["last_end_ts_ms"]),
                    "start_soc": s_soc,
                    "charged_to_soc": e_soc,
                    "charged_energy_kwh": est_kwh if est_kwh >= 1.5 else None,
                    "is_approximate": False,
                    "is_in_progress": in_prog,
                }
                cycle_item: Dict[str, Any] = {
                    "start_time_ms": int(watch["start_ts_ms"]),
                    "end_time_ms": int(watch["last_end_ts_ms"]),
                    "is_fast_charge": bool(watch["is_fast_charge"]),
                    "energy_kwh": est_kwh,
                    "energy_estimated": True,
                    "start_soc": s_soc,
                    "end_soc": e_soc,
                    "soc_estimated": in_prog,
                    "anchor_odometer_km": float(watch["anchor_mileage_km"]),
                    "is_in_progress": in_prog,
                }
                if slices_out:
                    cycle_item["energy_slices"] = slices_out
                cycle_item["ext"] = _charge_cycle_ext(watch, int(watch["last_end_ts_ms"]))
                cycle_list = [cycle_item] if est_kwh >= 1.5 else None
                self.db.sync_charge_ledger(vin=vin, anchor=anchor_payload, cycles=cycle_list)
                watch["last_persisted_soc"] = e_soc
                watch["last_persisted_state"] = sample.charge_state
            return

        # 当前未处于充电态：若上一轮仍在充电中则收尾封口，否则仅检查离线驻车大幅补能跃升
        if watch is not None:
            self._capture_charge_curve_samples(
                watch,
                sample,
                event_ts,
                eff_mileage if (not effective_driving and abs(eff_mileage - float(watch["anchor_mileage_km"])) <= 0.5) else None,
            )
            if not effective_driving and abs(eff_mileage - float(watch["anchor_mileage_km"])) <= 0.5:
                prev_state_before = watch.get("last_sample_state")
                _integrate_step(watch, event_ts, sample.charge_state, sample.charging_power_kw, sample.soc)
                significant_soc_advance = (sample.soc - float(watch["max_soc"])) >= 1.0
                if prev_state_before == 1 or significant_soc_advance:
                    watch["last_end_ts_ms"] = max(int(watch["last_end_ts_ms"]), event_ts)
                watch["max_soc"] = max(float(watch["max_soc"]), sample.soc)
                watch["anchor_mileage_km"] = max(float(watch["anchor_mileage_km"]), eff_mileage)
            soc_gain = float(watch["max_soc"]) - float(watch["start_soc"])
            slices_out = export_energy_slices(watch.get("slice_buckets") or {})
            measured_sum = round(sum(float(x["kwh"]) for x in slices_out), 2)
            est_kwh = _estimate_kwh(soc_gain, bool(watch["is_fast_charge"]))
            if est_kwh <= 0.0 and measured_sum >= 0.5:
                est_kwh = measured_sum
            already_persisted = float(watch["last_persisted_soc"]) >= 0.0
            if already_persisted or soc_gain >= 2.0 or est_kwh >= 1.5:
                s_soc = float(watch["start_soc"]) if soc_gain >= 0.5 else None
                e_soc = float(watch["max_soc"])
                anchor_payload = {
                    "anchor_mileage_km": float(watch["anchor_mileage_km"]),
                    "charge_start_ms": int(watch["start_ts_ms"]),
                    "charge_end_ms": int(watch["last_end_ts_ms"]),
                    "start_soc": s_soc,
                    "charged_to_soc": e_soc,
                    "charged_energy_kwh": est_kwh if est_kwh >= 1.5 else None,
                    "is_approximate": False,
                    "is_in_progress": False,
                }
                cycle_item = {
                    "start_time_ms": int(watch["start_ts_ms"]),
                    "end_time_ms": int(watch["last_end_ts_ms"]),
                    "is_fast_charge": bool(watch["is_fast_charge"]),
                    "energy_kwh": est_kwh,
                    "energy_estimated": True,
                    "start_soc": s_soc,
                    "end_soc": e_soc,
                    "soc_estimated": False,
                    "anchor_odometer_km": float(watch["anchor_mileage_km"]),
                    "is_in_progress": False,
                }
                if slices_out:
                    cycle_item["energy_slices"] = slices_out
                cycle_item["ext"] = _charge_cycle_ext(watch, int(watch["last_end_ts_ms"]))
                cycle_list = [cycle_item] if est_kwh >= 1.5 else None
                self.db.sync_charge_ledger(vin=vin, anchor=anchor_payload, cycles=cycle_list)
            self._charge_watch_by_vin.pop(vin, None)
            return

        if (
            not effective_driving
            and prev_sample is not None
            and not prev_sample.is_driving
            and prev_sample.mileage_km is not None
            and prev_sample.soc is not None
            and abs(eff_mileage - prev_sample.mileage_km) <= 0.4
            and (sample.soc - prev_sample.soc) >= 3.0
        ):
            soc_gain = sample.soc - prev_sample.soc
            est_kwh = _estimate_kwh(soc_gain, False)
            prev_ts = prev_sample.received_at_ms if prev_sample.received_at_ms > 0 else prev_sample.ts_ms
            start_ts = min(prev_ts, event_ts)
            end_ts = max(prev_ts, event_ts)
            anchor_odo = max(eff_mileage, prev_sample.mileage_km)
            anchor_payload = {
                "anchor_mileage_km": anchor_odo,
                "charge_start_ms": start_ts,
                "charge_end_ms": end_ts,
                "start_soc": prev_sample.soc,
                "charged_to_soc": sample.soc,
                "charged_energy_kwh": est_kwh if est_kwh >= 1.5 else None,
                "is_approximate": False,
                "is_in_progress": False,
            }
            cycle_list = (
                [
                    {
                        "start_time_ms": start_ts,
                        "end_time_ms": end_ts,
                        "is_fast_charge": False,
                        "energy_kwh": est_kwh,
                        "energy_estimated": True,
                        "start_soc": prev_sample.soc,
                        "end_soc": sample.soc,
                        "soc_estimated": False,
                        "anchor_odometer_km": anchor_odo,
                        "is_in_progress": False,
                        "ext": {
                            "start_mileage_km": round(float(anchor_odo), 1),
                            "end_mileage_km": round(float(anchor_odo), 1),
                            "duration_min": round((end_ts - start_ts) / 60000.0, 1),
                        },
                    }
                ]
                if est_kwh >= 1.5
                else None
            )
            self.db.sync_charge_ledger(vin=vin, anchor=anchor_payload, cycles=cycle_list)

    def _observe_parked_drain(
        self,
        sample: TelemetrySample,
        effective_driving: bool,
        active_trip_present: bool,
    ) -> None:
        """纯内存跟踪锁车静置区间，仅在下次发车/插枪/离线补能前或超 24 小时显著掉电时结算落库（普通驻车 0 数据库连接、零坐标）。"""
        vin = sample.vin
        event_ts = sample.received_at_ms if sample.received_at_ms > 0 else sample.ts_ms
        watch = self._parked_watch_by_vin.get(vin)

        def _new_watch() -> Dict[str, Any]:
            return {
                "start_ts_ms": event_ts,
                "last_ts_ms": event_ts,
                "last_flushed_ms": event_ts,
                "start_soc": sample.soc,
                "last_soc": sample.soc,
                "start_range_km": sample.remaining_range_km,
                "last_range_km": sample.remaining_range_km,
                "start_cltc_range_km": sample.cltc_range_km,
                "last_cltc_range_km": sample.cltc_range_km,
                "range_baseline_incomplete": False,
                "odometer_km": sample.mileage_km,
                "sentry_on_ms": 0,
                "sentry_total_ms": 0,
                "last_sentry_state": sample.sentry_mode,
                "last_sentry_ts_ms": event_ts if sample.sentry_mode is not None else 0,
                "sentry_samples_total": 1 if sample.sentry_mode is not None else 0,
                "sentry_samples_on": 1 if sample.sentry_mode is True else 0,
                "min_temp_c": sample.min_battery_temp_c,
            }

        def _accumulate_sentry(w: Dict[str, Any], cur_ts: int, cur_sentry: Optional[bool]) -> None:
            prev_state = w.get("last_sentry_state")
            prev_ts = int(w.get("last_sentry_ts_ms") or 0)
            if prev_state is not None and prev_ts > 0 and cur_ts > prev_ts:
                # 按时间跨度加权（单段封顶 2 小时），彻底消除白天 90s 与深夜 600s 轮询频率差异带来的占比失真
                dt = min(cur_ts - prev_ts, 2 * 3_600_000)
                w["sentry_total_ms"] = int(w.get("sentry_total_ms") or 0) + dt
                if prev_state is True:
                    w["sentry_on_ms"] = int(w.get("sentry_on_ms") or 0) + dt
            if cur_sentry is not None:
                w["last_sentry_state"] = cur_sentry
                w["last_sentry_ts_ms"] = cur_ts
                w["sentry_samples_total"] = int(w.get("sentry_samples_total") or 0) + 1
                if cur_sentry is True:
                    w["sentry_samples_on"] = int(w.get("sentry_samples_on") or 0) + 1

        def _flush_watch(w: Dict[str, Any], end_ts: int, end_soc_val: float) -> bool:
            dur_ms = end_ts - int(w["start_ts_ms"])
            soc_drop = round(float(w["start_soc"]) - end_soc_val, 2)
            # 长时驻车 BMS 只掉 0.1% SOC 也可能对应约 2 km 续航衰减；>=1 小时且掉电 >=0.1% 即归档。
            if dur_ms < 3_600_000 or soc_drop < 0.1:
                return False
            custom_cap = self.db.get_cached_battery_capacity_kwh(vin)
            cap = (
                custom_cap
                if (custom_cap is not None and 10.0 <= custom_cap <= 200.0)
                else estimate_battery_capacity_kwh(sample.car_type, has_fuel=(sample.fuel_soc is not None))
            )
            energy_kwh = round((soc_drop / 100.0) * cap, 2)
            if energy_kwh <= 0.0:
                return False
            total_ms = int(w.get("sentry_total_ms") or 0)
            if total_ms > 0:
                sentry_ratio = float(w.get("sentry_on_ms") or 0) / float(total_ms)
            elif int(w.get("sentry_samples_total") or 0) > 0:
                sentry_ratio = float(w.get("sentry_samples_on") or 0) / float(w["sentry_samples_total"])
            else:
                sentry_ratio = 0.0
            self.db.record_parked_drain(
                vin=vin,
                start_time_ms=int(w["start_ts_ms"]),
                end_time_ms=end_ts,
                start_soc=float(w["start_soc"]),
                end_soc=end_soc_val,
                energy_kwh=energy_kwh,
                sentry_active_ratio=sentry_ratio,
                min_battery_temp_c=w.get("min_temp_c"),
                start_range_km=w.get("start_range_km"),
                end_range_km=w.get("last_range_km"),
                start_cltc_range_km=w.get("start_cltc_range_km"),
                end_cltc_range_km=w.get("last_cltc_range_km"),
                odometer_km=w.get("odometer_km"),
            )
            return True

        if effective_driving or active_trip_present:
            if watch is not None:
                # 起步首帧：用上一次驻车最终电量（或当前未补能且里程增幅 <= 1.0 km 的起步电量）结算刚结束的驻车静置掉电
                end_soc_ref = float(watch["last_soc"])
                end_ts_ref = int(watch["last_ts_ms"])
                if (
                    sample.soc is not None
                    and 0.0 <= sample.soc <= end_soc_ref
                    and (end_soc_ref - sample.soc) <= 1.5
                    and (
                        sample.mileage_km is None
                        or watch.get("odometer_km") is None
                        or abs(sample.mileage_km - float(watch["odometer_km"])) <= 1.0
                    )
                ):
                    end_soc_ref = min(end_soc_ref, sample.soc)
                    end_ts_ref = max(end_ts_ref, event_ts)
                _accumulate_sentry(watch, end_ts_ref, None)
                _flush_watch(watch, end_ts_ref, end_soc_ref)
                self._parked_watch_by_vin.pop(vin, None)
            return

        # 仅真正充电中（1）或对外放电（6）才结算并清理驻车基线；
        # 插枪预约等待（4）与已充满未拔枪（2）仍属于驻车静置状态，继续累计掉电观察。
        if sample.charge_state in (1, 6):
            if watch is not None:
                _accumulate_sentry(watch, max(int(watch["last_ts_ms"]), event_ts), None)
                _flush_watch(watch, int(watch["last_ts_ms"]), float(watch["last_soc"]))
                self._parked_watch_by_vin.pop(vin, None)
            return

        if sample.soc is None or not (0.0 <= sample.soc <= 100.0) or event_ts <= 0:
            return

        if watch is None:
            self._parked_watch_by_vin[vin] = _new_watch()
            return

        # 若驻车期间总里程跳增 > 0.8 km 或电量反升 >= 1.5%（离线补能/BMS 回温大幅回弹），先尝试结算此前有效静置，再重置起点
        odo_prev = watch.get("odometer_km")
        if (
            (odo_prev is not None and sample.mileage_km is not None and abs(sample.mileage_km - float(odo_prev)) > 0.8)
            or (sample.soc - float(watch["last_soc"]) >= 1.5)
            or (sample.soc - float(watch["start_soc"]) >= 1.0)
        ):
            _accumulate_sentry(watch, int(watch["last_ts_ms"]), None)
            _flush_watch(watch, int(watch["last_ts_ms"]), float(watch["last_soc"]))
            self._parked_watch_by_vin[vin] = _new_watch()
            return

        _accumulate_sentry(watch, event_ts, sample.sentry_mode)
        watch["last_ts_ms"] = max(int(watch["last_ts_ms"]), event_ts)
        watch["last_soc"] = sample.soc
        if sample.remaining_range_km is not None:
            if watch.get("start_range_km") is None:
                # 兼容升级前已存在的 watch：以首次采集到的续航作为展示起点，不回溯伪造历史值
                watch["start_range_km"] = sample.remaining_range_km
                watch["range_baseline_incomplete"] = True
            watch["last_range_km"] = sample.remaining_range_km
        if sample.cltc_range_km is not None:
            if watch.get("start_cltc_range_km") is None:
                watch["start_cltc_range_km"] = sample.cltc_range_km
            watch["last_cltc_range_km"] = sample.cltc_range_km
        if watch.get("odometer_km") is None and sample.mileage_km is not None:
            watch["odometer_km"] = sample.mileage_km
        if sample.min_battery_temp_c is not None:
            prev_min_t = watch.get("min_temp_c")
            watch["min_temp_c"] = min(float(prev_min_t), sample.min_battery_temp_c) if prev_min_t is not None else sample.min_battery_temp_c

        # 长时驻车/机场停放：若未等来下次发车或插枪，每满 6 小时且掉电 >= 0.1% 即幂等刷新记录，
        # 同一 watch 的 start_ts_ms 不变，record_parked_drain 会按起点更新同一条记录，不会重复归档。
        if (event_ts - int(watch["last_flushed_ms"])) >= 6 * 3_600_000 and (float(watch["start_soc"]) - sample.soc) >= 0.1:
            if _flush_watch(watch, int(watch["last_ts_ms"]), sample.soc):
                watch["last_flushed_ms"] = event_ts

    def parked_watch_snapshot(self, vin: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """只读返回当前内存中的驻车观察基线（不落库、不触发归档），供 Web 展示实时掉电。"""
        clean_vin = (vin or "").strip()
        if not clean_vin:
            return None
        watch = self._parked_watch_by_vin.get(clean_vin)
        if not watch:
            return None
        start_ts = int(watch.get("start_ts_ms") or 0)
        last_ts = int(watch.get("last_ts_ms") or 0)
        start_soc = watch.get("start_soc")
        cur_soc = watch.get("last_soc")
        start_range = watch.get("start_range_km")
        cur_range = watch.get("last_range_km")
        total_ms = int(watch.get("sentry_total_ms") or 0)
        if total_ms > 0:
            sentry_ratio = float(watch.get("sentry_on_ms") or 0) / total_ms
        elif int(watch.get("sentry_samples_total") or 0) > 0:
            sentry_ratio = float(watch.get("sentry_samples_on") or 0) / float(watch["sentry_samples_total"])
        else:
            sentry_ratio = 0.0
        return {
            "start_ts_ms": start_ts,
            "last_ts_ms": last_ts,
            "last_flushed_ms": int(watch.get("last_flushed_ms") or 0),
            "start_soc": round(float(start_soc), 2) if start_soc is not None else None,
            "current_soc": round(float(cur_soc), 2) if cur_soc is not None else None,
            "soc_drop_pct": round(float(start_soc) - float(cur_soc), 2) if start_soc is not None and cur_soc is not None else None,
            "start_range_km": round(float(start_range), 1) if start_range is not None else None,
            "current_range_km": round(float(cur_range), 1) if cur_range is not None else None,
            "range_drop_km": round(float(start_range) - float(cur_range), 1) if start_range is not None and cur_range is not None else None,
            "range_baseline_incomplete": bool(watch.get("range_baseline_incomplete")),
            "duration_hours": round(max(0, last_ts - start_ts) / 3_600_000.0, 2) if start_ts > 0 and last_ts > 0 else None,
            "sentry_active_ratio": round(max(0.0, min(1.0, sentry_ratio)), 3),
            "min_battery_temp_c": watch.get("min_temp_c"),
            "odometer_km": watch.get("odometer_km"),
        }

    def _observe_daily_health_snapshot(self, sample: TelemetrySample, effective_driving: bool) -> None:
        """按自然日摘取动力电池最低温（行车/驻车/充电均参与）与行车态胎压快照。"""
        # 胎压传感器只在行车态唤醒；驻车态即使误报也不覆盖当日冷胎基准。
        tires = (sample.lf_pressure_kpa, sample.rf_pressure_kpa, sample.lr_pressure_kpa, sample.rr_pressure_kpa) \
            if effective_driving else (None, None, None, None)
        valid_tire_count = sum(1 for v in tires if v is not None)
        has_all_tires = valid_tire_count == 4
        cur_temp = sample.min_battery_temp_c
        has_temp = cur_temp is not None
        if valid_tire_count < 2 and not has_temp:
            return

        event_ts = sample.received_at_ms if sample.received_at_ms > 0 else sample.ts_ms
        if event_ts <= 0:
            return
        day_key = datetime.fromtimestamp(event_ts / 1000.0, tz=SHANGHAI_TZ).strftime("%Y-%m-%d")
        prev_mark = self._last_health_snap_by_vin.get(sample.vin)
        if prev_mark is not None:
            prev_day, prev_all_tires, prev_min_temp = prev_mark
            if prev_day == day_key:
                temp_dropped_lower = (
                    has_temp
                    and (prev_min_temp is None or cur_temp < prev_min_temp - 0.05)
                )
                # 当天已记录完整四轮胎压且本次既未补齐四轮胎压、电池最低温也未创新低 -> 直接跳过 0 写库
                if (prev_all_tires or not has_all_tires) and not temp_dropped_lower:
                    return

        self.db.upsert_health_snapshot(
            vin=sample.vin,
            day_key=day_key,
            ts_ms=event_ts,
            lf_kpa=sample.lf_pressure_kpa,
            rf_kpa=sample.rf_pressure_kpa,
            lr_kpa=sample.lr_pressure_kpa,
            rr_kpa=sample.rr_pressure_kpa,
            min_battery_temp_c=cur_temp,
            odometer_km=sample.mileage_km,
        )
        prev_same_day = prev_mark if (prev_mark and prev_mark[0] == day_key) else None
        next_min_temp: Optional[float]
        if prev_same_day and prev_same_day[2] is not None and cur_temp is not None:
            next_min_temp = min(prev_same_day[2], cur_temp)
        else:
            next_min_temp = cur_temp if cur_temp is not None else (prev_same_day[2] if prev_same_day else None)
        self._last_health_snap_by_vin[sample.vin] = (
            day_key,
            has_all_tires or (prev_same_day[1] if prev_same_day else False),
            next_min_temp,
        )


def backfill_pending_trip_energy(
    client: LeapClient,
    db: TrackerDatabase,
    vin: str,
    max_items: int = 5,
    min_retry_gap_ms: int = 60_000,
) -> Dict[str, int]:
    """按秒级起止时间窗静默补齐已完结行程的原厂三项分路度电（driverEC / acEC / otherEC），查过永久落盘零重复请求。"""
    clean_vin = (vin or "").strip()
    if not clean_vin or not client.session.old_auth:
        return {"checked": 0, "settled": 0}
    pending = db.list_trips_pending_ec(
        vin=clean_vin,
        max_attempts=3,
        min_retry_gap_ms=min_retry_gap_ms,
        limit=max(1, min(int(max_items), 40)),
    )
    checked = 0
    settled = 0
    for row in pending:
        tid = int(row["id"])
        s_ms = int(row.get("start_time_ms") or 0)
        e_ms = int(row.get("end_time_ms") or 0)
        if s_ms <= 0 or e_ms <= s_ms:
            db.save_trip_energy_composition(tid, None, None, None, settled=False)
            checked += 1
            continue
        b_sec = max(1, s_ms // 1000)
        e_sec = max(b_sec + 1, (e_ms + 999) // 1000)
        try:
            ec = client.query_energy_composition(begin_time=b_sec, end_time=e_sec, vin=clean_vin)
        except Exception:
            break
        checked += 1
        res_code = str(ec.get("result") if ec.get("result") is not None else (ec.get("code") or ""))
        has_vals = (
            ec.get("driver_ec") is not None
            or ec.get("ac_ec") is not None
            or ec.get("other_ec") is not None
        )
        if res_code in ("0", "200") and has_vals:
            d_val = round(max(0.0, float(ec.get("driver_ec") or 0.0)), 2)
            a_val = round(max(0.0, float(ec.get("ac_ec") or 0.0)), 2)
            o_val = round(max(0.0, float(ec.get("other_ec") or 0.0)), 2)
            if d_val <= 0.0 and a_val <= 0.0 and o_val <= 0.0:
                # 官方偶发返回三项全 0 的无效分项：不按 settled 封存，清掉 0 值并保留重试，
                # 页面按 hasEc 规则回退到 SOC 差值估算的 energy_kwh。
                db.save_trip_energy_composition(tid, None, None, None, settled=False)
                continue
            db.save_trip_energy_composition(tid, d_val, a_val, o_val, settled=True)
            settled += 1
        elif res_code == "100":
            db.save_trip_energy_composition(tid, None, None, None, settled=False)
    return {"checked": checked, "settled": settled}


def _extract_short_amap_poi(regeo: Dict[str, Any]) -> str:
    """对齐 VehicleLocationGeocoder.formatShortAddress：优先提取 AOI / 最近 POI / 小区 / 街道门牌短地名。"""
    def _clean(val: Any) -> str:
        if val is None or isinstance(val, (list, dict, bool)):
            return ""
        s = str(val).strip()
        return "" if s in ("[]", "{}", "None") else s

    aois = regeo.get("aois")
    if isinstance(aois, list) and aois and isinstance(aois[0], dict):
        aoi_name = _clean(aois[0].get("name"))
        if aoi_name:
            return aoi_name[:48]
    pois = regeo.get("pois")
    if isinstance(pois, list) and pois and isinstance(pois[0], dict):
        poi_name = _clean(pois[0].get("name"))
        if poi_name:
            return poi_name[:48]
    comp = regeo.get("addressComponent")
    if isinstance(comp, dict):
        nb = comp.get("neighborhood")
        if isinstance(nb, dict):
            nb_name = _clean(nb.get("name"))
            if nb_name:
                return nb_name[:48]
        bd = comp.get("building")
        if isinstance(bd, dict):
            bd_name = _clean(bd.get("name"))
            if bd_name:
                return bd_name[:48]
        sn = comp.get("streetNumber")
        if isinstance(sn, dict):
            st_txt = _clean(sn.get("street")) + _clean(sn.get("number"))
            if st_txt:
                return st_txt[:48]
        dist_town = _clean(comp.get("district")) + _clean(comp.get("township"))
        if dist_town:
            return dist_town[:48]
    fmt = _clean(regeo.get("formatted_address"))
    return fmt[:48]


class BackgroundTrackPoller:
    """后台守护轮询线程，负责按智能间隔采集零跑位置并写入 Neon 云库。"""

    def __init__(
        self,
        db: TrackerDatabase,
        config: Optional[PollerConfig] = None,
        client_factory: Optional[Callable[[LeapSession], LeapClient]] = None,
        rand_fn: Optional[Callable[[], float]] = None,
    ):
        self.db = db
        self.config = config or PollerConfig.from_env()
        self.processor = TripSegmentProcessor(db, self.config)
        self._client_factory = client_factory
        self._rand_fn = rand_fn
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._op_lock = threading.Lock()
        self._thread: Optional[threading.Thread] = None
        self._http_session = requests.Session()

        self.last_poll_ms: int = 0
        self.last_result: Dict[str, Any] = {}
        self.last_error: str = ""
        self.last_error_trace: str = ""
        self.consecutive_errors: int = 0
        self._waf_probe: Dict[str, Any] = {}
        self._waf_probe_ms: int = 0
        self.next_interval_sec: int = self.config.parked_interval_sec
        self._last_boost_reason: str = ""
        self._geo_lock = threading.Lock()
        self._geo_cache: List[Tuple[float, float, str]] = []
        self._amap_backfill_attempted: set[Tuple[int, str]] = set()
        self.processor.poi_resolver = self._resolve_charge_poi

    @property
    def operation_lock(self) -> threading.Lock:
        return self._op_lock

    def is_paused(self) -> bool:
        try:
            return self.db.get_meta("poller_paused", "0") == "1"
        except Exception:
            return False

    def set_paused(self, paused: bool) -> None:
        self.db.set_meta("poller_paused", "1" if paused else "0")
        if not paused:
            self.consecutive_errors = 0
            self.wake()

    def wake(self) -> None:
        self._wake_event.set()

    def _apply_schedule_jitter(self, base_sec: int, action: str) -> int:
        if action in ("parked_idle", "charging_active") or (
            action == "trip_completed" and base_sec != self.config.standby_interval_sec
        ):
            return apply_poll_jitter(base_sec, self.config.parked_jitter_ratio, self._rand_fn)
        return base_sec

    def activate_boost(self, duration_sec: int = 300, reason: str = "app_open") -> Dict[str, Any]:
        """App 打开或解锁时激活短时预备待命（默认 5 分钟内按 30s 巡检，第一时间捕捉起步）。"""
        if self.is_paused():
            return {
                "ok": True,
                "paused": True,
                "boost_active": False,
                "boost_remaining_sec": 0,
                "interval_sec": self.config.standby_interval_sec,
                "woke": False,
            }
        cur_ms = now_ms()
        until_ms = self.processor.activate_boost(duration_sec=duration_sec, now_epoch_ms=cur_ms)
        self._last_boost_reason = str(reason or "app_open").strip()[:32]
        woke = False
        # 距上次采样满 25 秒才立即唤醒，防止高频前后台切换导致短时间重复请求零跑网关
        if cur_ms - self.last_poll_ms >= 25_000:
            self.wake()
            woke = True
        return {
            "ok": True,
            "paused": False,
            "boost_active": True,
            "boost_until_ms": until_ms,
            "boost_remaining_sec": self.processor.boost_remaining_sec(cur_ms),
            "interval_sec": self.config.standby_interval_sec,
            "woke": woke,
        }

    def _build_client(self, session: LeapSession) -> LeapClient:
        if self._client_factory is not None:
            return self._client_factory(session)
        return LeapClient(
            session=session,
            http_session=self._http_session,
            on_session_updated=self.db.save_session,
        )

    def poll_once(self) -> Dict[str, Any]:
        with self._op_lock:
            session = self.db.load_session()
            if session is None or not session.selected_vin or not session.new_auth:
                self.last_error = "尚未导入零跑账号凭据"
                idle_sec = resolve_parked_interval_sec(now_ms(), self.config)
                return {"ok": False, "error": self.last_error, "next_interval_sec": idle_sec}

            client = self._build_client(session)
            try:
                sample = client.fetch_telemetry()
                result = self.processor.process_sample(sample)
                self._maybe_reverse_geocode_sample(sample, str(result.get("action") or ""), result.get("trip_id"))
                base_interval = int(result["next_interval_sec"])
                action_name = str(result.get("action") or "")
                if action_name == "trip_completed" or not result.get("is_driving"):
                    self._backfill_unnamed_trips_amap(sample.vin, max_trips=5)
                    if session.old_auth:
                        try:
                            backfill_pending_trip_energy(client, self.db, sample.vin, max_items=5)
                        except Exception:
                            pass
                scheduled_interval = self._apply_schedule_jitter(base_interval, action_name)
                result = {
                    **result,
                    "base_interval_sec": base_interval,
                    "next_interval_sec": scheduled_interval,
                }
                self.last_poll_ms = now_ms()
                self.last_result = result
                self.last_error = ""
                self.last_error_trace = ""
                self.consecutive_errors = 0
                self._waf_probe = {}
                self.next_interval_sec = scheduled_interval
                return {"ok": True, **result}
            except LeapApiError as exc:
                self.last_poll_ms = now_ms()
                self.consecutive_errors += 1
                self.last_error = str(exc)
                if exc.http_status in (403, 405, 429) and now_ms() - self._waf_probe_ms >= 300_000:
                    try:
                        self._waf_probe = client.probe_waf_scope()
                    except Exception as probe_exc:
                        self._waf_probe = {"available": False, "reason": type(probe_exc).__name__}
                    self._waf_probe_ms = now_ms()
                backoff = min(300, 30 * (2 ** min(self.consecutive_errors - 1, 3)))
                self.next_interval_sec = backoff
                return {"ok": False, "error": self.last_error, "next_interval_sec": backoff}
            except Exception as exc:
                self.last_poll_ms = now_ms()
                self.consecutive_errors += 1
                self.last_error = f"采样异常: {type(exc).__name__}"
                tb_lines = traceback.format_exc().strip().splitlines()
                self.last_error_trace = "\n".join(tb_lines[-8:])
                backoff = min(300, 30 * (2 ** min(self.consecutive_errors - 1, 3)))
                self.next_interval_sec = backoff
                return {"ok": False, "error": self.last_error, "trace": self.last_error_trace, "next_interval_sec": backoff}

    def _seconds_until_token_refresh(self) -> Optional[int]:
        """距 accessToken 进入提前续签窗口的秒数；用于夜间静默期也按时自动续签。"""
        session = self.db.load_session()
        if not session or not session.new_auth:
            return None
        exp = session.new_auth.access_token_expires_at
        if exp <= 0 and session.last_token_refresh_ms > 0:
            exp = session.last_token_refresh_ms + BACKUP_TOKEN_REFRESH_SEC * 1000
        if exp <= 0:
            return 30
        return int((exp - now_ms() - ACCESS_REFRESH_LEEWAY_MS) / 1000)

    def _loop(self) -> None:
        while not self._stop_event.is_set():
            if self.is_paused():
                wait_sec = 30
            else:
                res = self.poll_once()
                wait_sec = int(res.get("next_interval_sec") or self.config.parked_interval_sec)
                if self.consecutive_errors == 0:
                    renew_wait = self._seconds_until_token_refresh()
                    if renew_wait is not None and 3 < renew_wait < wait_sec:
                        wait_sec = renew_wait

            self._wake_event.clear()
            # 可被 wake() 或 stop() 立即唤醒；等待期间顺手回收超时空闲的 Postgres 连接以保障 Neon 休眠
            deadline = now_ms() + wait_sec * 1000
            ticks = 0
            while not self._stop_event.is_set() and not self._wake_event.is_set():
                ticks += 1
                if ticks % 15 == 0:
                    self.db.close_idle_connections()
                remain = (deadline - now_ms()) / 1000.0
                if remain <= 0:
                    break
                self._wake_event.wait(timeout=min(1.0, remain))
            self.db.close_idle_connections()

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, name="leap-track-poller", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        self._wake_event.set()
        if self._thread is not None:
            self._thread.join(timeout=3.0)
        with self._op_lock:
            try:
                self.processor.flush_runtime_watches()
            except Exception:
                pass
        try:
            self._http_session.close()
        except Exception:
            pass
        self.db.close_idle_connections(max_idle_sec=0.0)

    def clear_live_cache(self) -> None:
        self.processor.clear_samples()
        self.processor.clear_manual_stops()
        with self._geo_lock:
            self._geo_cache.clear()
            self._amap_backfill_attempted.clear()
        self.last_result = {}

    def _get_amap_key(self) -> str:
        """高德 Web 服务 Key：优先页面配置（数据库加密存储），兜底环境变量 AMAP_WEB_KEY。"""
        now_t = time.time()
        if now_t - getattr(self, "_amap_key_checked_at", 0.0) < 30.0:
            return getattr(self, "_amap_key_cache", "")
        key = ""
        try:
            key = (self.db.get_amap_web_key() or "").strip()
        except Exception:
            key = ""
        if not key:
            key = os.getenv("AMAP_WEB_KEY", "").strip()
        self._amap_key_cache = key
        self._amap_key_checked_at = now_t
        return key

    def _resolve_charge_poi(self, lat: float, lon: float) -> Optional[str]:
        """供 TripSegmentProcessor 回调：高德 Key 可用时解析充电地点短名（自带 80m 内存缓存）。"""
        amap_key = self._get_amap_key()
        if not amap_key:
            return None
        return self._query_amap_short_poi(amap_key, lat, lon)

    def _query_amap_short_poi(self, amap_key: str, lat: float, lon: float) -> Optional[str]:
        cached = self._lookup_cached_poi(lat, lon, radius_km=0.08)
        if cached:
            return cached
        try:
            resp = self._http_session.get(
                "https://restapi.amap.com/v3/geocode/regeo",
                params={
                    "key": amap_key,
                    "location": f"{lon:.6f},{lat:.6f}",
                    "extensions": "all",
                },
                timeout=3.2,
            )
            if resp.status_code != 200:
                return None
            body = resp.json()
            if str(body.get("status") or "") != "1":
                return None
            regeo = body.get("regeocode")
            if not isinstance(regeo, dict):
                return None
            short_name = _extract_short_amap_poi(regeo)
            if not short_name:
                return None
            with self._geo_lock:
                self._geo_cache.append((lat, lon, short_name))
                if len(self._geo_cache) > 128:
                    self._geo_cache = self._geo_cache[-128:]
            return short_name
        except Exception:
            return None

    def _backfill_unnamed_trips_amap(self, vin: str, max_trips: int = 5) -> None:
        """若配置了高德 Key，驻车空闲期自动补齐近期尚未命名的全新陌生地点行程（每端点仅尝试一次，零重复消耗）。"""
        amap_key = self._get_amap_key()
        if not amap_key or not vin:
            return
        try:
            self.db.auto_inherit_known_trip_locations(vin=vin)
            recent = self.db.list_trips(vin=vin, limit=max(10, max_trips * 4))
        except Exception:
            return
        patches: List[Dict[str, Any]] = []
        handled = 0
        for row in recent:
            if handled >= max_trips:
                break
            tid = int(row.get("id") or 0)
            if tid <= 0:
                continue
            s_patch: Optional[str] = None
            e_patch: Optional[str] = None
            if not str(row.get("start_location") or "").strip() and row.get("start_lat") is not None and row.get("start_lon") is not None:
                if (tid, "s") not in self._amap_backfill_attempted:
                    self._amap_backfill_attempted.add((tid, "s"))
                    s_patch = self._query_amap_short_poi(amap_key, float(row["start_lat"]), float(row["start_lon"]))
                    handled += 1
            if str(row.get("status") or "") == "completed" and not str(row.get("end_location") or "").strip() and row.get("end_lat") is not None and row.get("end_lon") is not None:
                if (tid, "e") not in self._amap_backfill_attempted:
                    self._amap_backfill_attempted.add((tid, "e"))
                    e_patch = self._query_amap_short_poi(amap_key, float(row["end_lat"]), float(row["end_lon"]))
                    handled += 1
            if s_patch or e_patch:
                patches.append({"trip_id": tid, "start_location": s_patch, "end_location": e_patch, "overwrite": False})
        if patches:
            try:
                self.db.update_trip_locations(vin, patches)
            except Exception:
                pass

    def _lookup_cached_poi(self, lat: float, lon: float, radius_km: float = 0.08) -> Optional[str]:
        with self._geo_lock:
            for c_lat, c_lon, name in reversed(self._geo_cache):
                if haversine_km(lat, lon, c_lat, c_lon) <= radius_km:
                    return name
        return None

    def _maybe_reverse_geocode_sample(
        self,
        sample: TelemetrySample,
        action_name: str,
        trip_id: Optional[Any],
    ) -> None:
        """可选高德 Key 支持：仅在配置了 Key 且坐标跳出 80m 内存缓存时轻量解析短地名（默认不触发外网请求）。"""
        amap_key = self._get_amap_key()
        if not amap_key or sample.lat is None or sample.lon is None:
            return
        cached = self._lookup_cached_poi(sample.lat, sample.lon, radius_km=0.08)
        if cached:
            if trip_id and action_name in ("trip_started", "trip_completed"):
                field = "start_location" if action_name == "trip_started" else "end_location"
                try:
                    self.db.update_trip_locations(sample.vin, [{"trip_id": int(trip_id), field: cached, "overwrite": False}])
                except Exception:
                    pass
            return
        # 行车途中若非起点/终点，跳过中间点高频逆地理编码以节约用户配额；驻车或起终点时解析一次并缓存
        if sample.is_driving and action_name not in ("trip_started", "trip_completed"):
            return
        try:
            resp = self._http_session.get(
                "https://restapi.amap.com/v3/geocode/regeo",
                params={
                    "key": amap_key,
                    "location": f"{sample.lon:.6f},{sample.lat:.6f}",
                    "extensions": "all",
                },
                timeout=3.2,
            )
            if resp.status_code != 200:
                return
            body = resp.json()
            if str(body.get("status") or "") != "1":
                return
            regeo = body.get("regeocode")
            if not isinstance(regeo, dict):
                return
            short_name = _extract_short_amap_poi(regeo)
            if not short_name:
                return
            with self._geo_lock:
                self._geo_cache.append((sample.lat, sample.lon, short_name))
                if len(self._geo_cache) > 128:
                    self._geo_cache = self._geo_cache[-128:]
            if trip_id and action_name in ("trip_started", "trip_completed"):
                field = "start_location" if action_name == "trip_started" else "end_location"
                self.db.update_trip_locations(sample.vin, [{"trip_id": int(trip_id), field: short_name, "overwrite": False}])
        except Exception:
            pass

    def parked_watch_snapshot(self, vin: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """只读返回当前内存中的驻车观察基线（不落库、不触发归档），供 Web 展示实时掉电。"""
        return self.processor.parked_watch_snapshot(vin)

    def live_vehicle_snapshot(self, vin: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """从内存最新采样快照构建实时车况摘要（0 数据库查询、0 零跑接口调用）。"""
        sample = self.processor.latest_sample(vin)
        if sample is None:
            return None
        loc_name: Optional[str] = None
        if sample.lat is not None and sample.lon is not None:
            loc_name = self._lookup_cached_poi(sample.lat, sample.lon, radius_km=0.12)
        tires = (
            sample.lf_pressure_kpa,
            sample.rf_pressure_kpa,
            sample.lr_pressure_kpa,
            sample.rr_pressure_kpa,
        )
        tires_dict = (
            {
                "lf": sample.lf_pressure_kpa,
                "rf": sample.rf_pressure_kpa,
                "lr": sample.lr_pressure_kpa,
                "rr": sample.rr_pressure_kpa,
            }
            if any(x is not None for x in tires)
            else None
        )
        return {
            "ts_ms": sample.ts_ms,
            "received_at_ms": sample.received_at_ms,
            "has_location": sample.lat is not None and sample.lon is not None,
            "lat": round(sample.lat, 6) if sample.lat is not None else None,
            "lon": round(sample.lon, 6) if sample.lon is not None else None,
            "coord_system": sample.coord_system,
            "location_name": loc_name,
            "is_driving": bool(sample.is_driving),
            "gear": sample.gear,
            "speed_kmh": round(sample.speed_kmh, 1) if sample.speed_kmh is not None else None,
            "mileage_km": round(sample.mileage_km, 1) if sample.mileage_km is not None else None,
            "soc": round(sample.soc, 1) if sample.soc is not None else None,
            "fuel_soc": round(sample.fuel_soc, 1) if sample.fuel_soc is not None else None,
            "remaining_range_km": round(sample.remaining_range_km, 0) if sample.remaining_range_km is not None else None,
            "fuel_range_km": round(sample.fuel_range_km, 0) if sample.fuel_range_km is not None else None,
            "combined_range_km": round(sample.combined_range_km, 0) if sample.combined_range_km is not None else None,
            "charge_state": sample.charge_state,
            "is_fast_charge": sample.is_fast_charge,
            "charging_power_kw": round(sample.charging_power_kw, 1) if sample.charging_power_kw is not None else None,
            "charge_remain_min": sample.charge_remain_min,
            "interior_temp_c": sample.interior_temp_c,
            "ac_on": sample.ac_on,
            "ac_target_temp_c": sample.ac_target_temp_c,
            "min_battery_temp_c": sample.min_battery_temp_c,
            "locked": sample.locked,
            "sentry_mode": sample.sentry_mode,
            "open_windows": list(sample.open_windows),
            "open_doors": list(sample.open_doors),
            "tires_kpa": tires_dict,
        }

    def status_snapshot(self) -> Dict[str, Any]:
        return {
            "running": bool(self._thread and self._thread.is_alive()),
            "paused": self.is_paused(),
            "last_poll_ms": self.last_poll_ms,
            "next_interval_sec": self.next_interval_sec,
            "boost_active": self.processor.is_boost_active(),
            "boost_remaining_sec": self.processor.boost_remaining_sec(),
            "last_boost_reason": self._last_boost_reason,
            "consecutive_errors": self.consecutive_errors,
            "last_error": self.last_error,
            "last_error_trace": self.last_error_trace,
            "last_result": self.last_result,
            "waf_probe": self._waf_probe,
            "config": {
                "driving_interval_sec": self.config.driving_interval_sec,
                "standby_interval_sec": self.config.standby_interval_sec,
                "parked_interval_sec": self.config.parked_interval_sec,
                "night_parked_interval_sec": self.config.night_parked_interval_sec,
                "parked_jitter_ratio": self.config.parked_jitter_ratio,
                "boost_duration_sec": self.config.boost_duration_sec,
                "park_finish_sec": self.config.park_finish_sec,
            },
        }
