"""零跑官方云接口只读采集客户端（严格对齐本项目 Crypto.kt / LeapmotorApi.kt / SignalTable.kt）。

本模块仅执行只读车况与车辆元数据查询，严禁发送任何远程控车或短信指令。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import math
import os
import random
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone, timedelta
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import urlparse

import requests
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import padding

# EdgeOne Makers 大陆默认域名预览鉴权：永久 API Token 可随时签发新的 eo_token，无需人工续期
MAKERS_PAGES_API_URL = "https://pages-api.cloud.tencent.com/v1"
DEFAULT_EDGEONE_RELAY_URL = "https://leap-relay-lza0qb0w.edgeone.run/api/relay"


class _RelayResponse:
    """与 requests.Response 最小兼容的转发响应包装（仅供 _request_json 内部消费）。"""

    def __init__(self, status_code: int, text: str, headers: Dict[str, Any]):
        self.status_code = status_code
        self.text = text
        self.headers = headers

    def json(self) -> Any:
        return json.loads(self.text)


APP_USER_HOST = "https://appuser.leapmotor.cn"
GLOBAL_HOST = "https://app-gw-global-master.leapmotor.com"
DRIVING_RECORD_HOST = "https://appgateway.leapmotor.com"
LAST_WEEK_EC_PATH = "/carownerservice/v3/api/drivingrecord/getLastweekEC"

DEFAULT_APP_VERSION = "1.23.05"
DEFAULT_SUB_VERSION = "3.24.5-1"
# 车况查询与 App 端 getState 完全对齐的请求指纹（App 端 v0.1.37 实测可用）
TELEMETRY_APP_VERSION = "1.22.98"
TELEMETRY_APP_SUB_VERSION = "3.21.3-2"

DEFAULT_PUBLIC_KEY = (
    "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDHUIQKhkwNqJFTZPe98mC1lmpbY9r/"
    "+7PEWZg8ebqYXT3sumKRaQ0zcoTx42x0iybmCRXy4CcZrgGAbwKzwqwNw0rFquJ6c7mg"
    "QA6k3lZU3p96qBlzK7DSkoFR6mO9pjcd2hlJ8wH+IwI5b8IWWZhwVN/4cM7npG0S0zeRn3soEwIDAQAB"
)

ACCESS_REFRESH_LEEWAY_MS = 10 * 60 * 1000
OLD_REFRESH_LEEWAY_MS = 60 * 1000
BACKUP_TOKEN_REFRESH_SEC = 45 * 60

DRIVING_GEARS = {"D", "DRIVE", "前进", "D挡", "3", "R", "REVERSE", "倒车", "R挡", "1"}
CN_TZ = timezone(timedelta(hours=8))


class LeapApiError(Exception):
    """零跑云接口异常（错误信息禁止携带 Token 或坐标）。"""

    def __init__(self, message: str, http_status: Optional[int] = None, stage: str = "api"):
        super().__init__(message)
        self.http_status = http_status
        self.stage = stage


def now_ms() -> int:
    return int(time.time() * 1000)


def random_device_id() -> str:
    return uuid.uuid4().hex


def random_nonce() -> str:
    return str(random.randint(10_000, 10_009_999))


def md5_short(text: str) -> str:
    return hashlib.md5(text.encode("utf-8")).hexdigest()[8:24]


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def hmac_sha256_hex(key: bytes, text: str) -> str:
    return hmac.new(key, text.encode("utf-8"), hashlib.sha256).hexdigest()


def base64url_decode(data: str) -> bytes:
    cleaned = data.strip()
    pad = (-len(cleaned)) % 4
    return base64.urlsafe_b64decode(cleaned + ("=" * pad))


def rsa_encrypt_phone(phone: str, public_key_b64: str = DEFAULT_PUBLIC_KEY) -> str:
    der = base64.b64decode(public_key_b64.replace("\n", ""))
    pub_key = serialization.load_der_public_key(der)
    encrypted = pub_key.encrypt(phone.encode("utf-8"), padding.PKCS1v15())
    return base64.urlsafe_b64encode(encrypted).decode("ascii").rstrip("=")


def derive_sign_key(access_token: str, r2: str, r3: str) -> bytes:
    parts = access_token.split(".")
    if len(parts) != 3:
        raise ValueError("accessToken 不是三段式 JWT")
    token_tail = base64url_decode(parts[2])
    r2_bytes = base64.b64decode(r2)
    r3_bytes = base64.b64decode(r3)
    length = min(len(token_tail), len(r2_bytes), len(r3_bytes))
    return bytes(token_tail[i] ^ r2_bytes[i] ^ r3_bytes[i] for i in range(length))


def jwt_expiry_ms(token: str) -> int:
    parts = token.split(".")
    if len(parts) != 3:
        return 0
    try:
        payload = json.loads(base64url_decode(parts[1]).decode("utf-8"))
        exp = int(payload.get("exp") or 0)
        return exp * 1000 if exp > 0 else 0
    except Exception:
        return 0


def jwt_device_id(token: str) -> Optional[str]:
    parts = token.split(".")
    if len(parts) != 3:
        return None
    try:
        payload = json.loads(base64url_decode(parts[1]).decode("utf-8"))
        user_name = str(payload.get("user_name") or "")
        match = re.search(r"deviceId:([a-zA-Z0-9_-]+)", user_name)
        return match.group(1) if match else None
    except Exception:
        return None


def sort_and_concat_values(*maps: Dict[str, Optional[str]]) -> str:
    merged: Dict[str, str] = {}
    for mapping in maps:
        for k, v in mapping.items():
            if v is not None:
                merged[k] = str(v)
    return "".join(merged[k] for k in sorted(merged.keys()))


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    earth_radius_km = 6371.0088
    lat1_rad = math.radians(lat1)
    lat2_rad = math.radians(lat2)
    delta_lat = math.radians(lat2 - lat1)
    delta_lon = math.radians(lon2 - lon1)
    a = (
        math.sin(delta_lat / 2) ** 2
        + math.cos(lat1_rad) * math.cos(lat2_rad) * math.sin(delta_lon / 2) ** 2
    )
    return 2.0 * earth_radius_km * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def resolve_timestamp_ms(value: Any, fallback_ms: int) -> int:
    if value is None:
        return fallback_ms
    text = str(value).strip()
    if not text:
        return fallback_ms
    try:
        numeric = int(float(text))
        if 946_684_800_000 <= numeric <= 4_102_444_800_000:
            return numeric
        if 946_684_800 <= numeric <= 4_102_444_800:
            return numeric * 1000
    except ValueError:
        pass
    for pattern in ("%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
        try:
            dt = datetime.strptime(text, pattern).replace(tzinfo=CN_TZ)
            return int(dt.timestamp() * 1000)
        except ValueError:
            continue
    return fallback_ms


def _to_float(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        v = float(value)
        return v if math.isfinite(v) else None
    text = str(value).strip().removesuffix("km/h").removesuffix("%").strip()
    if not text:
        return None
    try:
        v = float(text)
        return v if math.isfinite(v) else None
    except ValueError:
        return None


def _to_int(value: Any) -> Optional[int]:
    f = _to_float(value)
    return int(round(f)) if f is not None else None


def _first_valid_soc(signal_map: Dict[str, Any], *keys: str) -> Optional[float]:
    for key in keys:
        if key not in signal_map:
            continue
        val = _to_float(signal_map.get(key))
        if val is not None and 0.0 <= val <= 100.0:
            return val
    return None


def _to_bool_flag(value: Any) -> Optional[bool]:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return int(value) != 0
    text = str(value).strip().lower()
    if text in ("true", "1", "yes", "on"):
        return True
    if text in ("false", "0", "no", "off"):
        return False
    num = _to_float(text)
    if num is not None:
        return int(round(num)) != 0
    return None


def _electrical_power_kw(voltage_raw: Any, current_raw: Any) -> Optional[float]:
    def _elec_val(val: Any, unit: str) -> Optional[float]:
        if val is None or isinstance(val, bool):
            return None
        if isinstance(val, (int, float)):
            v = float(val)
            return v if math.isfinite(v) else None
        txt = str(val).strip().removesuffix(unit).removesuffix(unit.lower()).strip()
        return _to_float(txt)

    voltage = _elec_val(voltage_raw, "V")
    current = _elec_val(current_raw, "A")
    if voltage is None or current is None:
        return None
    power = abs(voltage * current) / 1000.0
    return power if math.isfinite(power) else None


def estimate_battery_capacity_kwh(car_type: str = "", has_fuel: bool = False) -> float:
    """按零跑官方车型标称动力电池容量估算（仅用于主账号同步官方度数前的临时 ΔSOC 估算兜底）。"""
    t = (car_type or "").strip().upper()
    is_reev = has_fuel or ("增程" in t) or ("REV" in t) or ("EREV" in t)
    if "C16" in t:
        return 28.4 if is_reev else 67.7
    if "C10" in t:
        return 28.4 if is_reev else 69.9
    if "C11" in t:
        return 43.7 if is_reev else 78.5
    if "C01" in t:
        return 43.7 if is_reev else 78.5
    if "T03" in t:
        return 41.3
    if "A10" in t:
        # A10 505 系列官方标称 53 kWh（403 系列为 39.8 kWh，可由车辆档案 battery_capacity_kwh 覆盖）
        return 53.0
    if "B10" in t:
        return 28.4 if is_reev else 54.5
    if "S01" in t:
        return 35.6
    return 28.4 if is_reev else 67.7


def _parse_sentry_mode(value: Any) -> Optional[bool]:
    """严格对齐 WidgetSentryMapper.state：仅接受 0/1 或 true/false，拒绝 2/255 等 CAN 未初始化哨兵值。"""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        if float(value) == 0.0:
            return False
        if float(value) == 1.0:
            return True
        return None
    if isinstance(value, str):
        txt = value.strip().lower()
        if txt in ("0", "false"):
            return False
        if txt in ("1", "true"):
            return True
    return None


def _parse_tire_pressure_kpa(value: Any) -> Optional[float]:
    """将已验证四轮胎压信号（2646/2653/2660/2667）统一归一化为 kPa（有效物理范围 80~450 kPa）。"""
    if value is None or isinstance(value, bool):
        return None
    txt = str(value).strip()
    if not txt or txt == "--":
        return None
    lower = txt.lower().replace("kpa", "").replace("bar", "").strip()
    num = _to_float(lower)
    if num is None:
        return None
    if 0.5 <= num <= 10.0:
        num = num * 100.0
    if 80.0 <= num <= 450.0:
        return round(num, 1)
    return None


def _parse_battery_temp_c(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    txt = str(value).strip().replace("°C", "").replace("℃", "").replace("C", "").strip()
    num = _to_float(txt)
    if num is not None and -50.0 <= num <= 85.0:
        return round(num, 1)
    return None


def _parse_battery_voltage_v(value: Any) -> Optional[float]:
    """解析已验证动力电池包总端电压（1177 / batteryVoltage），过滤 0V 下电静默与 CAN 未初始化极值。"""
    if value is None or isinstance(value, bool):
        return None
    txt = str(value).strip()
    if not txt or txt == "--":
        return None
    txt = txt.removesuffix("V").removesuffix("v").strip()
    num = _to_float(txt)
    if num is not None and 80.0 <= num <= 1200.0:
        return round(num, 1)
    return None


def _parse_battery_current_a(value: Any) -> Optional[float]:
    """解析已验证动力电池充放电实时电流（1178 / batteryCurrent，保留正负方向：正=放电驱动，负=动能回收/充电）。"""
    if value is None or isinstance(value, bool):
        return None
    txt = str(value).strip()
    if not txt or txt == "--":
        return None
    txt = txt.removesuffix("A").removesuffix("a").strip()
    num = _to_float(txt)
    if num is not None and -1200.0 <= num <= 1200.0:
        return round(num, 1)
    return None


def _parse_cabin_temp_c(value: Any) -> Optional[float]:
    """解析已验证座舱内实测温度（1349 / interiorTemp，兼容老款 T03 minSingleTemp）。"""
    if value is None or isinstance(value, bool):
        return None
    txt = str(value).strip()
    if not txt or txt == "--":
        return None
    txt = txt.replace("°C", "").replace("℃", "").replace("C", "").strip()
    num = _to_float(txt)
    if num is not None and -45.0 <= num <= 85.0:
        return round(num, 1)
    return None


def _parse_battery_thermal_active(value: Any) -> Optional[bool]:
    """严格对齐 BatteryPreheatState.fromRaw（1186 / batteryThermalRequest：4=加热运行中，0=未激活）。"""
    if value is None or isinstance(value, bool):
        return None
    txt = str(value).strip()
    if txt in ("4", "4.0"):
        return True
    if txt in ("0", "0.0"):
        return False
    return None


def _parse_range_km(value: Any, allow_zero: bool = False) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    txt = str(value).strip()
    if not txt or txt == "--":
        return None
    txt = re.sub(r"(?i)km$|k$", "", txt).strip()
    num = _to_float(txt)
    if num is None or not (0.0 <= num <= 2500.0):
        return None
    if num == 0.0 and not allow_zero:
        return None
    return round(num, 1)


def _resolve_ranges_km(
    signal_map: Dict[str, Any],
    car_type: str,
    soc: Optional[float],
    fuel_soc: Optional[float],
) -> Tuple[Optional[float], Optional[float], Optional[float]]:
    """严格对齐 VehicleStatusMapper：根据 3262(rangeMode) 与车型解析纯电、燃油、综合剩余续航（km）。"""
    allow_zero_elec = soc is not None and soc <= 0.0
    raw_mode = signal_map.get("3262") if signal_map.get("3262") is not None else signal_map.get("rangeMode")
    mode_txt = str(raw_mode).strip() if raw_mode is not None else ""
    if mode_txt in ("0", "0.0"):
        mode_norm = "0"
    elif mode_txt in ("1", "1.0"):
        mode_norm = "1"
    else:
        mode_norm = ""

    def _first_km(keys: Tuple[str, ...], allow_zero: bool = False) -> Optional[float]:
        for k in keys:
            if k in signal_map and signal_map.get(k) is not None:
                v = _parse_range_km(signal_map.get(k), allow_zero=allow_zero)
                if v is not None:
                    return v
        return None

    def _group_km(std_keys: Tuple[str, ...], dyn_keys: Tuple[str, ...], allow_zero: bool = False) -> Optional[float]:
        if mode_norm == "0":
            return _first_km(std_keys, allow_zero=allow_zero)
        if mode_norm == "1":
            return _first_km(dyn_keys, allow_zero=allow_zero)
        if any(k in signal_map for k in dyn_keys):
            v = _first_km(dyn_keys, allow_zero=allow_zero)
            if v is not None:
                return v
        if any(k in signal_map for k in std_keys):
            return _first_km(std_keys, allow_zero=allow_zero)
        return None

    modern_keys = (
        "3256", "3257", "3258", "3259", "3260", "3261",
        "electricRangeStandard", "maxRange", "expectedMileage",
        "fuelRangeStandard", "fuelRangeDynamic",
        "combinedRangeStandard", "combinedRangeDynamic",
    )
    ct_lower = (car_type or "").lower()
    if "t03" in ct_lower:
        elec_km = _first_km(("3260", "expectedMileage"), allow_zero=allow_zero_elec)
    elif "c11" in ct_lower and not any(k in signal_map for k in modern_keys):
        elec_km = _first_km(("2188", "liveRemainingRange"), allow_zero=allow_zero_elec)
    else:
        elec_km = _group_km(
            ("3257", "electricRangeStandard", "maxRange"),
            ("3260", "expectedMileage"),
            allow_zero=allow_zero_elec,
        )
        if elec_km is None:
            elec_km = _first_km(("2188", "liveRemainingRange"), allow_zero=allow_zero_elec)

    comb_km = _group_km(
        ("3258", "combinedRangeStandard"),
        ("3261", "combinedRangeDynamic"),
        allow_zero=False,
    )
    fuel_km: Optional[float] = None
    if fuel_soc is None or fuel_soc > 0.0:
        fuel_km = _group_km(
            ("3256", "fuelRangeStandard"),
            ("3259", "fuelRangeDynamic"),
            allow_zero=False,
        )
        if fuel_km is None and comb_km is not None and elec_km is not None and comb_km >= elec_km:
            diff = round(comb_km - elec_km, 1)
            if diff > 0.0 and (fuel_soc is not None and fuel_soc > 0.0):
                fuel_km = diff
    return elec_km, fuel_km, comb_km


def _parse_charge_remain_min(value: Any) -> Optional[int]:
    """对齐 ChargeStatus.remainingMinutes（1200 / chargeRemainTime），返回有效正整数分钟。"""
    if value is None or isinstance(value, bool):
        return None
    txt = str(value).strip()
    if not txt or txt == "--":
        return None
    if txt.startswith("约"):
        txt = txt[1:].strip()
    m_hr = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(?:小时|时|h|hr)\s*(?:(\d+(?:\.\d+)?)\s*(?:分钟|分|m|min)?)?", txt, re.I)
    if m_hr:
        h_val = _to_float(m_hr.group(1))
        m_val = _to_float(m_hr.group(2)) if m_hr.group(2) else 0.0
        if h_val is None or m_val is None or m_val >= 60.0:
            return None
        mins = int(round(h_val * 60.0 + m_val))
    else:
        cleaned = re.sub(r"(?:分钟|分|min|m)$", "", txt, flags=re.I).strip()
        f_val = _to_float(cleaned)
        if f_val is None:
            return None
        mins = int(round(f_val))
    return mins if 1 <= mins <= 6000 else None


def _parse_strict_binary_state(
    value: Any,
    true_tokens: Tuple[str, ...] = ("1", "true", "on", "open", "opened", "opening", "locked", "lock", "开启", "打开"),
    false_tokens: Tuple[str, ...] = ("0", "false", "off", "closed", "close", "unlocked", "unlock", "关闭"),
) -> Optional[bool]:
    """仅接受明确 0/1 布尔语义，拒绝 2/255 等 CAN 未初始化哨兵值。"""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        f = float(value)
        if f == 0.0:
            return False
        if f == 1.0:
            return True
        return None
    if isinstance(value, str):
        t = value.strip().lower()
        if t in false_tokens or t == "0.0":
            return False
        if t in true_tokens or t == "1.0":
            return True
    return None


def _parse_ac_target_temp_c(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    txt = str(value).strip()
    if not txt or txt == "--":
        return None
    txt = txt.replace("°C", "").replace("℃", "").replace("C", "").strip()
    num = _to_float(txt)
    if num is not None and 14.0 <= num <= 36.0:
        return round(num, 1)
    return None


def _parse_open_windows(signal_map: Dict[str, Any], car_type: str) -> Tuple[str, ...]:
    """对齐 WidgetStatusMapper.openWindowLabels：检测四门车窗未关列表（T03 除外）。"""
    if "t03" in (car_type or "").lower():
        return ()
    specs = (
        ("左前", ("1693", "driverWindowStatus"), "leftFrontWindowPercent"),
        ("右前", ("1694", "rightFrontWindowStatus"), "rightFrontWindowPercent"),
        ("左后", ("1695", "leftRearWindowStatus"), "leftRearWindowPercent"),
        ("右后", ("1696", "rightRearWindowStatus"), "rightRearWindowPercent"),
    )
    opened: List[str] = []
    for label, status_keys, pct_key in specs:
        pct_raw = signal_map.get(pct_key)
        pct_num = _to_float(str(pct_raw).replace("%", "").strip()) if pct_raw is not None and not isinstance(pct_raw, bool) else None
        if pct_num is not None and 0.0 < pct_num <= 100.0:
            opened.append(label)
            continue
        for sk in status_keys:
            if sk in signal_map and signal_map.get(sk) is not None:
                st = _parse_strict_binary_state(
                    signal_map.get(sk),
                    true_tokens=("1", "true", "open", "opened", "opening"),
                    false_tokens=("0", "false", "closed", "close"),
                )
                if st is True:
                    opened.append(label)
                break
    return tuple(opened)


def _parse_open_doors(signal_map: Dict[str, Any]) -> Tuple[str, ...]:
    """对齐 MainActivity & TrunkStateMapper：检测四门、后备箱(1281)、前备箱(1282/1276)未关列表。"""
    specs = (
        ("主驾门", ("1277", "lbcmDriverDoorStatus")),
        ("副驾门", ("1278", "rbcmDriverDoorStatus")),
        ("左后门", ("1279", "lbcmLeftRearDoorStatus")),
        ("右后门", ("1280", "rbcmRightRearDoorStatus")),
        ("后备箱", ("1281", "bbcmBackDoorStatus")),
        ("前备箱", ("1282", "hoodStatus", "1276", "fbcmHoodStatus", "frunkStatus")),
    )
    opened: List[str] = []
    for label, keys in specs:
        for k in keys:
            if k in signal_map and signal_map.get(k) is not None:
                st = _parse_strict_binary_state(
                    signal_map.get(k),
                    true_tokens=("1", "true", "open", "opened", "opening", "打开", "开启"),
                    false_tokens=("0", "false", "closed", "close", "关闭"),
                )
                if st is True:
                    opened.append(label)
                break
    return tuple(opened)


@dataclass
class OldAuth:
    account_id: str
    token: str
    refresh_token: str = ""
    token_expired: str = "21600"
    token_obtained_at: int = 0

    def expires_at_ms(self) -> int:
        try:
            sec = int(self.token_expired)
            if sec > 0 and self.token_obtained_at > 0:
                return self.token_obtained_at + sec * 1000
        except (TypeError, ValueError):
            pass
        return 0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "accountId": self.account_id,
            "token": self.token,
            "refreshToken": self.refresh_token,
            "tokenExpired": self.token_expired,
            "tokenObtainedAt": self.token_obtained_at,
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "OldAuth":
        return cls(
            account_id=str(data.get("accountId") or ""),
            token=str(data.get("token") or ""),
            refresh_token=str(data.get("refreshToken") or ""),
            token_expired=str(data.get("tokenExpired") or "21600"),
            token_obtained_at=int(data.get("tokenObtainedAt") or 0),
        )


@dataclass
class NewAuth:
    account_id: str
    access_token: str
    refresh_token: str
    sign_key_b64: str
    access_token_expires_at: int = 0

    def sign_key(self) -> bytes:
        return base64.b64decode(self.sign_key_b64)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "accountId": self.account_id,
            "accessToken": self.access_token,
            "refreshToken": self.refresh_token,
            "signKeyBase64": self.sign_key_b64,
            "accessTokenExpiresAt": self.access_token_expires_at,
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "NewAuth":
        return cls(
            account_id=str(data.get("accountId") or ""),
            access_token=str(data.get("accessToken") or ""),
            refresh_token=str(data.get("refreshToken") or ""),
            sign_key_b64=str(data.get("signKeyBase64") or ""),
            access_token_expires_at=int(data.get("accessTokenExpiresAt") or 0),
        )


@dataclass
class RouteData:
    app_region: str = ""
    app_center: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {"appRegion": self.app_region, "appCenter": self.app_center}

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "RouteData":
        return cls(
            app_region=str(data.get("appRegion") or ""),
            app_center=str(data.get("appCenter") or ""),
        )


@dataclass
class LeapSession:
    device_id: str = field(default_factory=random_device_id)
    phone: str = ""
    old_auth: Optional[OldAuth] = None
    new_auth: Optional[NewAuth] = None
    backup_new_auth: Optional[NewAuth] = None
    last_token_refresh_ms: int = 0
    selected_vin: str = ""
    selected_car_type: str = ""
    selected_nickname: str = ""
    route: Optional[RouteData] = None
    app_version: str = DEFAULT_APP_VERSION
    sub_version: str = DEFAULT_SUB_VERSION
    vehicles: List[Dict[str, str]] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "deviceId": self.device_id,
            "phone": self.phone,
            "oldAuth": self.old_auth.to_dict() if self.old_auth else None,
            "newAuth": self.new_auth.to_dict() if self.new_auth else None,
            "backupNewAuth": self.backup_new_auth.to_dict() if self.backup_new_auth else None,
            "lastTokenRefreshMs": self.last_token_refresh_ms,
            "selectedVin": self.selected_vin,
            "selectedCarType": self.selected_car_type,
            "selectedNickname": self.selected_nickname,
            "route": self.route.to_dict() if self.route else None,
            "appVersion": self.app_version,
            "subVersion": self.sub_version,
            "vehicles": self.vehicles,
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "LeapSession":
        old_raw = data.get("oldAuth")
        new_raw = data.get("newAuth")
        backup_raw = data.get("backupNewAuth")
        route_raw = data.get("route")
        return cls(
            device_id=str(data.get("deviceId") or random_device_id()),
            phone=str(data.get("phone") or ""),
            old_auth=OldAuth.from_dict(old_raw) if isinstance(old_raw, dict) else None,
            new_auth=NewAuth.from_dict(new_raw) if isinstance(new_raw, dict) else None,
            backup_new_auth=NewAuth.from_dict(backup_raw) if isinstance(backup_raw, dict) else None,
            last_token_refresh_ms=int(data.get("lastTokenRefreshMs") or 0),
            selected_vin=str(data.get("selectedVin") or ""),
            selected_car_type=str(data.get("selectedCarType") or ""),
            selected_nickname=str(data.get("selectedNickname") or ""),
            route=RouteData.from_dict(route_raw) if isinstance(route_raw, dict) else None,
            app_version=DEFAULT_APP_VERSION if str(data.get("appVersion") or "") in ("", "1.23.00") else str(data.get("appVersion")),
            sub_version=str(data.get("subVersion") or DEFAULT_SUB_VERSION),
            vehicles=list(data.get("vehicles") or []),
        )

    def masked_summary(self) -> Dict[str, Any]:
        """返回完全脱敏的会话摘要（绝不包含手机号、Token 或完整 VIN）。"""
        vin_masked = (
            f"{self.selected_vin[:4]}****{self.selected_vin[-4:]}"
            if len(self.selected_vin) >= 8
            else ("已设置" if self.selected_vin else "未绑定")
        )
        return {
            "logged_in": bool(self.new_auth and self.new_auth.access_token),
            "vin_masked": vin_masked,
            "car_type": self.selected_car_type,
            "nickname": self.selected_nickname,
            "has_route": bool(self.route and self.route.app_region),
            "access_token_expires_at_ms": self.new_auth.access_token_expires_at if self.new_auth else 0,
            "vehicle_count": len(self.vehicles),
            "auto_renew": {
                "has_refresh_token": bool(self.new_auth and self.new_auth.refresh_token),
                "has_backup": bool(self.backup_new_auth and self.backup_new_auth.access_token),
                "last_refresh_at_ms": self.last_token_refresh_ms,
            },
        }


@dataclass
class TelemetrySample:
    vin: str
    ts_ms: int
    received_at_ms: int
    lat: Optional[float]
    lon: Optional[float]
    coord_system: str
    speed_kmh: Optional[float]
    mileage_km: Optional[float]
    soc: Optional[float]
    gear: str
    vehicle_state: Optional[int]
    is_driving: bool
    fuel_soc: Optional[float] = None
    charge_state: Optional[int] = None
    is_fast_charge: Optional[bool] = None
    car_type: str = ""
    sentry_mode: Optional[bool] = None
    lf_pressure_kpa: Optional[float] = None
    rf_pressure_kpa: Optional[float] = None
    lr_pressure_kpa: Optional[float] = None
    rr_pressure_kpa: Optional[float] = None
    min_battery_temp_c: Optional[float] = None
    charging_power_kw: Optional[float] = None
    battery_voltage_v: Optional[float] = None
    battery_current_a: Optional[float] = None
    interior_temp_c: Optional[float] = None
    battery_thermal_active: Optional[bool] = None
    remaining_range_km: Optional[float] = None
    cltc_range_km: Optional[float] = None
    dynamic_range_km: Optional[float] = None
    fuel_range_km: Optional[float] = None
    combined_range_km: Optional[float] = None
    charge_remain_min: Optional[int] = None
    locked: Optional[bool] = None
    ac_on: Optional[bool] = None
    ac_target_temp_c: Optional[float] = None
    open_windows: Tuple[str, ...] = ()
    open_doors: Tuple[str, ...] = ()


def _find_object(root: Any, predicate: Callable[[Dict[str, Any]], bool]) -> Optional[Dict[str, Any]]:
    if isinstance(root, dict):
        if predicate(root):
            return root
        for val in root.values():
            found = _find_object(val, predicate)
            if found is not None:
                return found
    elif isinstance(root, list):
        for item in root:
            found = _find_object(item, predicate)
            if found is not None:
                return found
    return None


def _collect_objects(root: Any, predicate: Callable[[Dict[str, Any]], bool]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            if predicate(node):
                out.append(node)
            for val in node.values():
                walk(val)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(root)
    return out


def _is_legacy_named_signal_map(obj: Dict[str, Any]) -> bool:
    keys = (
        "soc",
        "preciseSoc",
        "chargeState",
        "totalMileage",
        "electricRangeStandard",
        "expectedMileage",
        "longitude",
        "latitude",
    )
    return sum(1 for k in keys if k in obj and obj[k] is not None) >= 2


def extract_signal_map(resp: Dict[str, Any]) -> Dict[str, Any]:
    holder = _find_object(resp, lambda d: isinstance(d.get("signalMap"), dict))
    if holder is not None:
        return holder["signalMap"]
    data = resp.get("data")
    if isinstance(data, dict) and isinstance(data.get("signalMap"), dict):
        return data["signalMap"]
    if isinstance(resp.get("signalMap"), dict):
        return resp["signalMap"]
    legacy = _find_object(resp, _is_legacy_named_signal_map)
    return legacy if legacy is not None else {}


def parse_telemetry(
    raw_resp: Dict[str, Any],
    vin: str,
    car_type: str = "",
    received_at_ms: Optional[int] = None,
) -> TelemetrySample:
    recv_ms = received_at_ms if received_at_ms is not None else now_ms()
    signal_map = extract_signal_map(raw_resp)
    if not signal_map:
        raise LeapApiError("车况响应中缺少 signalMap", stage="signal_query")

    is_legacy_t03 = "t03" in car_type.lower()
    if is_legacy_t03:
        raw_lon = signal_map.get("longitude")
        raw_lat = signal_map.get("latitude")
        raw_ts = signal_map.get("collectTime") or signal_map.get("sts")
    else:
        raw_lon = signal_map.get("2")
        raw_lat = signal_map.get("3")
        raw_ts = signal_map.get("sts")

    lat = _to_float(raw_lat)
    lon = _to_float(raw_lon)
    if (
        lat is None
        or lon is None
        or not (-90.0 <= lat <= 90.0)
        or not (-180.0 <= lon <= 180.0)
        or (lat == 0.0 and lon == 0.0)
    ):
        lat, lon = None, None

    ts_ms = resolve_timestamp_ms(raw_ts, recv_ms)
    if ts_ms > recv_ms + 60_000:
        ts_ms = recv_ms

    speed_kmh = _to_float(signal_map.get("1319") if "1319" in signal_map else signal_map.get("speed"))
    mileage_km = _to_float(signal_map.get("1318") if "1318" in signal_map else signal_map.get("totalMileage"))
    soc = _first_valid_soc(signal_map, "100003", "preciseSoc", "1204", "soc")
    raw_gear = signal_map.get("1010") if signal_map.get("1010") is not None else signal_map.get("gearStatus")
    gear = str(raw_gear).strip().upper() if raw_gear is not None else ""
    vehicle_state = _to_int(
        signal_map.get("1944") if signal_map.get("1944") is not None else signal_map.get("vehicleState")
    )
    fuel_soc = _first_valid_soc(signal_map, "3235", "fuelSoc")

    charge_state = _to_int(
        signal_map.get("1149") if signal_map.get("1149") is not None else signal_map.get("chargeState")
    )
    dc_fast = _to_bool_flag(
        signal_map.get("1197") if signal_map.get("1197") is not None else signal_map.get("dcInputFastCharge")
    )
    ac_slow = _to_bool_flag(
        signal_map.get("47") if signal_map.get("47") is not None else signal_map.get("acInputSlowCharge")
    )
    power_kw = _electrical_power_kw(
        signal_map.get("1177") if signal_map.get("1177") is not None else signal_map.get("batteryVoltage"),
        signal_map.get("1178") if signal_map.get("1178") is not None else signal_map.get("batteryCurrent"),
    )
    is_fast_charge: Optional[bool]
    if dc_fast is True:
        is_fast_charge = True
    elif ac_slow is True and not (power_kw is not None and power_kw >= 18.0):
        is_fast_charge = False
    elif power_kw is not None and power_kw >= 18.0:
        is_fast_charge = True
    elif power_kw is not None and 0.8 <= power_kw < 18.0 and charge_state in (1, 2):
        is_fast_charge = False
    else:
        is_fast_charge = None

    sentry_mode = _parse_sentry_mode(
        signal_map.get("3636") if signal_map.get("3636") is not None else signal_map.get("sentryMode")
    )
    lf_pressure_kpa = _parse_tire_pressure_kpa(
        signal_map.get("2646") if signal_map.get("2646") is not None else signal_map.get("leftFrontTirePressure")
    )
    rf_pressure_kpa = _parse_tire_pressure_kpa(
        signal_map.get("2653") if signal_map.get("2653") is not None else signal_map.get("rightFrontTirePressure")
    )
    lr_pressure_kpa = _parse_tire_pressure_kpa(
        signal_map.get("2660") if signal_map.get("2660") is not None else signal_map.get("leftRearTirePressure")
    )
    rr_pressure_kpa = _parse_tire_pressure_kpa(
        signal_map.get("2667") if signal_map.get("2667") is not None else signal_map.get("rightRearTirePressure")
    )
    min_battery_temp_c = _parse_battery_temp_c(
        signal_map.get("1182") if signal_map.get("1182") is not None else signal_map.get("minBatteryTemp")
    )
    raw_voltage = signal_map.get("1177") if signal_map.get("1177") is not None else signal_map.get("batteryVoltage")
    raw_current = signal_map.get("1178") if signal_map.get("1178") is not None else signal_map.get("batteryCurrent")
    battery_voltage_v = _parse_battery_voltage_v(raw_voltage)
    battery_current_a = _parse_battery_current_a(raw_current)
    raw_interior = (
        signal_map.get("1349")
        if signal_map.get("1349") is not None
        else (
            signal_map.get("interiorTemp")
            if signal_map.get("interiorTemp") is not None
            else signal_map.get("minSingleTemp")
        )
    )
    interior_temp_c = _parse_cabin_temp_c(raw_interior)
    battery_thermal_active = _parse_battery_thermal_active(
        signal_map.get("1186") if signal_map.get("1186") is not None else signal_map.get("batteryThermalRequest")
    )
    remaining_range_km, fuel_range_km, combined_range_km = _resolve_ranges_km(
        signal_map, car_type=car_type, soc=soc, fuel_soc=fuel_soc
    )
    dynamic_range_km = None
    for _k in ("3260", "expectedMileage"):
        if _k in signal_map and signal_map.get(_k) is not None:
            dynamic_range_km = _parse_range_km(
                signal_map.get(_k), allow_zero=(soc is not None and soc <= 0.0)
            )
            if dynamic_range_km is not None:
                break
    if dynamic_range_km is None:
        dynamic_range_km = remaining_range_km
    cltc_range_km = None
    for _k in ("3257", "electricRangeStandard", "maxRange"):
        if _k in signal_map and signal_map.get(_k) is not None:
            cltc_range_km = _parse_range_km(
                signal_map.get(_k), allow_zero=(soc is not None and soc <= 0.0)
            )
            if cltc_range_km is not None:
                break
    charge_remain_min = _parse_charge_remain_min(
        signal_map.get("1200") if signal_map.get("1200") is not None else signal_map.get("chargeRemainTime")
    )
    locked = _parse_strict_binary_state(
        signal_map.get("1298") if signal_map.get("1298") is not None else signal_map.get("driverDoorLockStatus"),
        true_tokens=("1", "true", "locked", "lock"),
        false_tokens=("0", "false", "unlocked", "unlock"),
    )
    ac_on = _parse_strict_binary_state(
        signal_map.get("1938") if signal_map.get("1938") is not None else signal_map.get("acSwitch"),
        true_tokens=("1", "true", "on"),
        false_tokens=("0", "false", "off"),
    )
    ac_target_temp_c = _parse_ac_target_temp_c(
        signal_map.get("2183") if signal_map.get("2183") is not None else signal_map.get("acSetting")
    )
    open_windows = _parse_open_windows(signal_map, car_type=car_type)
    open_doors = _parse_open_doors(signal_map)

    has_positive_speed = speed_kmh is not None and speed_kmh > 0.0
    in_driving_gear = gear in DRIVING_GEARS
    is_driving = has_positive_speed or in_driving_gear

    return TelemetrySample(
        vin=vin,
        ts_ms=ts_ms,
        received_at_ms=recv_ms,
        lat=lat,
        lon=lon,
        coord_system="GCJ02",
        speed_kmh=speed_kmh,
        mileage_km=mileage_km,
        soc=soc,
        gear=gear,
        vehicle_state=vehicle_state,
        is_driving=is_driving,
        fuel_soc=fuel_soc,
        charge_state=charge_state,
        is_fast_charge=is_fast_charge,
        car_type=car_type,
        sentry_mode=sentry_mode,
        lf_pressure_kpa=lf_pressure_kpa,
        rf_pressure_kpa=rf_pressure_kpa,
        lr_pressure_kpa=lr_pressure_kpa,
        rr_pressure_kpa=rr_pressure_kpa,
        min_battery_temp_c=min_battery_temp_c,
        charging_power_kw=round(power_kw, 3) if (power_kw is not None and power_kw >= 0.0) else None,
        battery_voltage_v=battery_voltage_v,
        battery_current_a=battery_current_a,
        interior_temp_c=interior_temp_c,
        battery_thermal_active=battery_thermal_active,
        remaining_range_km=remaining_range_km,
        cltc_range_km=cltc_range_km,
        dynamic_range_km=dynamic_range_km,
        fuel_range_km=fuel_range_km,
        combined_range_km=combined_range_km,
        charge_remain_min=charge_remain_min,
        locked=locked,
        ac_on=ac_on,
        ac_target_temp_c=ac_target_temp_c,
        open_windows=open_windows,
        open_doors=open_doors,
    )


def parse_raw_auth_input(raw_text: str, phone_input: str = "") -> Tuple[OldAuth, Optional[str], str]:
    """解析抓包或导出的零跑旧凭据文本（对齐 LeapmotorApi.loginWithRawAuth）。"""
    trimmed = raw_text.strip()
    if not trimmed:
        raise ValueError("导入内容不能为空")

    account_id = ""
    token = ""
    refresh_token = ""
    token_expired = "21600"
    device_id: Optional[str] = None
    phone = phone_input.strip()

    if trimmed.startswith("{") and trimmed.endswith("}"):
        obj = json.loads(trimmed)
        auth_obj = (
            obj.get("oldAuth")
            or obj.get("appLoginVO")
            or obj.get("appOneLoginVO")
            or (obj.get("data") or {}).get("appLoginVO")
            or (obj.get("data") or {}).get("appOneLoginVO")
            or _find_object(obj, lambda d: bool(d.get("accountId")) and bool(d.get("token")))
            or obj
        )
        account_id = str(auth_obj.get("accountId") or auth_obj.get("identifier") or "").strip()
        token = str(auth_obj.get("token") or auth_obj.get("security") or "").strip()
        refresh_token = str(auth_obj.get("refreshToken") or "").strip()
        token_expired = str(auth_obj.get("tokenExpired") or "21600").strip()
        for key in ("deviceID", "deviceId", "deviceid", "appimei"):
            val = obj.get(key) or auth_obj.get(key)
            if val and str(val).strip():
                device_id = str(val).strip()
                break
        if not phone:
            raw_phone = obj.get("phone") or (obj.get("data") or {}).get("phone") or ""
            phone = str(raw_phone).strip()
    elif "," in trimmed and "\n" not in trimmed:
        parts = [p.strip() for p in trimmed.split(",")]
        account_id = parts[0] if len(parts) > 0 else ""
        token = parts[1] if len(parts) > 1 else ""
        refresh_token = parts[2] if len(parts) > 2 else ""
    else:
        token_m = re.search(
            r"""(?:token|security|XFX-CDN-CROSS-NODE)["':=\s]+([a-zA-Z0-9_-]{16,})""",
            trimmed,
            re.IGNORECASE,
        )
        account_m = re.search(
            r"""(?:accountId|identifier|userId|account_id)["':=\s]+([a-zA-Z0-9_-]+)""",
            trimmed,
            re.IGNORECASE,
        )
        refresh_m = re.search(
            r"""(?:refreshToken|XFX-CDN-CROSS-REFRESH-NODE)["':=\s]+([a-zA-Z0-9_-]{16,})""",
            trimmed,
            re.IGNORECASE,
        )
        dev_m = re.search(
            r"""(?:deviceID|deviceId|deviceid|appimei)["':=\s]+([a-zA-Z0-9_-]{16,})""",
            trimmed,
            re.IGNORECASE,
        )
        token = token_m.group(1) if token_m else ""
        account_id = account_m.group(1) if account_m else ""
        refresh_token = refresh_m.group(1) if refresh_m else ""
        device_id = dev_m.group(1) if dev_m else None

    if not account_id or not token:
        raise ValueError("未能解析出有效的 accountId 和 token，请检查导入内容")

    old_auth = OldAuth(
        account_id=account_id,
        token=token,
        refresh_token=refresh_token,
        token_expired=token_expired or "21600",
        token_obtained_at=now_ms(),
    )
    return old_auth, device_id, phone


def _extract_embedded_new_auth(raw_text: str, default_account_id: str) -> Optional[NewAuth]:
    """从新版 App 导出载荷中提取可选附带的活跃 newAuth（当旧 token 过期且缺少手机号续期时作为兜底会话）。"""
    trimmed = raw_text.strip()
    if not (trimmed.startswith("{") and trimmed.endswith("}")):
        return None
    try:
        obj = json.loads(trimmed)
    except ValueError:
        return None
    na = obj.get("newAuth") or obj.get("new_auth")
    if not isinstance(na, dict):
        return None
    access_tok = str(na.get("accessToken") or na.get("access_token") or "").strip()
    sign_b64 = str(na.get("signKeyBase64") or na.get("sign_key_b64") or "").strip()
    if not access_tok or not sign_b64:
        return None
    try:
        base64.b64decode(sign_b64)
    except Exception:
        return None
    acc_id = str(na.get("accountId") or na.get("account_id") or default_account_id or "").strip()
    ref_tok = str(na.get("refreshToken") or na.get("refresh_token") or "").strip()
    exp_ms = _to_int(na.get("accessTokenExpiresAt") or na.get("access_token_expires_at")) or jwt_expiry_ms(access_tok)
    if exp_ms > 0 and exp_ms <= now_ms() + 60_000 and not ref_tok:
        return None
    return NewAuth(
        account_id=acc_id,
        access_token=access_tok,
        refresh_token=ref_tok,
        sign_key_b64=sign_b64,
        access_token_expires_at=exp_ms,
    )


class LeapClient:
    """零跑官方只读查询客户端。"""

    def __init__(
        self,
        session: LeapSession,
        http_session: Optional[requests.Session] = None,
        timeout_sec: float = 20.0,
        on_session_updated: Optional[Callable[[LeapSession], None]] = None,
    ):
        self.session = session
        self.http = http_session or requests.Session()
        self.timeout_sec = timeout_sec
        self.on_session_updated = on_session_updated
        # EdgeOne Makers 大陆默认域名预览鉴权 Cookie 自动续期状态
        self._relay_cookie: Optional[str] = None
        self._relay_cookie_expire: float = 0.0
        self._relay_cookie_lock = threading.Lock()

    def _notify_updated(self) -> None:
        if self.on_session_updated is not None:
            self.on_session_updated(self.session)

    def old_app_headers(self, with_token: bool = True) -> Dict[str, str]:
        headers = {
            "User-Agent": "okhttp/4.9.3",
            "APPPlatform": "Android",
            "APPVersion": self.session.app_version,
            "APPImei": self.session.device_id,
            "C-VERSIONS": "APP",
            "XFX-CDN-VRS": "v4",
        }
        if with_token and self.session.old_auth and self.session.old_auth.token:
            headers["XFX-CDN-CROSS-NODE"] = self.session.old_auth.token
        return headers

    def old_signed_params(
        self,
        params: Optional[Dict[str, str]] = None,
        with_refresh_token: bool = False,
        include_timespan: bool = True,
        nonce: Optional[str] = None,
        timespan: Optional[str] = None,
    ) -> Dict[str, str]:
        if not self.session.old_auth:
            raise LeapApiError("未登录（缺少旧 token）", stage="old_sign")
        working: Dict[str, Optional[str]] = {}
        if include_timespan:
            working["timespan"] = timespan if timespan is not None else str(now_ms())
        working["nonce"] = nonce if nonce is not None else random_nonce()
        working["deviceID"] = self.session.device_id
        secret_key = "refreshtoken" if with_refresh_token else "token"
        working[secret_key] = (
            self.session.old_auth.refresh_token if with_refresh_token else self.session.old_auth.token
        )
        if params:
            for k, v in params.items():
                working[k] = v
        sign_str = md5_short(sort_and_concat_values(working))
        working.pop(secret_key, None)
        out = {k: v for k, v in working.items() if v is not None}
        out["signStr"] = sign_str
        return out

    def new_gateway_headers(
        self,
        params: Optional[Dict[str, Optional[str]]] = None,
        need_login: bool = True,
        nonce: Optional[str] = None,
        timestamp: Optional[str] = None,
    ) -> Dict[str, str]:
        use_nonce = nonce if nonce is not None else random_nonce()
        use_ts = timestamp if timestamp is not None else str(now_ms())
        user_id = (
            (self.session.new_auth.account_id if self.session.new_auth else "")
            or (self.session.old_auth.account_id if self.session.old_auth else "")
        )
        headers = {
            "source": "leapmotor",
            "channel": "1",
            "acceptLanguage": "zh-CN",
            "x-region": "CN",
            "x-api-signature-version": "2.0",
            "digest": "",
            "version": self.session.app_version,
            "deviceType": "android",
            "nonce": use_nonce,
            "timestamp": use_ts,
            "deviceId": self.session.device_id,
            "userId": user_id,
            "carvin": self.session.selected_vin,
            "cartype": self.session.selected_car_type,
            "x-subversion": self.session.sub_version,
        }
        sign_headers = {
            "acceptLanguage": "zh-CN",
            "channel": "1",
            "deviceId": self.session.device_id,
            "deviceType": "android",
            "nonce": use_nonce,
            "source": "leapmotor",
            "timestamp": use_ts,
            "version": self.session.app_version,
        }
        sign_base = sort_and_concat_values(sign_headers, params or {})
        if need_login:
            if not self.session.new_auth:
                raise LeapApiError("未完成新网关登录", stage="gateway_headers")
            headers["token"] = self.session.new_auth.access_token
            headers["userId"] = self.session.new_auth.account_id
            headers["sign"] = hmac_sha256_hex(self.session.new_auth.sign_key(), sign_base)
        else:
            headers["sign"] = sha256_hex(sign_base)
        return headers

    def app_style_gateway_headers(
        self,
        params: Dict[str, str],
        vin: str,
        car_type: str,
    ) -> Dict[str, str]:
        """与 App 端 signedHeaders() 逐字段对齐的车况查询请求头。

        与 new_gateway_headers 的差异：version/x-subversion 使用 App 端版本、
        digest 与 sign 一致、不带 nonce、签名串不含 nonce。
        """
        if not self.session.new_auth:
            raise LeapApiError("未完成新网关登录", stage="gateway_headers")
        signed = {
            "acceptLanguage": "zh-CN",
            "channel": "1",
            "deviceType": "android",
            "source": "leapmotor",
            "timestamp": str(now_ms()),
            "version": TELEMETRY_APP_VERSION,
            "deviceId": self.session.device_id,
        }
        sign = hmac_sha256_hex(
            self.session.new_auth.sign_key(),
            sort_and_concat_values(params, signed),
        )
        return {
            **signed,
            "x-region": "CN",
            "x-subversion": TELEMETRY_APP_SUB_VERSION,
            "x-api-signature-version": "2.0",
            "token": self.session.new_auth.access_token,
            "userId": self.session.new_auth.account_id,
            "carvin": vin,
            "cartype": car_type,
            "sign": sign,
            "digest": sign,
        }

    @staticmethod
    def _is_relay_target(url: str) -> bool:
        """仅将零跑官方 HTTPS 域名走中转出口，其他请求保持直连。"""
        try:
            parsed = urlparse(url)
        except ValueError:
            return False
        if parsed.scheme != "https":
            return False
        host = (parsed.hostname or "").lower()
        return (
            host == "leapmotor.com"
            or host.endswith(".leapmotor.com")
            or host == "leapmotor.cn"
            or host.endswith(".leapmotor.cn")
        )

    @staticmethod
    def _supports_edgeone_cookie(relay_url: str) -> bool:
        """是否具备 EdgeOne Makers 预览鉴权自动续期能力。"""
        try:
            parsed = urlparse(relay_url)
        except ValueError:
            return False
        host = (parsed.hostname or "").lower()
        if "eo_token=" in (parsed.query or ""):
            return True
        return bool(os.environ.get("MAKERS_API_TOKEN", "").strip()) and host.endswith(".edgeone.run")

    @staticmethod
    def _mint_edgeone_token(domain: str, makers_token: str, timeout: float) -> Optional[Dict[str, str]]:
        """用永久 Makers API Token 调用 DescribePagesEncipherToken，签发新的 eo_token 与 eo_time。"""
        if not domain or not makers_token:
            return None
        try:
            resp = requests.post(
                MAKERS_PAGES_API_URL,
                json={"Action": "DescribePagesEncipherToken", "Text": domain},
                headers={
                    "Authorization": f"Bearer {makers_token}",
                    "Content-Type": "application/json",
                },
                timeout=timeout,
            )
            if not (200 <= resp.status_code < 300):
                return None
            data = resp.json()
            inner = data.get("Data", {}).get("Response", {}) if isinstance(data, dict) else {}
            token = inner.get("Token") or data.get("Token")
            timestamp = inner.get("Timestamp") or data.get("Timestamp")
            if not token or timestamp in (None, ""):
                return None
            return {"eo_token": str(token), "eo_time": str(timestamp)}
        except (requests.RequestException, ValueError, AttributeError, TypeError):
            return None

    def _ensure_relay_cookie(self, relay_url: str, force: bool = False) -> Optional[str]:
        """EdgeOne Makers 大陆默认域名：自动签发 eo_token 并换取 3 小时 Cookie。

        6.0.38 起支持两种模式：
        1. 密文变量 MAKERS_API_TOKEN 已配置：每次续期（2.5h）或 401 时先用永久 API Token
           调用 DescribePagesEncipherToken 签发新的 eo_token/eo_time，LEAP_RELAY_URL
           可以是裸路径（不带任何参数），彻底免人工续期、免电脑常开、免备案域名。
        2. 兼容 6.0.37：LEAP_RELAY_URL 仍带 eo_token 参数时，直接 GET 该链接换 Cookie。
        传统中转（无 MAKERS_API_TOKEN 且 URL 无 eo_token）返回 None，行为完全不变。
        """
        try:
            parsed = urlparse(relay_url)
        except ValueError:
            return None
        host = (parsed.hostname or "").lower()
        makers_token = os.environ.get("MAKERS_API_TOKEN", "").strip()
        legacy = "eo_token=" in (parsed.query or "")
        can_auto = bool(makers_token) and host.endswith(".edgeone.run")
        if not can_auto and not legacy:
            return None
        now = time.time()
        if not force and self._relay_cookie and now < self._relay_cookie_expire:
            return self._relay_cookie
        with self._relay_cookie_lock:
            now = time.time()
            if not force and self._relay_cookie and now < self._relay_cookie_expire:
                return self._relay_cookie
            timeout = min(self.timeout_sec, 15.0)
            exchange_url = relay_url
            if can_auto:
                minted = self._mint_edgeone_token(host, makers_token, timeout)
                if minted:
                    base = f"{parsed.scheme or 'https'}://{host}{parsed.path or '/api/relay'}"
                    exchange_url = (
                        f"{base}?eo_token={minted['eo_token']}&eo_time={minted['eo_time']}"
                    )
                elif legacy:
                    exchange_url = relay_url  # 签发失败时回退到 6.0.37 内嵌 token
                else:
                    self._relay_cookie = None
                    self._relay_cookie_expire = 0.0
                    return None
            # 清理旧 Cookie，确保本次 GET 按新 eo_token/eo_time 重新签发
            try:
                for c in list(self.http.cookies):
                    if c.name in ("eo_token", "eo_time"):
                        self.http.cookies.clear(c.domain, c.path, c.name)
            except Exception:
                pass
            try:
                # 302 会下发 eo_token / eo_time Cookie（Max-Age=10800）再跳回裸路径，
                # 跳转后的 403 属正常（缺少 X-Relay-Secret），这里只取 Cookie。
                self.http.get(exchange_url, timeout=timeout, allow_redirects=True)
            except requests.RequestException:
                self._relay_cookie = None
                self._relay_cookie_expire = 0.0
                return None
            jar = self.http.cookies.get_dict()
            eo_token = jar.get("eo_token")
            eo_time = jar.get("eo_time")
            if not eo_token:
                self._relay_cookie = None
                self._relay_cookie_expire = 0.0
                return None
            cookie = f"eo_token={eo_token}" + (f"; eo_time={eo_time}" if eo_time else "")
            self._relay_cookie = cookie
            self._relay_cookie_expire = time.time() + 9000.0  # 2.5h，早于 3h 过期前续期
            return cookie

    def _relay_request(
        self,
        relay_url: str,
        relay_secret: str,
        url: str,
        method: str,
        headers: Optional[Dict[str, str]],
        query: Optional[Dict[str, str]],
        json_body: Optional[Dict[str, Any]],
        form_body: Optional[Dict[str, Any]],
    ) -> _RelayResponse:
        payload: Dict[str, Any] = {
            "method": method,
            "url": url,
            "headers": headers or {},
        }
        if query:
            payload["query"] = query
        if json_body is not None:
            payload["json"] = json_body
        if form_body is not None:
            payload["form"] = form_body
        # POST 必须发往裸路径：带 eo_token 参数会被 302 降级为 GET 并丢失请求体
        post_url = relay_url.split("?", 1)[0]
        cookie = self._ensure_relay_cookie(relay_url)
        req_headers = {"X-Relay-Secret": relay_secret}
        if cookie:
            req_headers["Cookie"] = cookie
        resp = self.http.post(
            post_url,
            json=payload,
            headers=req_headers,
            timeout=self.timeout_sec,
        )
        if resp.status_code == 401 and (cookie or self._supports_edgeone_cookie(relay_url)):
            # Cookie 失效或平台刷新了 eo_token，强制重新签发并重试一次
            cookie = self._ensure_relay_cookie(relay_url, force=True)
            if cookie:
                req_headers["Cookie"] = cookie
            else:
                req_headers.pop("Cookie", None)
            resp = self.http.post(
                post_url,
                json=payload,
                headers=req_headers,
                timeout=self.timeout_sec,
            )
        if not (200 <= resp.status_code < 300):
            detail = " ".join((resp.text or "").split())[:500]
            raise LeapApiError(
                f"中转 HTTP {resp.status_code}: {detail}",
                http_status=resp.status_code,
                stage="relay",
            )
        try:
            envelope = resp.json()
        except ValueError as exc:
            raise LeapApiError("中转返回非 JSON", stage="relay") from exc
        if not isinstance(envelope, dict) or not envelope.get("ok"):
            raise LeapApiError(
                f"中转失败: {str(envelope.get('error') if isinstance(envelope, dict) else 'unknown')[:200]}",
                stage="relay",
            )
        raw = base64.b64decode(str(envelope.get("body_base64") or ""))
        return _RelayResponse(
            int(envelope.get("status_code") or 200),
            raw.decode("utf-8", errors="replace"),
            envelope.get("headers") or {},
        )

    def _request_json(
        self,
        url: str,
        method: str = "GET",
        headers: Optional[Dict[str, str]] = None,
        query: Optional[Dict[str, str]] = None,
        json_body: Optional[Dict[str, Any]] = None,
        form_body: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        stage = url.rsplit("/", 1)[-1]
        relay_url = os.environ.get("LEAP_RELAY_URL", "").strip()
        relay_secret = os.environ.get("LEAP_RELAY_SECRET", "").strip()
        if not relay_url and os.environ.get("MAKERS_API_TOKEN", "").strip():
            relay_url = DEFAULT_EDGEONE_RELAY_URL
        try:
            if relay_url and relay_secret and self._is_relay_target(url):
                resp = self._relay_request(
                    relay_url, relay_secret, url, method, headers, query, json_body, form_body
                )
            else:
                resp = self.http.request(
                    method=method,
                    url=url,
                    headers=headers,
                    params=query,
                    json=json_body,
                    data=form_body,
                    timeout=self.timeout_sec,
                )
        except requests.RequestException as exc:
            raise LeapApiError(f"网络请求失败({stage}): {type(exc).__name__}", stage=stage) from exc

        if not (200 <= resp.status_code < 300):
            detail = " ".join((resp.text or "").split())[:500]
            suffix = f": {detail}" if detail else ""
            raise LeapApiError(
                f"HTTP {resp.status_code} ({stage}){suffix}",
                http_status=resp.status_code,
                stage=stage,
            )
        text = resp.text.strip()
        if not text:
            return {}
        try:
            data = resp.json()
            return data if isinstance(data, dict) else {"data": data}
        except ValueError as exc:
            raise LeapApiError(f"非 JSON 响应 ({stage})", http_status=resp.status_code, stage=stage) from exc

    @staticmethod
    def _is_auth_failure(resp: Dict[str, Any]) -> bool:
        code = str(resp.get("code") or resp.get("result") or resp.get("status") or "")
        if code in {"401", "403"}:
            return True
        msg = f"{resp.get('msg', '')}{resp.get('message', '')}{resp.get('error', '')}".lower()
        return bool(
            re.search(r"token|登录|鉴权|认证", msg)
            and re.search(r"expire|expired|invalid|过期|失效|无效|重新登录", msg)
        )

    @staticmethod
    def _is_old_auth_failure(resp: Dict[str, Any]) -> bool:
        if str(resp.get("result") if resp.get("result") is not None else "") == "39":
            return True
        msg = f"{resp.get('msg', '')}{resp.get('message', '')}"
        return bool(re.search(r"信息校验失败|第三方TOKEN失效|token.*失效|鉴权失败", msg, re.IGNORECASE))

    def combined_app_and_gateway_headers(
        self,
        params: Optional[Dict[str, Optional[str]]] = None,
        need_login: bool = True,
    ) -> Dict[str, str]:
        headers = self.old_app_headers(with_token=True)
        if self.session.new_auth:
            headers.update(self.new_gateway_headers(params=params, need_login=need_login))
        return headers

    def _extract_new_auth(self, resp: Dict[str, Any]) -> NewAuth:
        data = resp.get("data")
        if not isinstance(data, dict) or not data.get("accessToken"):
            data = _find_object(resp, lambda d: bool(d.get("accessToken")) and isinstance(d.get("signParam"), dict))
        if not isinstance(data, dict):
            code_part = str(resp.get("code") if resp.get("code") is not None else (resp.get("result") or resp.get("status") or "")).strip()[:24]
            raw_msg = str(resp.get("msg") or resp.get("message") or resp.get("error") or "").strip()
            safe_msg = re.sub(r"[A-Za-z0-9_+/=-]{16,}", "***", raw_msg)[:80]
            detail_bits = [x for x in (f"code={code_part}" if code_part else "", safe_msg) if x]
            suffix = f" ({', '.join(detail_bits)})" if detail_bits else ""
            raise LeapApiError(f"网关登录响应缺少 accessToken/signParam{suffix}", stage="exchange_gateway")

        access_token = str(data.get("accessToken") or "")
        sign_param = data.get("signParam") or {}
        r2 = str(sign_param.get("r2") or "")
        r3 = str(sign_param.get("r3") or "")
        if not access_token or not r2 or not r3:
            raise LeapApiError("网关登录响应缺少 signParam.r2/r3", stage="exchange_gateway")

        sign_key = derive_sign_key(access_token, r2, r3)
        bound_device = jwt_device_id(access_token)
        if bound_device:
            self.session.device_id = bound_device
        expires_at = jwt_expiry_ms(access_token)
        if expires_at <= 0:
            expire_sec = _to_int(data.get("tokenExpireTime")) or 0
            if expire_sec > 0:
                expires_at = now_ms() + expire_sec * 1000

        account_id = (
            (self.session.old_auth.account_id if self.session.old_auth else "")
            or str(data.get("accountId") or "")
        )
        self.session.last_token_refresh_ms = now_ms()
        return NewAuth(
            account_id=account_id,
            access_token=access_token,
            refresh_token=str(data.get("refreshToken") or ""),
            sign_key_b64=base64.b64encode(sign_key).decode("ascii"),
            access_token_expires_at=expires_at,
        )

    def exchange_new_gateway(self) -> NewAuth:
        if not self.session.old_auth:
            raise LeapApiError("缺少旧凭据，无法交换网关会话", stage="exchange_gateway")
        body = {
            "identifier": self.session.old_auth.account_id,
            "identifierType": "1",
            "security": self.session.old_auth.token,
        }
        headers = self.new_gateway_headers(body, need_login=False)
        resp = self._request_json(
            f"{GLOBAL_HOST}/base/base-user/account/v1/login",
            method="POST",
            headers=headers,
            json_body=body,
        )
        self.session.new_auth = self._extract_new_auth(resp)
        self._notify_updated()
        return self.session.new_auth

    def refresh_gateway_token(self) -> NewAuth:
        if not self.session.new_auth or not self.session.new_auth.refresh_token:
            raise LeapApiError("缺少网关 refreshToken", stage="refresh_gateway")
        body = {"refreshToken": self.session.new_auth.refresh_token}
        headers = self.new_gateway_headers(body, need_login=True)
        resp = self._request_json(
            f"{GLOBAL_HOST}/base/base-user/token/v1/refresh",
            method="POST",
            headers=headers,
            json_body=body,
        )
        self.session.new_auth = self._extract_new_auth(resp)
        self._notify_updated()
        return self.session.new_auth

    def refresh_old_token(self) -> OldAuth:
        if not self.session.old_auth:
            raise LeapApiError("未登录（缺少旧 token）", stage="refresh_old")
        if not self.session.phone:
            raise LeapApiError("旧 token 续期需要手机号", stage="refresh_old")
        signed = self.old_signed_params(
            {
                "accountId": self.session.old_auth.account_id,
                "accountNumber": rsa_encrypt_phone(self.session.phone),
            },
            with_refresh_token=True,
        )
        headers = self.old_app_headers(with_token=True)
        headers["XFX-CDN-CROSS-REFRESH-NODE"] = self.session.old_auth.refresh_token
        resp = self._request_json(
            f"{APP_USER_HOST}/app-user/appuseroperate/getnewtoken",
            method="GET",
            headers=headers,
            query=signed,
        )
        data = resp.get("data") if isinstance(resp.get("data"), dict) else resp
        token = str(data.get("token") or "")
        code = str(resp.get("code") if resp.get("code") is not None else resp.get("result", ""))
        success = code in {"0", "200"} or bool(resp.get("success"))
        if not token or not success:
            raise LeapApiError(f"旧 token 续期失败(code={code})", stage="refresh_old")
        self.session.old_auth = OldAuth(
            account_id=self.session.old_auth.account_id,
            token=token,
            refresh_token=str(data.get("refreshToken") or self.session.old_auth.refresh_token),
            token_expired=str(data.get("tokenExpired") or "21600"),
            token_obtained_at=now_ms(),
        )
        self._notify_updated()
        try:
            self.exchange_new_gateway()
        except Exception:
            pass
        return self.session.old_auth

    def _refresh_gateway_token_from(self, auth: NewAuth) -> NewAuth:
        """用指定凭据的 signKey 与 refreshToken 续签；失败时恢复当前会话。"""
        prev = self.session.new_auth
        self.session.new_auth = auth
        try:
            return self.refresh_gateway_token()
        finally:
            if self.session.new_auth is auth:
                self.session.new_auth = prev

    def refresh_access_token_with_fallback(self) -> None:
        prev_token = self.session.new_auth.access_token if self.session.new_auth else None
        backup = self.session.backup_new_auth
        candidates: List[NewAuth] = []
        if self.session.new_auth and self.session.new_auth.refresh_token:
            candidates.append(self.session.new_auth)
        if backup and backup.refresh_token and backup not in candidates:
            candidates.append(backup)
        errors: List[str] = []
        seen_refresh = set()
        for cand in candidates:
            if cand.refresh_token in seen_refresh:
                continue
            seen_refresh.add(cand.refresh_token)
            try:
                refreshed = self._refresh_gateway_token_from(cand)
                if self.session.new_auth is None or refreshed is not self.session.new_auth:
                    raise LeapApiError("网关刷新未更新会话", stage="refresh_gateway")
                if cand is not self.session.new_auth and cand.refresh_token and cand.refresh_token != refreshed.refresh_token:
                    self.session.backup_new_auth = cand
                elif backup and backup is not cand and backup.access_token != refreshed.access_token:
                    self.session.backup_new_auth = backup
                self._notify_updated()
                return
            except Exception as exc:
                safe = re.sub(r"[A-Za-z0-9_+/=-]{16,}", "***", str(exc))[:80]
                errors.append(f"gateway({type(exc).__name__}: {safe})")
        try:
            self.refresh_old_token()
            if not self.session.new_auth or self.session.new_auth.access_token == prev_token:
                self.exchange_new_gateway()
            if backup and backup.refresh_token and self.session.new_auth and backup.access_token != self.session.new_auth.access_token:
                self.session.backup_new_auth = backup
            self._notify_updated()
            return
        except Exception as exc:
            safe = re.sub(r"[A-Za-z0-9_+/=-]{16,}", "***", str(exc))[:80]
            errors.append(f"old_refresh({type(exc).__name__}: {safe})")
        try:
            self.exchange_new_gateway()
            self._notify_updated()
            return
        except Exception as exc:
            safe = re.sub(r"[A-Za-z0-9_+/=-]{16,}", "***", str(exc))[:80]
            errors.append(f"exchange({type(exc).__name__}: {safe})")
        raise LeapApiError("自动续签失败：" + " / ".join(errors), stage="auto_renew")

    def ensure_fresh_access_token(self, force: bool = False) -> None:
        if not self.session.new_auth:
            if self.session.old_auth:
                self.exchange_new_gateway()
                return
            raise LeapApiError("未登录", stage="auth")
        exp = self.session.new_auth.access_token_expires_at
        if exp <= 0 and self.session.last_token_refresh_ms > 0:
            exp = self.session.last_token_refresh_ms + BACKUP_TOKEN_REFRESH_SEC * 1000
        if force or exp <= 0 or exp - now_ms() <= ACCESS_REFRESH_LEEWAY_MS:
            self.refresh_access_token_with_fallback()

    def gateway_fetch(
        self,
        url: str,
        method: str = "GET",
        params: Optional[Dict[str, Optional[str]]] = None,
        query: Optional[Dict[str, str]] = None,
        json_body: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        self.ensure_fresh_access_token()
        use_query = query
        if use_query is None and method.upper() == "GET" and params:
            use_query = {k: str(v) for k, v in params.items() if v is not None}

        headers = self.new_gateway_headers(params, need_login=True)
        resp = self._request_json(url, method=method, headers=headers, query=use_query, json_body=json_body)
        if self._is_auth_failure(resp) or self._is_old_auth_failure(resp):
            self.refresh_access_token_with_fallback()
            headers = self.new_gateway_headers(params, need_login=True)
            resp = self._request_json(url, method=method, headers=headers, query=use_query, json_body=json_body)
        return resp

    def import_raw_auth(self, raw_text: str, phone: str = "", target_vin: str = "") -> LeapSession:
        old_auth, dev_id, parsed_phone = parse_raw_auth_input(raw_text, phone)
        embedded_new_auth = _extract_embedded_new_auth(raw_text, old_auth.account_id)
        if dev_id:
            self.session.device_id = dev_id
        if parsed_phone:
            self.session.phone = parsed_phone
        self.session.old_auth = old_auth
        existing_new_auth = self.session.new_auth
        kept_backup = self.session.backup_new_auth
        self.session.new_auth = None
        self.session.route = None
        # 备用凭据候选：手机内嵌 newAuth + 云端已续签的有效 newAuth。
        # 重复同步时旧 token 可能已过期，不能把云端仍有效的会话直接冲掉。
        backups: List[NewAuth] = []
        for cand in (embedded_new_auth, existing_new_auth, kept_backup):
            if cand and cand.refresh_token and cand not in backups:
                backups.append(cand)
        self.session.backup_new_auth = backups[0] if backups else None
        try:
            self.exchange_new_gateway()
        except LeapApiError as first_exc:
            recovered = False
            # 手机距离上次短信登录超过 6 小时后导出的 old_auth.token 已过期：自动用 refreshToken + phone 续期后再换票
            if self.session.old_auth and self.session.old_auth.refresh_token and self.session.phone:
                try:
                    self.refresh_old_token()
                    if not self.session.new_auth:
                        self.exchange_new_gateway()
                    recovered = self.session.new_auth is not None
                except LeapApiError:
                    recovered = False
            if not recovered and backups:
                for cand in backups:
                    try:
                        self._refresh_gateway_token_from(cand)
                        if self.session.new_auth is not None:
                            recovered = True
                            break
                    except Exception:
                        continue
                if not recovered:
                    self.session.new_auth = backups[0]
                    bound_dev = jwt_device_id(backups[0].access_token)
                    if bound_dev:
                        self.session.device_id = bound_dev
                    recovered = True
            if not recovered:
                raise first_exc
        cur_tok = self.session.new_auth.access_token if self.session.new_auth else ""
        other = next((c for c in backups if c.access_token != cur_tok), None)
        if other:
            self.session.backup_new_auth = other
        vehicles = self.list_vehicles()
        if target_vin.strip():
            matched = next((v for v in vehicles if v["vin"].upper() == target_vin.strip().upper()), None)
            if matched:
                self.session.selected_vin = matched["vin"]
                self.session.selected_car_type = matched["carType"]
                self.session.selected_nickname = matched["nickname"]
            else:
                self.session.selected_vin = target_vin.strip().upper()
        if self.session.selected_vin:
            try:
                self.get_car_route()
            except LeapApiError:
                # 路由接口临时异常不应让凭据导入失败，轮询会按自动续签与退避自愈
                pass
        self._notify_updated()
        return self.session

    def list_vehicles(self) -> List[Dict[str, str]]:
        resp = self.gateway_fetch(f"{GLOBAL_HOST}/app/app-global-service/v1/vehicle/list", method="GET")
        raw_objs = _collect_objects(resp, lambda d: isinstance(d.get("vin"), str) and len(d["vin"]) >= 8)
        seen = set()
        vehicles: List[Dict[str, str]] = []
        for obj in raw_objs:
            vin = str(obj["vin"]).strip()
            if vin in seen:
                continue
            seen.add(vin)
            model_param = obj.get("modelParam") if isinstance(obj.get("modelParam"), dict) else {}
            car_type = str(
                obj.get("carType")
                or obj.get("cartype")
                or model_param.get("carType")
                or obj.get("model")
                or ""
            )
            nickname = str(
                obj.get("vehicleName")
                or obj.get("carName")
                or obj.get("licensePlate")
                or obj.get("nickName")
                or obj.get("nickname")
                or ""
            )
            vehicles.append({"vin": vin, "carType": car_type, "nickname": nickname})

        self.session.vehicles = vehicles
        if vehicles:
            if not self.session.selected_vin:
                self.session.selected_vin = vehicles[0]["vin"]
                self.session.selected_car_type = vehicles[0]["carType"]
                self.session.selected_nickname = vehicles[0]["nickname"]
                self.session.route = None
            else:
                selected = next((v for v in vehicles if v["vin"] == self.session.selected_vin), None)
                if selected:
                    self.session.selected_car_type = selected["carType"] or self.session.selected_car_type
                    self.session.selected_nickname = selected["nickname"] or self.session.selected_nickname
        self._notify_updated()
        return vehicles

    def get_car_route(self) -> RouteData:
        if not self.session.selected_vin:
            raise LeapApiError("尚未选择车辆 VIN", stage="route")
        params = {"vin": self.session.selected_vin}
        url = f"{GLOBAL_HOST}/app/app-global-service/v1/vehicle/getCarRoute"

        def _route_from(resp: Dict[str, Any]) -> Optional[Dict[str, Any]]:
            data = resp.get("data")
            if not isinstance(data, dict) or not (data.get("appRegion") or data.get("appCenter")):
                data = _find_object(resp, lambda d: bool(d.get("appRegion")) or bool(d.get("appCenter")))
            return data if isinstance(data, dict) and data.get("appRegion") else None

        resp = self.gateway_fetch(url, method="GET", params=params, query=params)
        data = _route_from(resp)
        if data is None:
            # 官方偶发以业务错误码（非 HTTP 401）响应路由接口，导致响应缺少 appRegion：
            # 强制走一次多级自动续签并重试，避免云端会话卡死在 240s 退避里。
            self.refresh_access_token_with_fallback()
            resp = self.gateway_fetch(url, method="GET", params=params, query=params)
            data = _route_from(resp)
        if data is None:
            raise LeapApiError("车辆路由响应缺少 appRegion", stage="route")
        route = RouteData(
            app_region=str(data.get("appRegion") or "").rstrip("/"),
            app_center=str(data.get("appCenter") or "").rstrip("/"),
        )
        self.session.route = route
        self._notify_updated()
        return route

    def ensure_route(self) -> RouteData:
        if self.session.route and self.session.route.app_region:
            return self.session.route
        return self.get_car_route()

    def fetch_telemetry(self) -> TelemetrySample:
        if not self.session.selected_vin:
            raise LeapApiError("尚未选择车辆 VIN", stage="signal_query")
        vin = self.session.selected_vin
        params = {"vin": vin}
        path = "/app/app-signal-service/signal/info/query"
        route = self.ensure_route()
        bases = [DRIVING_RECORD_HOST]
        if route.app_region and route.app_region not in bases:
            bases.append(route.app_region)
        # 与 App 端 getState 对齐：表单编码优先，JSON 兜底；默认网关与区域网关互为回退
        attempts: List[Tuple[str, bool]] = []
        cached = getattr(self, "_telemetry_route", None)
        if isinstance(cached, dict) and cached.get("base") in bases:
            attempts.append((cached["base"], bool(cached.get("form"))))
        for base in bases:
            for form in (True, False):
                if (base, form) not in attempts:
                    attempts.append((base, form))

        def _headers(app_style: bool) -> Dict[str, str]:
            if app_style:
                return self.app_style_gateway_headers(
                    params, vin, self.session.selected_car_type
                )
            return self.new_gateway_headers(params, need_login=True)

        def _call(base: str, form: bool, app_style: bool) -> Dict[str, Any]:
            self.ensure_fresh_access_token()
            headers = _headers(app_style)
            headers["Content-Type"] = (
                "application/x-www-form-urlencoded" if form else "application/json"
            )
            kwargs = {"form_body": params} if form else {"json_body": params}
            resp = self._request_json(f"{base}{path}", method="POST", headers=headers, **kwargs)
            if self._is_auth_failure(resp):
                self.refresh_access_token_with_fallback()
                headers = _headers(app_style)
                resp = self._request_json(f"{base}{path}", method="POST", headers=headers, **kwargs)
            return resp

        last_exc: Optional[LeapApiError] = None
        route_refreshed = False
        for base, form in attempts:
            for app_style in (True, False):
                try:
                    resp = _call(base, form, app_style)
                    self._telemetry_route = {"base": base, "form": form, "app_style": app_style}
                    return parse_telemetry(resp, vin=vin, car_type=self.session.selected_car_type)
                except LeapApiError as exc:
                    last_exc = exc
                    if exc.http_status in (404, 405) and not route_refreshed:
                        route_refreshed = True
                        try:
                            self.session.route = None
                            self.get_car_route()
                        except Exception:
                            pass
                        new_region = self.session.route.app_region if self.session.route else ""
                        if new_region and new_region not in bases:
                            attempts.append((new_region, True))
                            attempts.append((new_region, False))
        raise last_exc or LeapApiError("车况查询失败", stage="signal_query")

    def probe_waf_scope(self) -> Dict[str, Any]:
        """405/403 时的只读同出口诊断：对比同一容器出口 IP 下多条零跑路径的响应。

        仅发只读请求，不刷新 token、不修改 session.route、不写数据库。
        用于区分「整域名 IP 拦截」「单路径自定义 WAF 规则」「应用层错误」。
        """
        session = self.session
        vin = session.selected_vin
        if not vin or not session.new_auth:
            return {"available": False, "reason": "no_session"}
        try:
            app_headers = self.app_style_gateway_headers(
                {"vin": vin}, vin, session.selected_car_type
            )
            global_headers = self.new_gateway_headers({"vin": vin}, need_login=True)
            empty_headers = self.new_gateway_headers({}, need_login=True)
        except LeapApiError as exc:
            return {"available": False, "reason": str(exc)}

        probes = [
            ("getCarRoute", "GET", f"{GLOBAL_HOST}/app/app-global-service/v1/vehicle/getCarRoute",
             {"vin": vin}, None, global_headers),
            ("vehicleList", "GET", f"{GLOBAL_HOST}/app/app-global-service/v1/vehicle/list",
             None, None, empty_headers),
            ("signalQuery", "POST", f"{DRIVING_RECORD_HOST}/app/app-signal-service/signal/info/query",
             None, {"vin": vin}, {**app_headers, "Content-Type": "application/x-www-form-urlencoded"}),
            ("nonexistentPath", "GET", f"{DRIVING_RECORD_HOST}/app/__waf_probe__/nonexistent",
             None, None, empty_headers),
        ]
        results: List[Dict[str, Any]] = []
        for name, method, url, query, form, headers in probes:
            item: Dict[str, Any] = {"name": name, "method": method, "host": url.split("/", 3)[2], "form": bool(form), "json_code": None}
            try:
                resp = self.http.request(
                    method=method, url=url, headers=headers, params=query,
                    data=form, timeout=min(self.timeout_sec, 12),
                )
                body = resp.text or ""
                item["http_status"] = resp.status_code
                item["body_head"] = " ".join(body.split())[:160]
                rheaders = getattr(resp, "headers", {}) or {}
                item["server"] = str(rheaders.get("Server") or "")
                item["via"] = str(rheaders.get("Via") or "")
                item["acw_tc"] = "acw_tc=" in str(rheaders.get("Set-Cookie") or "")
                item["aliyun_error_page"] = (
                    "errors.aliyun.com" in body
                    or 'data-spm="a3c0e"' in body
                    or "<title>405</title>" in body
                )
                try:
                    obj = resp.json()
                    if isinstance(obj, dict):
                        code = obj.get("code")
                        if code is None:
                            code = obj.get("result")
                        if code is None:
                            code = obj.get("error_msg")
                        item["json_code"] = code
                except Exception:
                    item["json_code"] = None
            except requests.RequestException as exc:
                item["error"] = type(exc).__name__
            results.append(item)
        return {"available": True, "ts_ms": now_ms(), "probes": results}

    def query_energy_composition(
        self,
        begin_time: int,
        end_time: int,
        vin: Optional[str] = None,
    ) -> Dict[str, Any]:
        """只读查询零跑官方分项能耗构成接口（getLastweekEC：driverEC / acEC / otherEC），返回脱敏数值结构。"""
        target_vin = (vin or self.session.selected_vin or "").strip()
        if not target_vin:
            raise LeapApiError("尚未选择车辆 VIN", stage="energy_composition")
        if not self.session.old_auth:
            raise LeapApiError("缺少旧链路凭据，请从手机 App 重新同步凭据", stage="energy_composition")

        self.ensure_fresh_access_token()
        old_exp = self.session.old_auth.expires_at_ms()
        if old_exp > 0 and old_exp - now_ms() <= OLD_REFRESH_LEEWAY_MS and self.session.phone:
            try:
                self.refresh_old_token()
            except Exception:
                pass

        def _once() -> Dict[str, Any]:
            signed_q = self.old_signed_params(
                {
                    "begintime": str(int(begin_time)),
                    "endtime": str(int(end_time)),
                    "carvin": target_vin,
                }
            )
            q_for_gw: Dict[str, Optional[str]] = {k: v for k, v in signed_q.items()}
            hdrs = self.combined_app_and_gateway_headers(params=q_for_gw, need_login=True)
            return self._request_json(
                f"{DRIVING_RECORD_HOST}{LAST_WEEK_EC_PATH}",
                method="GET",
                headers=hdrs,
                query=signed_q,
            )

        try:
            resp = _once()
        except LeapApiError as exc:
            if exc.http_status in (401, 403):
                self.refresh_access_token_with_fallback()
                resp = _once()
            else:
                raise

        if self._is_old_auth_failure(resp) or self._is_auth_failure(resp):
            if self.session.phone:
                self.refresh_old_token()
            else:
                self.refresh_access_token_with_fallback()
            resp = _once()

        data = resp.get("data") if isinstance(resp.get("data"), dict) else {}
        return {
            "begin_time": int(begin_time),
            "end_time": int(end_time),
            "result": resp.get("result"),
            "code": resp.get("code"),
            "driver_ec": _to_float(data.get("driverEC")),
            "ac_ec": _to_float(data.get("acEC")),
            "other_ec": _to_float(data.get("otherEC")),
            "data_keys": sorted([k for k in data.keys() if k.lower() not in {"vin", "carvin", "token"}]),
        }

    def _official_get_with_auth(self, path: str, params: Dict[str, str]) -> Dict[str, Any]:
        """通用官方只读 GET（与 query_energy_composition 相同鉴权与刷新策略）。"""
        def _once() -> Dict[str, Any]:
            signed_q = self.old_signed_params(params)
            q_for_gw: Dict[str, Optional[str]] = {k: v for k, v in signed_q.items()}
            hdrs = self.combined_app_and_gateway_headers(params=q_for_gw, need_login=True)
            return self._request_json(
                f"{DRIVING_RECORD_HOST}{path}", method="GET", headers=hdrs, query=signed_q
            )

        try:
            resp = _once()
        except LeapApiError as exc:
            if exc.http_status in (401, 403):
                self.refresh_access_token_with_fallback()
                resp = _once()
            else:
                raise
        if self._is_old_auth_failure(resp) or self._is_auth_failure(resp):
            if self.session.phone:
                self.refresh_old_token()
            else:
                self.refresh_access_token_with_fallback()
            resp = _once()
        return resp

    def query_official_daily_range(
        self, begin_ms: int, end_ms: int, vin: Optional[str] = None
    ) -> Dict[str, Any]:
        """官方日里程/能耗明细 GET .../drivingrecord/mileage/energy/detail。"""
        target_vin = (vin or self.session.selected_vin or "").strip()
        if not target_vin:
            raise LeapApiError("尚未选择车辆 VIN", stage="official_daily_stats")
        if not self.session.old_auth:
            raise LeapApiError("缺少旧链路凭据，请从手机 App 重新同步凭据", stage="official_daily_stats")
        self.ensure_fresh_access_token()
        resp = self._official_get_with_auth(
            "/carownerservice/v3/api/drivingrecord/mileage/energy/detail",
            {
                "begintime": str(int(begin_ms)),
                "endtime": str(int(end_ms)),
                "vin": target_vin,
            },
        )
        data = resp.get("data") if isinstance(resp.get("data"), dict) else {}
        detail = data.get("detail") if isinstance(data.get("detail"), list) else []
        rows: List[Dict[str, Any]] = []
        for item in detail:
            if not isinstance(item, dict):
                continue
            day = str(item.get("day") or "")[:10]
            if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
                continue
            km = _to_float(item.get("accumulatedMileage"))
            kwh = (
                _to_float(item.get("energy"))
                or _to_float(item.get("energyKwh"))
                or _to_float(item.get("totalEnergy"))
            )
            rows.append({
                "day": day,
                "mileage_km": km,
                "energy_kwh": kwh,
                "raw_keys": sorted(item.keys()),
            })
        return {
            "result": resp.get("result"),
            "code": resp.get("code"),
            "rows": rows,
            "total_mileage_km": _to_float(data.get("totalmileage")),
            "total_energy_kwh": _to_float(data.get("totalEnergy")),
            "delivery_days": _to_float(data.get("deliveryDays")),
            "data_keys": sorted(data.keys()),
        }

    def query_official_charges(
        self,
        start_day: str,
        end_day: str,
        vin: Optional[str] = None,
        max_pages: int = 10,
        probe: bool = False,
    ) -> Dict[str, Any]:
        """官方充电记录分页 POST /carownerservice/charge/daily/detail/page。

        官方返回起止时间、类型、充入电量与起止经纬度（坐标系未声明），
        不返回充电站名称/地址，因此本方法不采集地点字段。
        probe=True 时仅用于诊断，依次尝试多种时间/参数格式组合。
        """
        target_vin = (vin or self.session.selected_vin or "").strip()
        if not target_vin:
            raise LeapApiError("尚未选择车辆 VIN", stage="official_charges")
        if not self.session.new_auth:
            raise LeapApiError("缺少新网关凭据，请从手机 App 重新同步凭据", stage="official_charges")
        self.ensure_fresh_access_token()
        all_rows: List[Dict[str, Any]] = []
        all_keys: List[str] = []
        diagnostics: List[Dict[str, Any]] = []
        total = 0
        import datetime as _dt_local
        cn_tz = _dt_local.timezone(_dt_local.timedelta(hours=8))

        def _day_ms(day: str, end: bool = False) -> str:
            d = _dt_local.date.fromisoformat(day)
            base = int(_dt_local.datetime(d.year, d.month, d.day, tzinfo=cn_tz).timestamp() * 1000)
            return str(base + 86_400_000 - 1 if end else base)

        def _body(w_start: str, w_end: str, label: str, page: int) -> Dict[str, Any]:
            if label == "datetime":
                extra = {"timeZone": "UTC+8", "startTime": w_start + " 00:00:00", "endTime": w_end + " 23:59:59"}
            elif label == "ms_ts":
                extra = {"timeZone": "UTC+8", "startTime": _day_ms(w_start), "endTime": _day_ms(w_end, True)}
            elif label == "sec_ts":
                extra = {"timeZone": "UTC+8", "startTime": str(int(_day_ms(w_start)) // 1000),
                         "endTime": str(int(_day_ms(w_end, True)) // 1000)}
            elif label == "carvin":
                extra = {"timeZone": "UTC+8", "startTime": w_start, "endTime": w_end, "carvin": target_vin}
            elif label == "no_tz":
                extra = {"startTime": w_start, "endTime": w_end}
            elif label == "tz_0800":
                extra = {"timeZone": "UTC+08:00", "startTime": w_start, "endTime": w_end}
            elif label == "page20":
                extra = {"timeZone": "UTC+8", "startTime": w_start, "endTime": w_end, "pageSize": 20}
            else:
                extra = {"timeZone": "UTC+8", "startTime": w_start, "endTime": w_end}
            return {"vin": target_vin, "pageSize": 100, **extra, "pageNum": page}

        end_d = _dt_local.date.fromisoformat(end_day)
        windows = [(start_day, end_day)]
        for back in (30, 7):
            w_start = max(start_day, (end_d - _dt_local.timedelta(days=back)).isoformat())
            if (w_start, end_day) not in windows:
                windows.append((w_start, end_day))
        labels = ["date", "datetime", "ms_ts", "sec_ts", "carvin", "no_tz", "tz_0800", "page20"] if probe else ["date"]
        for w_start, w_end in windows:
            for label in labels:
                if all_rows:
                    break
                for page in range(1, max(1, min(int(max_pages), 10)) + 1):
                    body = _body(w_start, w_end, label, page)
                    sign_params = {k: str(v) for k, v in body.items()}
                    hdrs = self.app_style_gateway_headers(
                        params=sign_params,
                        vin=target_vin,
                        car_type=self.session.selected_car_type,
                    )
                    hdrs["Content-Type"] = "application/json;charset=UTF-8"
                    resp = self._request_json(
                        f"{DRIVING_RECORD_HOST}/carownerservice/charge/daily/detail/page",
                        method="POST",
                        headers=hdrs,
                        json_body=body,
                    )
                    if self._is_auth_failure(resp):
                        self.refresh_access_token_with_fallback()
                        hdrs = self.app_style_gateway_headers(
                            params=sign_params,
                            vin=target_vin,
                            car_type=self.session.selected_car_type,
                        )
                        hdrs["Content-Type"] = "application/json;charset=UTF-8"
                        resp = self._request_json(
                            f"{DRIVING_RECORD_HOST}/carownerservice/charge/daily/detail/page",
                            method="POST",
                            headers=hdrs,
                            json_body=body,
                        )
                    raw_data = resp.get("data")
                    if isinstance(raw_data, dict):
                        data = raw_data
                        items = next(
                            (raw_data[k] for k in ("list", "records", "rows", "chargeList", "data")
                             if isinstance(raw_data.get(k), list)),
                            [],
                        )
                    elif isinstance(raw_data, list):
                        data = {}
                        items = raw_data
                    else:
                        data = {}
                        items = []
                    diagnostics.append({
                        "variant": label,
                        "startTime": body["startTime"],
                        "endTime": body["endTime"],
                        "page": page,
                        "result": resp.get("result"),
                        "code": resp.get("code"),
                        "message": str(resp.get("message") or resp.get("msg") or "")[:160],
                        "list_len": len(items),
                        "total": data.get("total") if isinstance(data, dict) else None,
                    })
                    total = _to_int(data.get("total")) or total
                    for raw in items:
                        if not isinstance(raw, dict):
                            continue
                        for k in raw.keys():
                            if k not in all_keys:
                                all_keys.append(str(k))
                        start = _to_int(raw.get("chargeGunStartTs")) or _to_int(raw.get("chargeGunEndTs"))
                        end = _to_int(raw.get("chargeGunEndTs"))
                        if not start or not end or start < 1_000_000_000_000 or end <= start:
                            continue
                        ctype = str(raw.get("chargeType") or "").strip().upper()
                        if ctype in ("1", "SLOW"):
                            ctype = "SLOW"
                        elif ctype in ("2", "QUICK"):
                            ctype = "QUICK"
                        else:
                            ctype = ctype or "UNKNOWN"
                        all_rows.append({
                            "charge_id": f"official-{start}-{end}",
                            "start_time_ms": start,
                            "end_time_ms": end,
                            "charge_type": ctype,
                            "energy_kwh": _to_float(raw.get("chargeInEnergy")),
                            "raw_keys": sorted(str(k) for k in raw.keys()),
                        })
                    if len(items) < 100 or len(all_rows) >= total > 0:
                        break
        return {
            "rows": all_rows,
            "total": total,
            "data_keys": sorted(all_keys),
            "diagnostics": diagnostics,
        }

    def query_energy_rank(self, vin: Optional[str] = None) -> Dict[str, Any]:
        """只读查询近 6 周百公里能耗排名 GET .../drivingrecord/getLastNweeks100kmECAndRank。"""
        target_vin = (vin or self.session.selected_vin or "").strip()
        if not target_vin:
            raise LeapApiError("尚未选择车辆 VIN", stage="energy_rank")
        if not self.session.old_auth:
            raise LeapApiError("缺少旧链路凭据，请从手机 App 重新同步凭据", stage="energy_rank")
        self.ensure_fresh_access_token()
        resp = self._official_get_with_auth(
            "/carownerservice/v3/api/drivingrecord/getLastNweeks100kmECAndRank",
            {"carvin": target_vin},
        )
        data = resp.get("data") if isinstance(resp.get("data"), dict) else {}
        result = data.get("rankResult") if isinstance(data.get("rankResult"), dict) else {}
        raw_rank = result.get("rank")
        rank_str = str(raw_rank).strip() if raw_rank is not None else ""
        import re as _re_rank
        m = _re_rank.match(r"^(\d+(?:\.\d+)?)\s*%?$", rank_str)
        percentile = f"{m.group(1)}%" if m and 0 <= float(m.group(1)) <= 100 else None
        return {
            "rank_percentile": percentile,
            "rank_efficiency": _to_float(result.get("hundredKmEC")),
            "code": resp.get("code"),
            "result": resp.get("result"),
            "data_keys": sorted(data.keys()),
        }

    def query_fuel_average(self, vin: Optional[str] = None) -> Dict[str, Any]:
        """只读查询增程车近 6 周百公里油耗 GET .../drivingrecord/getPlugInLastNweeks100kmEC。"""
        target_vin = (vin or self.session.selected_vin or "").strip()
        if not target_vin:
            raise LeapApiError("尚未选择车辆 VIN", stage="fuel_average")
        if not self.session.old_auth:
            raise LeapApiError("缺少旧链路凭据，请从手机 App 重新同步凭据", stage="fuel_average")
        self.ensure_fresh_access_token()
        resp = self._official_get_with_auth(
            "/carownerservice/v3/api/drivingrecord/getPlugInLastNweeks100kmEC",
            {"carvin": target_vin},
        )
        data = resp.get("data") if isinstance(resp.get("data"), dict) else {}
        ec = data.get("hundredKmEC") if isinstance(data.get("hundredKmEC"), dict) else data
        return {
            "fuel_average": _to_float(ec.get("oc100km") if isinstance(ec, dict) else None),
            "code": resp.get("code"),
            "result": resp.get("result"),
            "data_keys": sorted(data.keys()),
        }
