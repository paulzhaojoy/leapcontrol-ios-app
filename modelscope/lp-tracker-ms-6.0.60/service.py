"""服务编排层（无 FastAPI 框架强耦合依赖，便于直接运行完整行为单元测试）。"""

from __future__ import annotations

import datetime as _dt
import hashlib
import hmac
import json
import logging
import math
import os
import re
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from db import TrackerDatabase
from leap_client import LeapClient, LeapSession
from poller import BackgroundTrackPoller

TRACKER_SERVICE_VERSION = "6.0.60"
TRACKER_SERVICE_VERSION_CODE = 6_000_060
_OFFICIAL_LOG = logging.getLogger("leapauto-official-stats")
_CN_TZ = _dt.timezone(_dt.timedelta(hours=8))
WEB_AUTH_COOKIE_NAME = "lp_tracker_session"
WEB_AUTH_COOKIE_MAX_AGE_SEC = 30 * 24 * 3600


def verify_api_secret(provided: str, expected: str) -> bool:
    if not expected or len(expected.strip()) < 8:
        return False
    if not provided:
        return False
    return hmac.compare_digest(provided.strip(), expected.strip())


def derive_web_session_token(api_secret: str) -> str:
    """从 API_SECRET 单向派生 Web 会话签名令牌（Cookie 不落明文密钥，修改 API_SECRET 自动全局失效）。"""
    cleaned = (api_secret or "").strip()
    if len(cleaned) < 8:
        return ""
    return hmac.new(
        cleaned.encode("utf-8"),
        b"leapauto-web-cookie-session-v1",
        hashlib.sha256,
    ).hexdigest()


def extract_client_ip(xff_header: Optional[str], fallback_host: Optional[str] = "unknown") -> str:
    """提取反向代理网关追加在 X-Forwarded-For 最右侧的真实来源 IP，防止客户端伪造首部绕过限流。"""
    if xff_header:
        parts = [p.strip() for p in xff_header.split(",") if p.strip()]
        if parts:
            return parts[-1][:64]
    clean_host = (fallback_host or "").strip()
    return (clean_host or "unknown")[:64]


class AuthRateLimiter:
    """轻量内存滑动窗口鉴权防爆破限流器（连续失败达阈值触发临时锁定，正确密钥零延迟放行）。"""

    MAX_TRACKED_KEYS = 512

    def __init__(
        self,
        max_failures: int = 5,
        window_sec: float = 60.0,
        lockout_sec: float = 60.0,
    ):
        self.max_failures = max(2, int(max_failures))
        self.window_sec = max(5.0, float(window_sec))
        self.lockout_sec = max(5.0, float(lockout_sec))
        self._lock = threading.Lock()
        self._failures: Dict[str, List[float]] = {}
        self._locked_until: Dict[str, float] = {}

    def _prune(self, now_sec: float) -> None:
        if len(self._failures) + len(self._locked_until) < self.MAX_TRACKED_KEYS:
            return
        cutoff = now_sec - self.window_sec
        for k in list(self._locked_until.keys()):
            if self._locked_until[k] <= now_sec:
                self._locked_until.pop(k, None)
        for k in list(self._failures.keys()):
            recent = [t for t in self._failures[k] if t > cutoff]
            if recent:
                self._failures[k] = recent
            else:
                self._failures.pop(k, None)
        while len(self._failures) >= self.MAX_TRACKED_KEYS:
            oldest_key = next(iter(self._failures))
            self._failures.pop(oldest_key, None)
        while len(self._locked_until) >= self.MAX_TRACKED_KEYS:
            oldest_locked = next(iter(self._locked_until))
            self._locked_until.pop(oldest_locked, None)

    def is_locked(self, client_key: str, now_sec: Optional[float] = None) -> Tuple[bool, int]:
        key = (client_key or "unknown").strip() or "unknown"
        cur = time.monotonic() if now_sec is None else float(now_sec)
        with self._lock:
            until = self._locked_until.get(key, 0.0)
            if until > cur:
                return True, max(1, int(math.ceil(until - cur)))
            if until > 0.0:
                self._locked_until.pop(key, None)
            return False, 0

    def record_failure(self, client_key: str, now_sec: Optional[float] = None) -> Tuple[bool, int]:
        key = (client_key or "unknown").strip() or "unknown"
        cur = time.monotonic() if now_sec is None else float(now_sec)
        with self._lock:
            self._prune(cur)
            until = self._locked_until.get(key, 0.0)
            if until > cur:
                return True, max(1, int(math.ceil(until - cur)))
            cutoff = cur - self.window_sec
            recent = [t for t in self._failures.get(key, []) if t > cutoff]
            recent.append(cur)
            if len(recent) >= self.max_failures:
                lock_until = cur + self.lockout_sec
                self._locked_until[key] = lock_until
                self._failures.pop(key, None)
                return True, max(1, int(math.ceil(self.lockout_sec)))
            self._failures[key] = recent
            return False, 0

    def record_success(self, client_key: str) -> None:
        key = (client_key or "unknown").strip() or "unknown"
        with self._lock:
            self._failures.pop(key, None)


class TrackerService:
    """聚合数据库与采集器的单服务编排容器。"""

    def __init__(
        self,
        db: TrackerDatabase,
        poller: BackgroundTrackPoller,
        api_secret: str,
        client_factory: Optional[Callable[[LeapSession], LeapClient]] = None,
        rate_limiter: Optional[AuthRateLimiter] = None,
        start_official_scheduler: bool = False,
    ):
        self.db = db
        self.poller = poller
        self.api_secret = api_secret.strip()
        self._client_factory = client_factory
        self.rate_limiter = rate_limiter or AuthRateLimiter()
        self._inherit_checked_keys: set[Tuple[int, str]] = set()
        self._official_stop = threading.Event()
        self._official_thread: Optional[threading.Thread] = None
        if start_official_scheduler:
            self.start_official_scheduler()

    def start_official_scheduler(self) -> None:
        """官方云统计后台定时同步：固定北京时间每日 05:00 执行，窗口仍由数据库历史决定（100 天首采 / 31 天增量）。"""
        if self._official_thread is not None and self._official_thread.is_alive():
            return
        self._official_stop.clear()

        def _loop() -> None:
            while not self._official_stop.is_set():
                # 固定每天 05:00 采一次；若休眠/重启导致今天 05:00 那一拍漏采，则启动后补一次，不重复采。
                if not self._official_today_slot_done():
                    try:
                        self.sync_official_stats(days=self.resolve_official_sync_days())
                    except Exception as exc:
                        _OFFICIAL_LOG.warning("官方统计同步跳过: %s: %s", type(exc).__name__, exc)
                target, delay = self._official_next_daily_run()
                _OFFICIAL_LOG.info("官方统计下次自动采集：北京时间 %s", target.strftime("%Y-%m-%d %H:%M"))
                if self._official_stop.wait(timeout=delay):
                    break

        self._official_thread = threading.Thread(target=_loop, name="leap-official-stats", daemon=True)
        self._official_thread.start()

    @staticmethod
    def _official_next_daily_run(now: Optional[_dt.datetime] = None) -> Tuple[_dt.datetime, float]:
        """返回下一个北京时间 05:00 及距离秒数（严格晚于当前时刻）。"""
        cur = now or _dt.datetime.now(_CN_TZ)
        if cur.tzinfo is None:
            cur = cur.replace(tzinfo=_CN_TZ)
        target = cur.replace(hour=5, minute=0, second=0, microsecond=0)
        if target <= cur:
            target += _dt.timedelta(days=1)
        return target, max(1.0, (target - cur).total_seconds())

    def _official_today_slot_done(self) -> bool:
        """今天 05:00 之后是否已有一次成功采集（含手动立即补采），避免休眠唤醒/重启时漏采或重复采。"""
        try:
            session = self.db.load_session()
            vin = (session.selected_vin if session else "") or ""
            if not vin:
                return False
            now = _dt.datetime.now(_CN_TZ)
            slot = now.replace(hour=5, minute=0, second=0, microsecond=0)
            if now < slot:
                return False
            slot_ms = int(slot.timestamp() * 1000)
            logs = self.db.list_official_sync_logs(vin, limit=30)
            return any(
                r.get("status") == "ok" and (r.get("finished_at_ms") or 0) >= slot_ms
                for r in logs
            )
        except Exception as exc:
            _OFFICIAL_LOG.warning("官方统计当日采集状态判定失败: %s", exc)
            return False

    def stop_official_scheduler(self) -> None:
        self._official_stop.set()

    def _build_client(self, session: LeapSession) -> LeapClient:
        if self._client_factory is not None:
            return self._client_factory(session)
        return LeapClient(session=session, on_session_updated=self.db.save_session)

    def probe_direct_egress(self) -> Dict[str, Any]:
        """只读探测：绕过 LEAP_RELAY_URL，直接用魔搭容器出口访问零跑官方网关。"""
        session = self.db.load_session()
        relay_configured = bool(os.environ.get("LEAP_RELAY_URL", "").strip())
        if not session or not session.selected_vin or not session.new_auth:
            return {"available": False, "reason": "no_session", "relay_configured": relay_configured}
        client = self._build_client(session)
        result = client.probe_waf_scope()
        result["relay_configured"] = relay_configured
        probes = result.get("probes") or []
        sq = next((p for p in probes if p.get("name") == "signalQuery"), {})
        result["direct_ok"] = bool(sq.get("http_status") == 200 and not sq.get("aliyun_error_page"))
        return result

    def check_secret(self, provided: Optional[str]) -> bool:
        return verify_api_secret(provided or "", self.api_secret)

    def issue_web_session_token(self) -> str:
        return derive_web_session_token(self.api_secret)

    def check_web_session_token(self, token: Optional[str]) -> bool:
        expected = self.issue_web_session_token()
        if not expected or not token:
            return False
        return hmac.compare_digest(token.strip(), expected)

    def get_status(self) -> Dict[str, Any]:
        session = self.db.load_session()
        vin = session.selected_vin if session else None
        relay_url = os.environ.get("LEAP_RELAY_URL", "").strip()
        if not relay_url and os.environ.get("MAKERS_API_TOKEN", "").strip():
            relay_url = "https://leap-relay-lza0qb0w.edgeone.run/api/relay"
        makers_auto = bool(os.environ.get("MAKERS_API_TOKEN", "").strip()) and relay_url.split("?", 1)[0].lower().endswith(".edgeone.run/api/relay")
        legacy_token = "eo_token=" in relay_url
        return {
            "server_version": TRACKER_SERVICE_VERSION,
            "server_version_code": TRACKER_SERVICE_VERSION_CODE,
            "relay_auth": {
                "mode": "makers_auto" if makers_auto else ("legacy_eo_token" if legacy_token else "plain"),
                "relay_url": relay_url.split("?", 1)[0],
                "auto_renew": makers_auto,
            },
            "session": session.masked_summary() if session else LeapSession().masked_summary(),
            "poller": self.poller.status_snapshot(),
            "live_vehicle": self.poller.live_vehicle_snapshot(vin),
            "storage": self.db.get_stats(vin=vin),
        }

    def import_session(self, raw_auth: str, phone: str = "", vin: str = "") -> Dict[str, Any]:
        with self.poller.operation_lock:
            existing = self.db.load_session() or LeapSession()
            client = self._build_client(existing)
            updated = client.import_raw_auth(raw_text=raw_auth, phone=phone, target_vin=vin)
            self.db.save_session(updated)
            self.poller.consecutive_errors = 0
            self.poller.wake()
            return {"ok": True, "session": updated.masked_summary()}

    def clear_session(self) -> Dict[str, Any]:
        with self.poller.operation_lock:
            self.db.clear_session()
            self.poller.clear_live_cache()
            self._inherit_checked_keys.clear()
            return {"ok": True, "message": "已清空云端零跑会话凭据"}

    def list_trips(
        self,
        vin: Optional[str] = None,
        limit: int = 50,
        before_start_ms: Optional[int] = None,
    ) -> Dict[str, Any]:
        effective_vin = (vin or "").strip()
        if not effective_vin:
            session = self.db.load_session()
            effective_vin = session.selected_vin if session else ""
        trips = self.db.list_trips(vin=effective_vin or None, limit=limit, before_start_ms=before_start_ms)
        # 旧版手动结束的行程库里没有 end_range_km / end_cltc_range_km：用紧随其后的驻车观察基线
        # （即最后一次采样到的表显续航 / CLTC 续航）补齐并写回，让续航达成率立即恢复显示。
        if trips:
            for row in trips:
                if str(row.get("status") or "") != "completed":
                    continue
                if row.get("end_range_km") is not None and row.get("end_cltc_range_km") is not None:
                    continue
                tid = int(row.get("id") or 0)
                end_ms = int(row.get("end_time_ms") or 0)
                if tid <= 0 or end_ms <= 0:
                    continue
                try:
                    watch = self.poller.processor.parked_watch_snapshot(row.get("vin") or effective_vin)
                    if watch and abs(int(watch.get("start_ts_ms") or 0) - end_ms) <= 15 * 60_000:
                        fill = {}
                        cand = watch.get("start_range_km")
                        if row.get("end_range_km") is None and cand is not None and float(cand) > 0:
                            row["end_range_km"] = float(cand)
                            fill["end_range_km"] = float(cand)
                        cand_cltc = watch.get("start_cltc_range_km")
                        if row.get("end_cltc_range_km") is None and cand_cltc is not None and float(cand_cltc) > 0:
                            row["end_cltc_range_km"] = float(cand_cltc)
                            fill["end_cltc_range_km"] = float(cand_cltc)
                        if fill:
                            self.db.complete_trip(trip_id=tid, end_time_ms=end_ms, **fill)
                except Exception:
                    pass
        if before_start_ms is None and trips:
            needs_inherit = False
            pending_keys: List[Tuple[int, str]] = []
            for row in trips:
                tid = int(row.get("id") or 0)
                st = str(row.get("status") or "")
                miss_s = (not str(row.get("start_location") or "").strip()) and row.get("start_lat") is not None and row.get("start_lon") is not None
                miss_e = (st == "completed") and (not str(row.get("end_location") or "").strip()) and row.get("end_lat") is not None and row.get("end_lon") is not None
                if tid > 0 and (miss_s or miss_e):
                    key = (tid, f"{st}:{int(miss_s)}:{int(miss_e)}")
                    if key not in self._inherit_checked_keys:
                        needs_inherit = True
                        pending_keys.append(key)
            if needs_inherit:
                if len(self._inherit_checked_keys) > 512:
                    self._inherit_checked_keys.clear()
                self._inherit_checked_keys.update(pending_keys)
                try:
                    if self.db.auto_inherit_known_trip_locations(vin=effective_vin or None) > 0:
                        trips = self.db.list_trips(vin=effective_vin or None, limit=limit, before_start_ms=before_start_ms)
                except Exception:
                    pass
        return {
            "trips": trips,
            "count": len(trips),
            "live_vehicle": self.poller.live_vehicle_snapshot(effective_vin or None),
        }

    def delete_trip(self, trip_id: int) -> Dict[str, Any]:
        deleted = self.db.delete_trip(trip_id)
        return {"ok": True, "deleted": deleted, "trip_id": trip_id}

    def stop_active_trip(
        self,
        vin: Optional[str] = None,
        end_time_ms: Optional[int] = None,
    ) -> Dict[str, Any]:
        """手动结束当前行程（车机无信号、状态冻结在行驶中时使用）。

        结束时刻默认取最后一个轨迹点的时间，而不是当前服务器时间，避免把地库停车时长
        错误计入行程；同时登记冻结保护，防止车机旧数据立刻触发新行程。
        """
        with self.poller.operation_lock:
            effective_vin = self._resolve_vin(vin)
            trip = self.db.get_active_trip(effective_vin) if effective_vin else None
            if trip is None:
                # 兼容未识别 VIN 但只有一辆车在采集的情况
                latest = self.poller.processor.latest_sample()
                if latest is not None and latest.vin:
                    effective_vin = latest.vin
                    trip = self.db.get_active_trip(effective_vin)
            if trip is None:
                return {"ok": True, "stopped": False, "message": "当前没有进行中的行程"}

            trip_id = int(trip["id"])
            start_ms = int(trip.get("start_time_ms") or 0)
            last_pt = self.db.get_last_point(trip_id)
            last_pt_ts = int(last_pt["ts_ms"]) if last_pt else 0
            fallback_end = int(trip.get("end_time_ms") or start_ms)
            if end_time_ms is None:
                end_ms = last_pt_ts if last_pt_ts >= start_ms else fallback_end
            else:
                end_ms = max(start_ms, int(end_time_ms))
            end_ms = max(end_ms, start_ms)

            sample = self.poller.processor.latest_sample(effective_vin)
            sample_ts = int(sample.ts_ms) if sample else 0
            freeze_ts = sample_ts if 0 < sample_ts <= end_ms + 60_000 else last_pt_ts or start_ms
            freeze_odo = sample.mileage_km if sample else trip.get("end_mileage")

            distance = trip.get("distance_km")
            if distance is None or float(distance) <= 0:
                try:
                    distance = self.db.compute_gps_track_distance_km(trip_id)
                except Exception:
                    distance = 0.0

            # 手动结束时地库可能已无信号，SOC / 经纬度 / 里程都取最后一次采样；
            # 结束表显续航同样取最后一次采样，再依次用末轨迹点与紧随其后的驻车起点兜底。
            end_range = sample.remaining_range_km if sample else None
            if end_range is None and last_pt:
                end_range = last_pt.get("remaining_range_km")
            if end_range is None:
                try:
                    watch = self.poller.processor.parked_watch_snapshot(effective_vin)
                    if watch and abs(int(watch.get("start_ts_ms") or 0) - end_ms) <= 15 * 60_000:
                        end_range = watch.get("start_range_km")
                except Exception:
                    pass
            # 结束 CLTC 续航（3257）与结束表显续航采用完全相同的三级兜底：
            # 当前采样 → 末轨迹点 → 紧随其后的驻车观察起点，避免动态续航模式混淆口径。
            end_cltc = sample.cltc_range_km if sample else None
            if end_cltc is None and last_pt:
                end_cltc = last_pt.get("cltc_range_km")
            if end_cltc is None:
                try:
                    watch = self.poller.processor.parked_watch_snapshot(effective_vin)
                    if watch and abs(int(watch.get("start_ts_ms") or 0) - end_ms) <= 15 * 60_000:
                        end_cltc = watch.get("start_cltc_range_km")
                except Exception:
                    pass

            est_trip_kwh: Optional[float] = None
            start_soc_ref = trip.get("start_soc")
            end_soc_ref = sample.soc if sample else trip.get("end_soc")
            if start_soc_ref is not None and end_soc_ref is not None:
                soc_drop = float(start_soc_ref) - float(end_soc_ref)
                if 0.0 < soc_drop < 100.0:
                    try:
                        from leap_client import estimate_battery_capacity_kwh
                        custom_cap = self.db.get_cached_battery_capacity_kwh(effective_vin)
                        cap = (
                            custom_cap
                            if (custom_cap is not None and 10.0 <= custom_cap <= 200.0)
                            else estimate_battery_capacity_kwh(
                                str(sample.car_type) if sample else "",
                                has_fuel=(sample.fuel_soc is not None) if sample else False,
                            )
                        )
                        est_trip_kwh = round(soc_drop / 100.0 * float(cap), 2)
                    except Exception:
                        pass

            self.db.complete_trip(
                trip_id=trip_id,
                end_time_ms=end_ms,
                end_mileage=sample.mileage_km if sample else trip.get("end_mileage"),
                end_soc=end_soc_ref,
                distance_km=float(distance) if distance is not None else None,
                end_fuel_soc=sample.fuel_soc if sample else trip.get("end_fuel_soc"),
                end_range_km=end_range,
                end_cltc_range_km=end_cltc,
                energy_kwh=est_trip_kwh,
            )
            self.poller.processor.register_manual_stop(
                vin=effective_vin,
                trip_id=trip_id,
                freeze_ts_ms=freeze_ts,
                freeze_mileage_km=freeze_odo,
                freeze_gear=str(sample.gear) if sample else "",
            )
            self.poller.wake()
            return {
                "ok": True,
                "stopped": True,
                "trip_id": trip_id,
                "end_time_ms": end_ms,
                "message": "已手动结束当前行程，云端已按最后已知位置收尾并忽略冻结旧数据",
            }

    def query_tracks(
        self,
        trip_id: Optional[int] = None,
        vin: Optional[str] = None,
        start_ms: Optional[int] = None,
        end_ms: Optional[int] = None,
        pad_ms: int = 60_000,
        after_ts_ms: Optional[int] = None,
    ) -> Dict[str, Any]:
        effective_vin = (vin or "").strip()
        if trip_id is None and not effective_vin:
            session = self.db.load_session()
            effective_vin = session.selected_vin if session else ""
        points = self.db.query_tracks(
            trip_id=trip_id,
            vin=effective_vin or None,
            start_ms=start_ms,
            end_ms=end_ms,
            pad_ms=pad_ms,
            after_ts_ms=after_ts_ms,
        )
        return {
            "points": points,
            "count": len(points),
            "coord_system": points[0]["coord_system"] if points else "GCJ02",
        }

    def query_tracks_overlay(
        self,
        trip_ids: Optional[List[int]] = None,
        max_points: int = 30000,
    ) -> Dict[str, Any]:
        """多次轨迹叠加：纯读魔搭本地 track_points 表，返回精简 [lat, lon, speed_kmh] 并自动降采样。"""
        result = self.db.query_tracks_overlay(trip_ids=trip_ids or [], max_points=max_points)
        result["coord_system"] = "GCJ02"
        return result

    def _resolve_vin(self, vin: Optional[str]) -> str:
        effective_vin = (vin or "").strip()
        if not effective_vin:
            session = self.db.load_session()
            effective_vin = session.selected_vin if session else ""
        return effective_vin

    def get_charge_ledger(self, vin: Optional[str] = None, limit: int = 2000) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            return {"vin": "", "anchor": None, "cycles": [], "pricing": None, "ac_pricing": None}
        return self.db.get_charge_ledger(vin=effective_vin, max_cycles=limit)

    def get_charge_pricing(self, vin: Optional[str] = None) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            return {"vin": "", "pricing": None}
        return self.db.get_charge_pricing(vin=effective_vin)

    def save_charge_pricing(self, vin: Optional[str] = None, pricing: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            raise ValueError("缺少车辆 VIN，且服务端尚未绑定默认车辆")
        return self.db.save_charge_pricing(vin=effective_vin, raw=pricing or {})

    def set_charge_cycle_price(
        self, cycle_ref: int, manual_price: Optional[float], vin: Optional[str] = None
    ) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            raise ValueError("缺少车辆 VIN，且服务端尚未绑定默认车辆")
        return self.db.set_charge_cycle_price(vin=effective_vin, cycle_ref=cycle_ref, manual_price=manual_price)

    def sync_charge_ledger(
        self,
        vin: Optional[str] = None,
        anchor: Optional[Dict[str, Any]] = None,
        cycles: Optional[List[Dict[str, Any]]] = None,
        pricing: Optional[Dict[str, Any]] = None,
        limit: int = 2000,
    ) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            raise ValueError("缺少车辆 VIN，且服务端尚未绑定默认车辆")
        return self.db.sync_charge_ledger(
            vin=effective_vin,
            anchor=anchor,
            cycles=cycles,
            pricing=pricing,
            max_cycles=limit,
        )

    def update_trip_locations(self, vin: Optional[str] = None, items: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        updated = self.db.update_trip_locations(vin=effective_vin, items=items or [])
        if updated > 0:
            self._inherit_checked_keys.clear()
        return {"ok": True, "updated": updated}

    def get_vehicle_profile(self, vin: Optional[str] = None) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            return {"vin": "", "profile": None}
        return {"vin": effective_vin, "profile": self.db.get_vehicle_profile(vin=effective_vin)}

    def sync_vehicle_profile(
        self,
        vin: Optional[str] = None,
        profile: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            raise ValueError("缺少车辆 VIN，且服务端尚未绑定默认车辆")
        return self.db.sync_vehicle_profile(vin=effective_vin, profile=profile)

    def recalc_vehicle_history(
        self,
        vin: Optional[str] = None,
        capacity_kwh: Optional[float] = None,
    ) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            raise ValueError("缺少车辆 VIN，且服务端尚未绑定默认车辆")
        if capacity_kwh is None:
            prof = self.db.get_vehicle_profile(vin=effective_vin) or {}
            capacity_kwh = prof.get("battery_capacity_kwh") if isinstance(prof, dict) else None
        if capacity_kwh is None:
            raise ValueError("尚未设置电池容量，无法重算历史估算值")
        return self.db.recalc_estimated_history(vin=effective_vin, capacity_kwh=capacity_kwh)

    def list_parked_drains(self, vin: Optional[str] = None, limit: int = 100) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            return {"vin": "", "items": [], "count": 0}
        items = self.db.list_parked_drains(vin=effective_vin, limit=limit)
        return {"vin": effective_vin, "items": items, "count": len(items)}

    def get_live_parked_drain(self, vin: Optional[str] = None) -> Dict[str, Any]:
        """只读返回当前驻车观察实时掉电（不落库、不归档），供 Web/App 展示。

        无论是否处于观察态都返回明确的状态与原因（reason），避免前端因 active=false
        而把整块实时卡片隐藏掉；同时附带最新车况摘要便于判断车辆当前状态。
        """
        effective_vin = self._resolve_vin(vin)
        now_server_ms = int(time.time() * 1000)
        base: Dict[str, Any] = {
            "vin": effective_vin,
            "active": False,
            "watch": None,
            "live_vehicle": None,
            "server_ts_ms": now_server_ms,
            "reason": "",
        }
        if not effective_vin:
            base["reason"] = "no_vin"
            return base
        try:
            snapshot_fn = getattr(self.poller, "parked_watch_snapshot", None)
            if snapshot_fn is None:
                base["error"] = "poller.py 未更新：缺少 parked_watch_snapshot"
                return base
            watch = snapshot_fn(effective_vin)
            live = self.poller.live_vehicle_snapshot(effective_vin)
            live_brief = None
            if live:
                live_brief = {
                    "ts_ms": live.get("ts_ms"),
                    "received_at_ms": live.get("received_at_ms"),
                    "soc": live.get("soc"),
                    "remaining_range_km": live.get("remaining_range_km"),
                    "mileage_km": live.get("mileage_km"),
                    "min_battery_temp_c": live.get("min_battery_temp_c"),
                    "is_driving": live.get("is_driving"),
                    "charge_state": live.get("charge_state"),
                    "sentry_mode": live.get("sentry_mode"),
                    "locked": live.get("locked"),
                    "speed_kmh": live.get("speed_kmh"),
                }
            reason = ""
            if watch is None:
                if live_brief is None:
                    reason = "no_sample"
                elif live_brief.get("is_driving"):
                    reason = "driving"
                else:
                    chg = live_brief.get("charge_state")
                    if chg == 1:
                        reason = "charging"
                    elif chg == 2:
                        reason = "charged"
                    elif chg == 4:
                        reason = "scheduled"
                    elif chg == 6:
                        reason = "discharging"
                    else:
                        reason = "waiting_watch"
            return {
                "vin": effective_vin,
                "active": watch is not None,
                "watch": watch,
                "live_vehicle": live_brief,
                "server_ts_ms": now_server_ms,
                "reason": reason,
            }
        except Exception as exc:
            base["error"] = f"{type(exc).__name__}: {exc}"
            base["server_ts_ms"] = int(time.time() * 1000)
            return base

    def list_health_snapshots(self, vin: Optional[str] = None, limit: int = 90) -> Dict[str, Any]:
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            return {"vin": "", "items": [], "count": 0}
        items = self.db.list_health_snapshots(vin=effective_vin, limit=limit)
        return {"vin": effective_vin, "items": items, "count": len(items)}

    def query_energy_composition(
        self,
        begin_time: int,
        end_time: int,
        vin: Optional[str] = None,
    ) -> Dict[str, Any]:
        with self.poller.operation_lock:
            session = self.db.load_session()
            if not session or not session.old_auth:
                raise ValueError("服务端尚未导入有效零跑凭据")
            client = self._build_client(session)
            return client.query_energy_composition(begin_time=begin_time, end_time=end_time, vin=vin)

    def backfill_trip_energy_composition(
        self,
        vin: Optional[str] = None,
        limit: int = 20,
    ) -> Dict[str, Any]:
        from poller import backfill_pending_trip_energy

        with self.poller.operation_lock:
            session = self.db.load_session()
            if not session or not session.old_auth:
                return {"ok": True, "checked": 0, "settled": 0}
            target_vin = (vin or session.selected_vin or "").strip()
            if not target_vin:
                return {"ok": True, "checked": 0, "settled": 0}
            client = self._build_client(session)
            stats = backfill_pending_trip_energy(
                client=client,
                db=self.db,
                vin=target_vin,
                max_items=max(1, min(int(limit), 40)),
                min_retry_gap_ms=10_000,
            )
            return {"ok": True, **stats}

    @staticmethod
    def _amap_regeo(amap_key: str, lat: float, lon: float) -> Dict[str, Any]:
        """调用高德逆地理编码，返回原始 regeocode 与短地名。"""
        import requests
        from poller import _extract_short_amap_poi

        resp = requests.get(
            "https://restapi.amap.com/v3/geocode/regeo",
            params={"key": amap_key, "location": f"{lon:.6f},{lat:.6f}", "extensions": "all"},
            timeout=5.0,
        )
        body = resp.json()
        if str(body.get("status") or "") != "1":
            return {"ok": False, "error": str(body.get("info") or "高德接口返回失败")}
        regeo = body.get("regeocode") or {}
        return {
            "ok": True,
            "address": str(regeo.get("formatted_address") or ""),
            "short": _extract_short_amap_poi(regeo) or "",
        }

    def get_amap_key(self) -> Dict[str, Any]:
        key = self.db.get_amap_web_key()
        source = "page"
        if not key:
            key = os.getenv("AMAP_WEB_KEY", "").strip()
            source = "env" if key else "none"
        return {
            "configured": bool(key),
            "source": source,
            "masked": (key[:6] + "****" + key[-4:]) if key else "",
        }

    def set_amap_key(self, key: Optional[str]) -> Dict[str, Any]:
        result = self.db.set_amap_web_key(key)
        self.poller._amap_key_cache = ""
        self.poller._amap_key_checked_at = 0.0
        return result

    def test_amap_key(self, key: Optional[str] = None) -> Dict[str, Any]:
        use_key = (key or "").strip() or self.db.get_amap_web_key() or os.getenv("AMAP_WEB_KEY", "").strip()
        if not use_key:
            return {"ok": False, "error": "请先填写高德 Web 服务 Key"}
        try:
            return self._amap_regeo(use_key, 31.989914, 118.720686)
        except Exception as exc:
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    def backfill_amap_locations(self, vin: Optional[str] = None, limit: int = 50) -> Dict[str, Any]:
        """把已存充电记录中「经度,纬度」格式的地点回填为高德短地名。"""
        key = self.db.get_amap_web_key() or os.getenv("AMAP_WEB_KEY", "").strip()
        if not key:
            raise ValueError("请先在页面配置高德 Web 服务 Key")
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            return {"ok": True, "checked": 0, "filled": 0}
        ledger = self.db.get_charge_ledger(effective_vin, max_cycles=max(1, min(int(limit), 200)))
        coord_re = re.compile(r"^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$")
        patches: List[Dict[str, Any]] = []
        checked = 0
        for c in ledger.get("cycles", []):
            ext = c.get("ext") or {}
            text = str(ext.get("location_text") or "").strip()
            if not coord_re.fullmatch(text):
                continue
            checked += 1
            lon_s, lat_s = text.split(",")
            try:
                result = self._amap_regeo(key, float(lat_s), float(lon_s))
            except Exception:
                continue
            addr = result.get("short") or result.get("address")
            if result.get("ok") and addr:
                patches.append({
                    "start_time_ms": c["start_time_ms"],
                    "energy_kwh": c.get("energy_kwh"),
                    "ext": {"location_text": addr},
                })
        if patches:
            self.db.sync_charge_ledger(vin=effective_vin, cycles=patches)
        return {"ok": True, "checked": checked, "filled": len(patches)}

    # ---------- 官方云日/周/月统计与官方充电记录 ----------

    @staticmethod
    def _official_today_cn() -> str:
        return _dt.datetime.now(_CN_TZ).date().isoformat()

    @staticmethod
    def _official_day_bounds(day: str) -> Tuple[int, int]:
        d = _dt.date.fromisoformat(day)
        start = int(_dt.datetime(d.year, d.month, d.day, tzinfo=_CN_TZ).timestamp() * 1000)
        return start, start + 86_400_000 - 1

    @staticmethod
    def _official_period_keys(day: str) -> Tuple[str, str]:
        d = _dt.date.fromisoformat(day)
        iso = d.isocalendar()
        return f"{iso.year}-W{iso.week:02d}", day[:7]

    def _recompute_official_period_stats(self, vin: str) -> int:
        """从官方完整日表重算最近 12 个 ISO 周与自然月汇总并落库。"""
        rows = [r for r in self.db.list_official_daily_stats(vin) if str(r.get("day_key") or "") < self._official_today_cn()]
        if not rows:
            return 0
        groups: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
        for r in rows:
            day = str(r["day_key"])
            wk, mo = self._official_period_keys(day)
            groups.setdefault(("week", wk), []).append(r)
            groups.setdefault(("month", mo), []).append(r)
        # 仅保留最近 12 周与最近 6 个月
        week_keys = sorted({k[1] for k in groups if k[0] == "week"})[-12:]
        month_keys = sorted({k[1] for k in groups if k[0] == "month"})[-6:]
        out: List[Dict[str, Any]] = []
        for (ptype, key), items in groups.items():
            if ptype == "week" and key not in week_keys:
                continue
            if ptype == "month" and key not in month_keys:
                continue
            items = sorted(items, key=lambda x: str(x["day_key"]))
            km = sum(float(x["mileage_km"] or 0) for x in items)
            drive = sum(float(x["drive_ec"] or 0) for x in items if x.get("drive_ec") is not None)
            ac = sum(float(x["ac_ec"] or 0) for x in items if x.get("ac_ec") is not None)
            other = sum(float(x["other_ec"] or 0) for x in items if x.get("other_ec") is not None)
            has_ec = all(x.get("drive_ec") is not None for x in items)
            kwh = round(drive + ac + other, 2) if has_ec else sum(float(x["energy_kwh"] or 0) for x in items)
            out.append({
                "period_type": ptype,
                "period_key": key,
                "start_day": str(items[0]["day_key"]),
                "end_day": str(items[-1]["day_key"]),
                "mileage_km": round(km, 2),
                "energy_kwh": round(kwh, 2),
                "drive_ec": round(drive, 2) if has_ec else None,
                "ac_ec": round(ac, 2) if has_ec else None,
                "other_ec": round(other, 2) if has_ec else None,
                "avg_kwh_per_100km": round(kwh / km * 100, 1) if km > 0 and kwh > 0 else None,
                "days_count": len(items),
            })
        return self.db.upsert_official_period_stats(vin, out)

    def resolve_official_sync_days(self, vin: Optional[str] = None) -> int:
        """按数据库持久化状态决定采集窗口：100 天历史已回填则 31 天增量，否则 100 天首采。

        状态来自 official_daily_stats 的最早完整日，不依赖进程内存，因此重启或重新部署后
        不会再次把首采当成第一次而重复 100 天全量补采。
        """
        try:
            session = self.db.load_session()
            target_vin = (vin or (session.selected_vin if session else None) or "").strip()
            if target_vin:
                earliest = self.db.earliest_official_daily_day(target_vin)
                if earliest:
                    cutoff = (_dt.date.fromisoformat(self._official_today_cn()) - _dt.timedelta(days=91)).isoformat()
                    if str(earliest)[:10] <= cutoff:
                        return 31
        except Exception as exc:
            _OFFICIAL_LOG.warning("官方统计窗口判定失败，按首次 100 天回填: %s", exc)
        return 100

    def sync_official_stats(self, vin: Optional[str] = None, days: Optional[int] = None) -> Dict[str, Any]:
        """补采官方完整日统计与官方充电记录，并与魔搭充电账本对账；今天永不入库。

        days 为空时自动按数据库历史决定 100 天首采或 31 天增量；显式传 days 可强制窗口。
        """
        requested_days = days if days is not None else self.resolve_official_sync_days(vin)
        safe_days = max(1, min(int(requested_days or 31), 100))
        today = self._official_today_cn()
        today_d = _dt.date.fromisoformat(today)
        end_day = (today_d - _dt.timedelta(days=1)).isoformat()
        start_day = (today_d - _dt.timedelta(days=safe_days)).isoformat()
        start_ms, _ = self._official_day_bounds(start_day)
        _, today_start_ms = self._official_day_bounds(today)
        begin_ms, end_ms = start_ms, today_start_ms - 1
        started_ms = int(time.time() * 1000)
        ec_cutoff = (today_d - _dt.timedelta(days=31)).isoformat()
        ec_budget = 40

        with self.poller.operation_lock:
            session = self.db.load_session()
            if not session or not session.selected_vin:
                raise ValueError("服务端尚未导入有效零跑凭据")
            target_vin = (vin or session.selected_vin or "").strip()
            if not target_vin:
                raise ValueError("尚未选择车辆 VIN")
            client = self.poller._build_client(session)

            try:
                daily_resp = client.query_official_daily_range(begin_ms, end_ms, vin=target_vin)
                existing = {
                    str(r["day_key"]): r
                    for r in self.db.list_official_daily_stats(target_vin, start_day, end_day)
                }
                recent_days = {
                    (_dt.date.fromisoformat(end_day) - _dt.timedelta(days=i)).isoformat()
                    for i in range(2)
                }
                daily_rows: List[Dict[str, Any]] = []
                for row in daily_resp.get("rows") or []:
                    day = str(row.get("day") or "")[:10]
                    if day >= today or not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
                        continue
                    prev = existing.get(day) or {}
                    day_start, day_end = self._official_day_bounds(day)
                    drive = ac = other = None
                    ec_source = ""
                    prev_ts = int(prev.get("updated_at_ms") or 0)
                    ec_cooled = not prev_ts or started_ms - prev_ts >= 7 * 86_400_000
                    need_ec = day in recent_days or (
                        day >= ec_cutoff and prev.get("drive_ec") is None and ec_cooled and ec_budget > 0
                    )
                    if need_ec:
                        ec_budget -= 1
                        try:
                            ec = client.query_energy_composition(
                                begin_time=day_start // 1000,
                                end_time=day_end // 1000 + 1,
                                vin=target_vin,
                            )
                            code = str(ec.get("result") if ec.get("result") is not None else (ec.get("code") or ""))
                            if code in ("0", "200") and any(
                                ec.get(k) is not None for k in ("driver_ec", "ac_ec", "other_ec")
                            ):
                                drive = round(max(0.0, float(ec.get("driver_ec") or 0.0)), 2)
                                ac = round(max(0.0, float(ec.get("ac_ec") or 0.0)), 2)
                                other = round(max(0.0, float(ec.get("other_ec") or 0.0)), 2)
                                ec_source = "getLastweekEC"
                        except Exception:
                            drive = ac = other = None
                    else:
                        drive = prev.get("drive_ec")
                        ac = prev.get("ac_ec")
                        other = prev.get("other_ec")
                        ec_source = str(prev.get("ec_source") or "")
                    if drive is None:
                        drive = prev.get("drive_ec")
                        ac = prev.get("ac_ec")
                        other = prev.get("other_ec")
                        ec_source = str(prev.get("ec_source") or "")
                    ec_sum = (
                        round(float(drive or 0) + float(ac or 0) + float(other or 0), 2)
                        if drive is not None and ac is not None and other is not None
                        else None
                    )
                    kwh = ec_sum if ec_sum else row.get("energy_kwh")
                    if kwh is None and prev.get("energy_kwh") is not None:
                        kwh = prev.get("energy_kwh")
                    daily_rows.append({
                        "day_key": day,
                        "mileage_km": row.get("mileage_km") if row.get("mileage_km") is not None else prev.get("mileage_km"),
                        "energy_kwh": kwh,
                        "drive_ec": drive,
                        "ac_ec": ac,
                        "other_ec": other,
                        "mileage_source": "mileage/energy/detail",
                        "ec_source": ec_source,
                    })
                days_synced = self.db.upsert_official_daily_stats(target_vin, daily_rows)

                # 官方累计快照：总里程/总能耗/交付天数来自 mileage/energy/detail，排名与增程油耗各一次只读 GET
                lifetime_sources: List[str] = []
                lifetime_errors: List[str] = []
                rank_resp: Dict[str, Any] = {}
                fuel_resp: Dict[str, Any] = {}
                if daily_resp.get("total_mileage_km") is not None or daily_resp.get("total_energy_kwh") is not None:
                    lifetime_sources.append("mileage/energy/detail")
                try:
                    rank_resp = client.query_energy_rank(vin=target_vin)
                    if rank_resp.get("rank_percentile") is not None:
                        lifetime_sources.append("getLastNweeks100kmECAndRank")
                except Exception as exc:
                    lifetime_errors.append(f"rank:{type(exc).__name__}")
                try:
                    fuel_resp = client.query_fuel_average(vin=target_vin)
                    if fuel_resp.get("fuel_average") is not None:
                        lifetime_sources.append("getPlugInLastNweeks100kmEC")
                except Exception as exc:
                    lifetime_errors.append(f"fuel:{type(exc).__name__}")
                lifetime_row = {
                    "day_key": today,
                    "total_km": daily_resp.get("total_mileage_km"),
                    "total_kwh": daily_resp.get("total_energy_kwh"),
                    "delivery_days": daily_resp.get("delivery_days"),
                    "rank_percentile": rank_resp.get("rank_percentile"),
                    "rank_efficiency": rank_resp.get("rank_efficiency"),
                    "fuel_average": fuel_resp.get("fuel_average"),
                    "sources_json": json.dumps({"sources": lifetime_sources, "errors": lifetime_errors}, ensure_ascii=False),
                    "updated_at_ms": int(time.time() * 1000),
                }
                lifetime_synced = 0
                if any(lifetime_row[k] is not None for k in (
                    "total_km", "total_kwh", "delivery_days", "rank_percentile", "rank_efficiency", "fuel_average"
                )):
                    lifetime_synced = self.db.upsert_official_lifetime_stats(target_vin, [lifetime_row])

                charge_start = (today_d - _dt.timedelta(days=90)).isoformat()
                charge_resp = client.query_official_charges(charge_start, today, vin=target_vin)
                ledger = self.db.get_charge_ledger(target_vin, max_cycles=2000)
                cycles = [c for c in (ledger.get("cycles") or []) if isinstance(c, dict)]
                charge_rows: List[Dict[str, Any]] = []
                for c in charge_resp.get("rows") or []:
                    s_ms = int(c["start_time_ms"])
                    e_ms = int(c["end_time_ms"])
                    best = None
                    best_overlap = 0
                    for cyc in cycles:
                        cs = cyc.get("start_time_ms") or 0
                        ce = cyc.get("end_time_ms") or 0
                        overlap = min(e_ms, int(ce)) - max(s_ms, int(cs))
                        if overlap > best_overlap and overlap >= 60_000:
                            best_overlap = overlap
                            best = cyc
                    ledger_kwh = None
                    delta = None
                    soc_s = soc_e = None
                    if best is not None:
                        ledger_kwh = best.get("energy_kwh")
                        if c.get("energy_kwh") is not None and ledger_kwh is not None:
                            delta = round(float(c["energy_kwh"]) - float(ledger_kwh), 3)
                        ext = best.get("ext") or {}
                        if isinstance(ext, dict):
                            soc_s = ext.get("soc_start") or ext.get("start_soc")
                            soc_e = ext.get("soc_end") or ext.get("end_soc")
                        soc_s = soc_s if soc_s is not None else best.get("start_soc")
                        soc_e = soc_e if soc_e is not None else best.get("end_soc")
                    charge_rows.append({
                        **c,
                        "matched_ledger_energy_kwh": ledger_kwh,
                        "delta_kwh": delta,
                        "matched": 1 if best is not None else 0,
                        "soc_start": soc_s,
                        "soc_end": soc_e,
                        "raw_keys_json": json.dumps(c.get("raw_keys") or [], ensure_ascii=False),
                    })
                charges_synced = self.db.upsert_official_charges(target_vin, charge_rows)
                self._recompute_official_period_stats(target_vin)
                result = {
                    "ok": True,
                    "vin": target_vin,
                    "start_day": start_day,
                    "end_day": end_day,
                    "charge_start_day": charge_start,
                    "today_excluded": today,
                    "window_days": safe_days,
                    "days_synced": days_synced,
                    "charges_synced": charges_synced,
                    "lifetime_synced": lifetime_synced,
                    "lifetime": lifetime_row,
                    "official_charge_fields": charge_resp.get("data_keys") or [],
                    "official_charge_diagnostics": charge_resp.get("diagnostics") or [],
                    "daily_data_keys": daily_resp.get("data_keys") or [],
                    "finished_at_ms": int(time.time() * 1000),
                }
                self.db.add_official_sync_log(
                    vin=target_vin, status="ok", started_at_ms=started_ms,
                    days_synced=days_synced, charges_synced=charges_synced,
                    finished_at_ms=result["finished_at_ms"],
                )
                return result
            except Exception as exc:
                err = f"{type(exc).__name__}: {exc}"
                self.db.add_official_sync_log(
                    vin=target_vin, status="error", started_at_ms=started_ms, error=err
                )
                raise

    def get_official_stats(self, vin: Optional[str] = None) -> Dict[str, Any]:
        """读取官方完整日统计（今天永不呈现）、周/月汇总与同步状态。"""
        today = self._official_today_cn()
        today_d = _dt.date.fromisoformat(today)
        monday = today_d - _dt.timedelta(days=today_d.weekday())
        yesterday_d = today_d - _dt.timedelta(days=1)
        yesterday = yesterday_d.isoformat()
        # 周一（或本周尚无完整日）时 monday == today > yesterday，start 必须收敛到昨天，
        # 保证任何快捷区间的起始日都不晚于结束日。
        this_week_start = min(monday, yesterday_d)
        periods = {
            "thisWeek": {
                "label": "本周一 ~ 昨天" if monday <= yesterday_d else "昨天（本周尚无完整日）",
                "start": this_week_start.isoformat(),
                "end": yesterday,
            },
            "lastWeek": {
                "label": "上周一 ~ 上周日",
                "start": (monday - _dt.timedelta(days=7)).isoformat(),
                "end": (monday - _dt.timedelta(days=1)).isoformat(),
            },
            "lastMonth": {
                "label": "上月整月",
                "start": (today_d.replace(day=1) - _dt.timedelta(days=1)).replace(day=1).isoformat(),
                "end": (today_d.replace(day=1) - _dt.timedelta(days=1)).isoformat(),
            },
            "recent30": {
                "label": "近 30 天 ~ 昨天",
                "start": (today_d - _dt.timedelta(days=30)).isoformat(),
                "end": (today_d - _dt.timedelta(days=1)).isoformat(),
            },
            "recent60": {
                "label": "近 60 天 ~ 昨天",
                "start": (today_d - _dt.timedelta(days=60)).isoformat(),
                "end": (today_d - _dt.timedelta(days=1)).isoformat(),
            },
            "recent90": {
                "label": "近 90 天 ~ 昨天",
                "start": (today_d - _dt.timedelta(days=90)).isoformat(),
                "end": (today_d - _dt.timedelta(days=1)).isoformat(),
            },
        }
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            return {
                "vin": "", "today": today, "periods": periods, "daily": [],
                "period_stats": [], "sync_logs": [], "last_sync_at_ms": 0, "summary": None,
                "sources": [
                    "mileage/energy/detail", "getLastweekEC", "charge/daily/detail/page",
                    "getLastNweeks100kmECAndRank", "getPlugInLastNweeks100kmEC",
                ],
            }
        raw_daily = self.db.list_official_daily_stats(effective_vin, end_day=yesterday)
        daily = []
        for r in raw_daily:
            day = str(r["day_key"])
            if day >= today:
                continue
            drive, ac, other = r.get("drive_ec"), r.get("ac_ec"), r.get("other_ec")
            has_ec = drive is not None and ac is not None and other is not None
            kwh = round(float(drive or 0) + float(ac or 0) + float(other or 0), 2) if has_ec else r.get("energy_kwh")
            km = r.get("mileage_km")
            daily.append({
                "day": day,
                "mileage_km": round(float(km), 2) if km is not None else None,
                "energy_kwh": round(float(kwh), 2) if kwh is not None else None,
                "drive_ec": drive, "ac_ec": ac, "other_ec": other,
                "eff_kwh_per_100km": round(float(kwh) / float(km) * 100, 1) if kwh and km and float(km) > 0 else None,
                "status": "ok" if (km is not None and kwh is not None) else "partial",
                "mileage_source": r.get("mileage_source") or "",
                "ec_source": r.get("ec_source") or "",
                "updated_at_ms": r.get("updated_at_ms"),
            })
        logs = self.db.list_official_sync_logs(effective_vin, limit=8)
        last_ok = next((x for x in logs if x.get("status") == "ok"), None)
        raw_summary = self.db.get_latest_official_lifetime_stats(effective_vin) or {}
        summary = {
            "total_km": raw_summary.get("total_km"),
            "total_kwh": raw_summary.get("total_kwh"),
            "delivery_days": raw_summary.get("delivery_days"),
            "rank_percentile": raw_summary.get("rank_percentile"),
            "rank_efficiency": raw_summary.get("rank_efficiency"),
            "fuel_average": raw_summary.get("fuel_average"),
            "day_key": raw_summary.get("day_key"),
            "updated_at_ms": raw_summary.get("updated_at_ms"),
            "sources_json": raw_summary.get("sources_json") or "{}",
        } if raw_summary else None
        return {
            "vin": effective_vin,
            "today": today,
            "periods": periods,
            "daily": daily,
            "period_stats": self.db.list_official_period_stats(effective_vin, limit=60),
            "sync_logs": logs,
            "last_sync_at_ms": (last_ok or {}).get("finished_at_ms") or 0,
            "summary": summary,
            "sources": [
                "mileage/energy/detail", "getLastweekEC", "charge/daily/detail/page",
                "getLastNweeks100kmECAndRank", "getPlugInLastNweeks100kmEC",
            ],
        }

    def probe_official_charges(self, vin: Optional[str] = None) -> Dict[str, Any]:
        """诊断官方充电记录接口参数格式（只读，仅手动调用）。"""
        with self.poller.operation_lock:
            session = self.db.load_session()
            if not session or not session.selected_vin:
                raise ValueError("服务端尚未导入有效零跑凭据")
            target_vin = (vin or session.selected_vin or "").strip()
            today = self._official_today_cn()
            start = (_dt.date.fromisoformat(today) - _dt.timedelta(days=90)).isoformat()
            client = self.poller._build_client(session)
            resp = client.query_official_charges(start, today, vin=target_vin, probe=True)
            return {
                "ok": True,
                "start_day": start,
                "end_day": today,
                "count": len(resp.get("rows") or []),
                "rows": resp.get("rows") or [],
                "data_keys": resp.get("data_keys") or [],
                "diagnostics": resp.get("diagnostics") or [],
            }

    def get_official_charges(
        self, vin: Optional[str] = None, start_day: Optional[str] = None,
        end_day: Optional[str] = None, limit: int = 200,
    ) -> Dict[str, Any]:
        """读取官方充电记录与魔搭账本对账结果（官方无充电站名称/地址，不含地点字段）。"""
        effective_vin = self._resolve_vin(vin)
        if not effective_vin:
            return {"vin": "", "items": [], "count": 0}
        start_ms = self._official_day_bounds(start_day)[0] if start_day else None
        end_ms = self._official_day_bounds(end_day)[1] if end_day else None
        rows = self.db.list_official_charges(effective_vin, start_ms=start_ms, end_ms=end_ms, limit=limit)
        items = []
        for r in rows:
            items.append({
                "charge_id": r.get("charge_id"),
                "start_time_ms": r.get("start_time_ms"),
                "end_time_ms": r.get("end_time_ms"),
                "charge_type": r.get("charge_type"),
                "energy_kwh": r.get("energy_kwh"),
                "matched_ledger_energy_kwh": r.get("matched_ledger_energy_kwh"),
                "delta_kwh": r.get("delta_kwh"),
                "matched": bool(r.get("matched")),
                "soc_start": r.get("soc_start"),
                "soc_end": r.get("soc_end"),
                "raw_keys": json.loads(r.get("raw_keys_json") or "[]"),
                "updated_at_ms": r.get("updated_at_ms"),
                "source": "official",
            })
        source = "official" if items else "ledger_fallback"
        note = ""
        if not items:
            # 零跑官方充电记录接口当前对该车辆返回空（code=0, total=0），
            # 用魔搭本地充电账本兜底展示，并明确标注来源，待官方接口恢复后自动切回。
            ledger = self.db.get_charge_ledger(effective_vin, max_cycles=max(1, min(int(limit), 500)))
            for c in (ledger.get("cycles") or []):
                if not isinstance(c, dict):
                    continue
                s_ms = c.get("start_time_ms")
                e_ms = c.get("end_time_ms")
                if not s_ms or not e_ms:
                    continue
                kwh = c.get("energy_kwh")
                ext = c.get("ext") or {}
                items.append({
                    "charge_id": f"ledger-{int(s_ms)}-{int(e_ms)}",
                    "start_time_ms": int(s_ms),
                    "end_time_ms": int(e_ms),
                    "charge_type": "QUICK" if c.get("is_fast_charge") else "SLOW",
                    "energy_kwh": kwh,
                    "matched_ledger_energy_kwh": kwh,
                    "delta_kwh": 0.0,
                    "matched": True,
                    "soc_start": (ext.get("soc_start") if isinstance(ext, dict) else None) or c.get("start_soc"),
                    "soc_end": (ext.get("soc_end") if isinstance(ext, dict) else None) or c.get("end_soc"),
                    "source": "local_ledger",
                    "raw_keys": [],
                })
            note = "零跑官方充电记录接口近 90 天窗口返回空（请求成功、total=0），以下为魔搭本地充电账本记录；官方接口恢复后自动切回并对账。"
        pending: List[Dict[str, Any]] = []
        if source == "official" and items:
            # 零跑官方充电记录按日归档：当天结束的充电要等官方次日归档后才出现在官方列表里，
            # 「立即补采」只能重放官方现有记录，无法提前拿到。这里把本地账本里尚未匹配到官方
            # 记录的充电单独列出并标注「待官方归档」，避免误以为漏采；官方归档后自动并入 items。
            official_spans = [
                (int(it["start_time_ms"]), int(it["end_time_ms"]))
                for it in items
                if it.get("start_time_ms") and it.get("end_time_ms")
            ]
            ledger = self.db.get_charge_ledger(effective_vin, max_cycles=500)
            for c in (ledger.get("cycles") or []):
                if not isinstance(c, dict):
                    continue
                cs, ce = c.get("start_time_ms"), c.get("end_time_ms")
                if not cs or not ce:
                    continue
                cs_i, ce_i = int(cs), int(ce)
                if start_ms is not None and ce_i < start_ms:
                    continue
                if end_ms is not None and cs_i > end_ms:
                    continue
                if any(min(ce_i, oe) - max(cs_i, os_) >= 60_000 for os_, oe in official_spans):
                    continue
                ext = c.get("ext") if isinstance(c.get("ext"), dict) else {}
                pending.append({
                    "charge_id": f"ledger-pending-{cs_i}-{ce_i}",
                    "start_time_ms": cs_i,
                    "end_time_ms": ce_i,
                    "charge_type": "QUICK" if c.get("is_fast_charge") else "SLOW",
                    "energy_kwh": c.get("energy_kwh"),
                    "matched_ledger_energy_kwh": c.get("energy_kwh"),
                    "delta_kwh": None,
                    "matched": False,
                    "soc_start": ext.get("soc_start") or ext.get("start_soc") or c.get("start_soc"),
                    "soc_end": ext.get("soc_end") or ext.get("end_soc") or c.get("end_soc"),
                    "raw_keys": [],
                    "updated_at_ms": c.get("updated_at_ms"),
                    "source": "local_ledger_pending",
                    "pending_official": True,
                })
            pending.sort(key=lambda x: int(x["start_time_ms"]), reverse=True)
        return {
            "vin": effective_vin,
            "items": items,
            "count": len(items),
            "source": source,
            "note": note,
            "pending": pending,
            "pending_count": len(pending),
        }
