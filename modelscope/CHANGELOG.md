# 魔搭服务端 `lp-tracker-ms` 版本记录

本目录保存当前待上线的魔搭创空间服务端完整源码 `lp-tracker-ms-6.0.60/`（12 文件平铺，直接上传替换即可）、部署步骤文档，以及近期版本变更记录（线上当前为已上线的 6.0.58）。

运行密钥仅通过魔搭「密文变量（Secrets）」配置，仓库内不含 `API_SECRET`、`MAKERS_API_TOKEN`、`LEAP_RELAY_SECRET` 等任何真实凭据。

## 6.0.60（2027-01-01）云端会话多级自动续签：手机无需重复点同步
- 现象：插件刚点「去同步」成功，几分钟后再打开 App 又提示「同步官方登录信息失败，点去同步重试」，且魔搭点「立即采集」报「车辆路由响应缺少 appRegion」（退避 240s）。
- 根因：① `import_raw_auth` 每次导入都先清空云端现有 `new_auth`，再用手机导出的旧 token 重新换票；手机距上次短信登录超过约 6 小时后旧 token 过期，换票/旧 token 续期/内嵌 newAuth 兜底三条链路可能同时失败，把云端原本仍有效的会话冲掉；② 导入末尾强制 `getCarRoute()` 验证，路由接口以业务错误码响应缺少 appRegion 时直接让 `/api/session/import` 返回 400，插件误报同步失败；③ 云端 `ensure_fresh_access_token` 仅在 accessToken 到期前 5 分钟被动刷新，`getCarRoute` 缺 appRegion 时不触发重签，失败后退避卡死。
- `leap_client.py`：
  - `LeapSession` 新增 `backupNewAuth` / `lastTokenRefreshMs` 持久化字段（兼容无字段旧会话），`masked_summary()` 新增脱敏 `auto_renew`（`has_refresh_token` / `has_backup` / `last_refresh_at_ms`）。
  - `import_raw_auth` 导入时把内嵌 `newAuth` 与云端现有有效 `newAuth` 一起作为备用凭据；换票/旧 token 续期失败时优先用备用 `newAuth.refreshToken` 续签而不是清空会话；`getCarRoute()` 验证失败不再让导入报错（交给轮询自愈）。
  - `refresh_access_token_with_fallback` 升级为多级回退：主 `newAuth.refreshToken` → 备用 `newAuth.refreshToken` → 旧 `refreshToken + 手机号`（`getnewtoken`）→ 旧 token 换票，成功即加密写回并唤醒轮询；失败时保留原会话。
  - `ensure_fresh_access_token` 提前窗口 5→10 分钟，无法解析 JWT 过期时间时按 45 分钟保守周期续签；`gateway_fetch` 同时识别新旧鉴权失败码；`getCarRoute` 缺 appRegion 时强制续签一次并重试。
- `poller.py`：新增 `_seconds_until_token_refresh`，`_loop` 在无错误退避时把等待时间截断到续签窗口，保证深夜 10 分钟静默期也按时自动续签。
- 服务版本常量与 `tracker-version.json` 升为 6.0.60（6000060）。验证：`_work/check_auto_renew.py` 19 项断言（多级续签、备用凭据、重复同步保护、隐性鉴权自愈、旧会话兼容、脱敏、轮询窗口）与 `_work/check_vehicle_profile_600.py` 17 项车型管理回归全通过；12 文件平铺打包 `lp-tracker-ms-6.0.60.zip`（220,579 字节）。纯服务端改动，无需重编译 dylib 或重打 IPA。

## 6.0.59（2027-01-01）工作台新增「车型管理」（车型/电池容量/充电效率与历史估算值重算）
- 背景：零控 App 的「车辆管理 → 电池与充电」设置只存在 App 本地，改用官方 App 注入插件后没有入口；线上 6.0.58 的 `/api/vehicle-profile` 为 `null`，只能按车系粗估（A10 一律 53 kWh，不区分 403/505 续航版本），且魔搭电费按电池侧电量直接乘单价，缺少充电损耗折算。
- `web_ui.py`：顶栏新增「车型管理」按钮与 `#vehicleModal` 弹窗；移植零控 App `app/src/data/batteryPacks.ts` 车型容量表（13 个车系、纯电/增程、续航版本、标称/可用容量标签），支持版本点选或手动填写 10–200 kWh、交流/直流充电效率（默认 90%/92%，50–100%）、实时影响预览（示例慢充电网取电量与电费）、可选「同时重算历史估算值」勾选；充电明细新增「电网取电量（效率 xx%）」字段。
- `db.py`：`_sanitize_vehicle_profile` 与合并继承列表新增 `ac_charge_efficiency_pct` / `dc_charge_efficiency_pct`，同步时失效效率缓存；新增 `get_charge_efficiency(vin, is_fast)`（带缓存）与 `recalc_estimated_history(vin, capacity)`（按 ΔSOC 重算估算充电/行程/驻车掉电及自动电费，不动官方度数与手填实付）；`get_charge_ledger` / `set_cycle_price` / `list_trips` 电费改为 `电池侧电量 ÷ 效率 × 单价`，并输出 `grid_energy_kwh` / `charge_efficiency_pct`。
- `app.py` / `service.py`：新增 `POST /api/vehicle-profile/recalc`，沿用 `GET /api/vehicle-profile` 与 `POST /api/vehicle-profile/sync`。
- 服务版本常量与 `tracker-version.json` 升为 6.0.59（6000059）。验证：`_work/check_vehicle_profile.py` 17 项后端断言、`_work/check_vehicle_ui.mjs` 15 项 headless Chrome 交互断言全通过，0 JS 错误。纯服务端改动，无需重编译 dylib 或重打 IPA。

## 6.0.58（2027-01-01）修正充电平均功率与最高功率口径不一致；官方充电记录补充「待官方归档」提示
- 现象与根因（12-31 22:00 → 01-01 04:34 慢充，账本充入电量 43.78 kWh / 6h34m）：`avg_power_kw` 原用「充入电量 ÷ 时长」得 6.7 kW，而 `max_power_kw` 取自 `energy_slices` 5 分钟切片（车辆上报充电功率，区间 5.8~6.2 kW），两套口径混用导致平均功率高于最高功率；本次 79 段切片合计 39.63 kWh / 6.57 h = 6.03 kW。
- `db.py`：`derive_charge_cycle_fields` 有切片时改为 `avg_power_kw = 切片电量合计 ÷ 切片覆盖时长`（与最高/最低/最长功率持续/高功率占比同源，恒落在 [最低, 最高] 内，本次修正为 6.0 kW）；无切片的旧记录仍回退 `充入电量 ÷ 时长`；`soh_exclude` / `insufficient_samples` 记录仍不输出平均功率。字段为读取时派生，无需数据迁移，旧充电记录下次读取自动修正。
- 官方充电记录缺失（12-31 夜充）：核实零跑 `POST /carownerservice/charge/daily/detail/page` 近 90 天窗口当前只返回 9 条、最新为 12-26 05:48 结束的慢充，今晨 04:34 结束的这次尚未出现在官方接口（官方充电记录按日归档，今天结束的充电次日才可查）；「立即补采」只是重放官方现有记录（`charges_synced=9`），因此不会出现。
- `service.py`：`get_official_charges` 新增 `pending` / `pending_count`——官方列表非空时，把本地账本中与官方记录无 ≥60s 重叠的充电单独列出（`source=local_ledger_pending`，含起止 / 类型 / 账本电量 / SOC），供前端标注「待官方归档」，官方归档后自动并入 items 对账。
- `web_ui.py` 官方统计「官方充电记录」页：在官方表下方新增「待官方归档（本地账本）」提示与明细表（充电时间 / 时长 / 类型 / 账本电量 / SOC 变化 / 状态），说明官方次日归档、立即补采无法提前、归档后自动并入；状态栏显示「官方充电 N 条（另 M 条待官方归档）」。
- 服务版本常量与 `tracker-version.json` 升为 6.0.58（已上线；车型管理另起 6.0.59）。

## 6.0.57（2026-12-31）修复驻车实时掉电监控在插枪预约/已充满时消失，弹窗实时卡片常显并自动刷新
- 根因：`poller.py` 的 `_observe_parked_drain` 把 `charge_state in (1, 2, 4, 6)`（充电中 / 已充满 / 预约充电等待 / 放电）统一按「开始充电」处理并清除驻车观察基线；插枪预约充电（如 22 点开始）时车辆仍在静置掉电，但 watch 被清掉导致 `/api/parked-drains/live` 返回 `active:false`，`web_ui.py` 6.0.55 弹窗仅在 `active && watch` 时渲染实时卡片，卡片因此整块不显示。
- `poller.py`：仅真正充电中（`charge_state == 1`）或对外放电（`charge_state == 6`）才结算并清理驻车基线；插枪预约等待（4）与已充满未拔枪（2）继续按驻车静置累计（并在重启恢复基线时同样放行这两种状态，仅排除 1 / 6）。新增 `TripSegmentProcessor.parked_watch_snapshot`（原仅挂在 `BackgroundTrackPoller` 上），`service.py` 调用 `self.poller.processor.parked_watch_snapshot(...)` 的行程续航兜底不再因缺方法静默失败。
- `service.py`：`get_live_parked_drain` 无论是否处于观察态都返回 `server_ts_ms` 与 `reason`（`driving` / `charging` / `charged` / `scheduled` / `discharging` / `no_sample` / `no_vin` / `waiting_watch`），并补充 `live_vehicle` 的 `sentry_mode` / `locked` / `speed_kmh`；服务版本常量与 `tracker-version.json` 升为 6.0.57。
- `web_ui.py` 驻车/健康弹窗：顶部「当前驻车实时掉电」卡片改为**始终渲染**——观察中显示绿点卡片（驻车起点 / 已驻车时长 / SOC 变化 / 剩余续航变化 / 驻车最低电池温 / 哨兵占比），无基线时显示「等待观察」卡片与具体原因（行驶中、充电中、预约等待、已充满、刚唤醒未采样等）及当前车况（SOC / 续航 / 电池最低温 / 哨兵），异常时显示原因；打开弹窗期间每 15 秒自动刷新该卡片（`healthLiveTimer`，弹窗关闭自动停止），卡片右上角/底部提供「刷新」按钮即时刷新，并显示「更新于 HH:MM:SS」。
- 6.0.56 的卫星地图底图切换、6.0.55 的按月折叠与官方统计页去关闭按钮均不变。

## 6.0.56（2026-12-31）魔搭行程页面新增卫星地图底图切换
- `web_ui.py` 地图左上角工具栏新增「卫星」按钮（`#btnMapSat`）：点击在普通路网底图与卫星影像底图之间切换，激活时按钮高亮（`.active`），开关状态写入 `localStorage`（`leapauto_web_map_sat_v1`），下次打开保持。
- 瓦片层重构：`getTile(tx, ty, tz, kind)` 支持 `road`（原 webrd style=8 普通路网，保留深浅主题烘焙）、`sat`（高德 `webst0x.is.autonavi.com` style=6 卫星影像 JPEG）、`satLabel`（webst style=8 透明道路/地名注记 PNG 叠层）；瓦片缓存按图层区分，上限 360 张。`renderMap()` 先绘制卫星影像层，再叠加注记层；卫星模式忽略深浅主题反转，主题按钮同步弱化并提示仅普通地图生效。
- 可读性：卫星底图下轨迹底轨描边、速度/叠加标签胶囊自动改用深色模式对比方案（`mapDark || mapSatellite`），保证红慢绿快速度色阶与文字在影像上清晰。
- 服务版本常量与 `tracker-version.json` 升为 6.0.56；6.0.55 的官方统计页关闭按钮移除与充电/驻车/电池温度按月折叠不变。

## 6.0.55（2026-12-31）官方统计页内去掉关闭按钮；充电记录/驻车/电池温度按月折叠展开
- 官方统计页（iframe 内嵌打开）：不再把右上角「返回行程工作台」链接改写为「关闭」，改为隐藏该链接，页内右上角仅保留「刷新」；关闭弹窗使用弹窗外层 ×、点击遮罩或 Esc。
- 充电记录弹窗：月份分组表头（`.charge-month-row`）新增折叠箭头，点击可整月收起/展开该月全部充电记录（含已展开的明细行）；折叠状态记入 `chargeCollapsedMonths`，重绘/刷新电价后保持；单条明细展开状态 `chargeOpenIds` 保留，月份重新展开时恢复显示已展开的明细。
- 驻车/健康弹窗：请求上限由驻车 30 条 / 快照 30 天提升为 200 条 / 120 天（接口上限）；「锁车静置 / 哨兵掉电记录」按 `start_time_ms`（UTC+8）月份分组（表头显示条数与累计掉电%），「每日四轮胎压与动力电池最低温快照」按 `day_key` 月份分组（表头显示条数与当月最低温）；两组月份表头均可点击折叠/展开整月，状态记入 `healthCollapsedGroups`。
- 服务版本常量与 `tracker-version.json` 升为 6.0.55；其余采集/统计/轨迹逻辑不变。

## 6.0.54（2026-12-28）CLTC 与表显续航无信号兜底口径对齐，新增 CLTC 续航达成率
- 自动结束行程统一取当前帧：`poller.py` 移除 6.0.53 给 CLTC 结束值加的「5 分钟内上一帧」借用（自动结束的三种触发条件要么已明确拿到当前帧、要么 `prev_sample` 为空，跨帧兜底无实际意义），`end_cltc_range_km` 与 `end_range_km` 均直接取 `sample`。
- 为让手动结束 / 无信号场景两套口径完全对称，`db.py` 的 `track_points` 新增 `cltc_range_km`、`parked_drain_logs` 新增 `start_cltc_range_km` / `end_cltc_range_km`（PG 建表与 `ALTER TABLE IF NOT EXISTS`、SQLite 建表与 `init_schema` 自动迁移）；`append_point` / `create_trip` 初始点、`record_parked_drain` 与 `poller.py` 驻车观察 watch 同步随采随存，并补齐 `get_last_point` 缓存中的 `remaining_range_km` / `cltc_range_km`（此前缓存缺这两列，导致手动结束时「末轨迹点」兜底在缓存命中时不生效）。
- `service.py` 手动结束行程的 CLTC 结束值改为与表显续航完全相同的三级兜底：当前采样 → 末轨迹点 → 15 分钟内驻车观察起点；`service.py` 旧版手动结束读时补齐与 `db.py` `list_trips()` 历史行程补齐统一重构为四字段（起止表显 / 起止 CLTC）同口径反补，CLTC 只取真实保存的 3257 值，缺失保持 `--`，不借用表显续航推算。
- `web_ui.py` 行程详情新增「CLTC 续航达成率」= 行驶里程 / (CLTC 起始 - CLTC 结束) × 100%，与表显「续航达成率」同口径保留 1 位小数；历史行程或 CLTC 未下降时显示 `--`。
- 服务版本常量与 `tracker-version.json` 升为 6.0.54；6.0.53 的 CLTC 起止落库、多轨迹按车速着色纯叠加、固定每日 05:00 自动采集及 100 天/31 天增量窗口逻辑不变。

## 6.0.53（2026-12-28）每次行程落库 CLTC 起止续航并在行程详情展示
- `trips` 表新增 `start_cltc_range_km` / `end_cltc_range_km`（PG 建表 + `ALTER TABLE IF NOT EXISTS`、SQLite 建表 + `init_schema` 自动迁移），与原有 `start_range_km` / `end_range_km`（按 `rangeMode` 解析的表显续航）分开保存，避免车机切到动态续航模式时混淆 CLTC 口径。
- 数据源固定为官方信号 `3257`（`leap_client.TelemetrySample.cltc_range_km`）：`db.create_trip` 保存起始 CLTC 续航，新增 `backfill_trip_start_cltc_range()` 供无信号出发首帧回填（只填一次），`db.complete_trip` 增加 `end_cltc_range_km` 并以 `COALESCE` 保留首次非空值；`poller.py` 在开单、首帧回填、无信号出发继承上一驻车基线、自动结束行程时全链路写入（结束时若当前帧缺 3257 则借用 5 分钟内上一帧），`service.py` 手动结束行程同样写入并附最近有效样本兜底。
- `web_ui.py` 行程详情网格新增「CLTC 起始表显续航」「CLTC 结束表显续航」两项（位于起始/结束表显续航之后、续航达成率之前）；历史行程没有该字段时显示 `-- km`，不借用表显续航推算，保证口径诚实。`/api/trips` 为 `SELECT *`，新字段自动透传，无需改动接口与 App 侧。
- 服务版本常量与 `tracker-version.json` 升为 6.0.53；6.0.52 的多轨迹按车速着色纯叠加、固定每日 05:00 自动采集、100 天/31 天增量窗口与 05:00 采集逻辑不变。

## 6.0.52（2026-12-28）多轨迹叠加改为按车速着色的纯轨迹叠加
- 按用户反馈取消热力密度 / 道路热度统计（6.0.50 的网格圆点、6.0.51 的经过次数热度均会出现「只走一次的路显示为高热度」的误判），回归简单直观的多轨迹叠加：每条轨迹直接沿用单次行程的车速 5 档色阶（`#ef4444` 0~15、`#f59e0b` 15~30、`#22c55e` 30~55、`#16a34a` 55~95、`#15803d` >95 km/h）与同款平滑曲线单纯叠加。
- `db.py` `query_tracks_overlay()` 改为查询 `speed_kmh`，在 5 米空间去重与等间隔降采样后返回精简 `[lat, lon, speed_kmh]`；仍只读魔搭本地 `track_points` 表，不调用零跑官方云，200 条 / 30000 点上限不变。
- `web_ui.py` 移除 `buildOverlayHeatModel` / `HEAT_COLORS` / 道路热度图例与标签，新增 `drawOverlayTracks()`：逐条轨迹复用 `computeSplineControls()` 平滑贝塞尔 + `speedColor()` 逐段着色（相邻同色段合并绘制），深色外衬 + 彩色线条，alpha 0.92；叠加模式保持左下角车速图例不变，左上角角标改为「按车速着色」，进度提示改为「正在渲染叠加轨迹...」；点击左侧单次行程退出叠加。
- 服务版本常量与 `tracker-version.json` 升为 6.0.52；选择/筛选/进度/取消、批量精简接口 `POST /api/tracks/overlay`、固定每日 05:00 自动采集及 100 天/31 天增量窗口逻辑不变。

## 6.0.51（2026-12-28）轨迹叠加改为平滑道路拥堵热度色带
- 修复 6.0.50 叠加模式「大圆点堆积、路口红球」问题：弃用 14 px 屏幕网格圆形填充，改为与单次行程完全一致的向心 Catmull-Rom + 路口圆角 + 180° 掉头贝塞尔样条（`computeSplineControls` 由 `rebuildSplineControls` 泛化复用），沿道路绘制连续平滑色带。
- 热度口径改为「约 25 m 地理网格内经过该路段的独立行程条数」：单条行程对同一网格只计一次，避免路口/堵车长时间停留堆出假热点；3×3 加权平滑（中心 4 / 正交 2 / 对角 1）+ 95 分位归一，5 档绿→嫩绿→黄→橙→红（高德拥堵风格），橙/红段附半透明外发光，底层保留淡灰底轨保证低热度道路连续。
- 热度模型与样条在加载时一次性预计算并缓存，缩放平移不漂色、不重复建模；3 万点建模约 114 ms、单帧绘制约 53 ms（Node 桩实测）。左下角图例与弹窗标题同步改为「道路热度」，加载进度提示改为「正在构建道路热度...」；点击左侧单次行程退出叠加恢复车速图例。
- 服务版本常量与 `tracker-version.json` 升为 6.0.51；6.0.50 的批量精简接口 `POST /api/tracks/overlay`（只读 `track_points`、不调用零跑官方云）、选择/筛选/进度交互与 200 条 / 30000 点上限不变。

## 6.0.50（2026-12-28）多次轨迹叠加呈现（热力密度）
- 顶部「官方统计」左侧新增「轨迹叠加」按钮：弹窗支持起止日期与快捷区间（全部 / 近 30 天 / 近 90 天 / 近一年）筛选、勾选当前区间、清空勾选、手动勾选；勾选跨时间筛选保留，单次上限 200 条（超出自动保留最近 200 条），实时显示已选条数与预计点数。
- 新增后端 `POST /api/tracks/overlay`：只读魔搭本地 `track_points` 表（不调用零跑官方云），按 20 条分批请求，服务端做 5 米空间去重 + 按行程点数占比等间隔降采样，总点数硬顶 30000，返回精简 `[lat, lon]` 坐标；已加载行程在前端缓存，重复叠加不重复请求。
- 叠加渲染按空间密度 14 px 网格统计、95 分位归一、5 档蓝→青→绿→黄→红热力着色，并保留淡路径底纹；左下角图例自动切换为紧凑「热力密度」卡片（折叠能力与避让逻辑沿用 6.0.49）。弹窗显示「正在从魔搭数据库读取轨迹 X/N 条 · Y 点 → 正在构建热力网格」进度条与「取消加载」按钮；点击左侧单次行程即退出叠加并恢复车速图例。
- 服务版本常量与 `tracker-version.json` 升为 6.0.50；6.0.49 的车速图例、6.0.48 的官方统计页内弹窗、6.0.47 的日期区间与充电时长格式、固定每日 05:00 自动采集及 100 天/31 天增量窗口逻辑不变。

## 6.0.49（2026-12-28）车速图例左下角紧凑可折叠版
- 地图图例由左上角横排卡片改为 GIS 左下角紧凑卡片（约 106 × 116 px）：标题「车速 (km/h)」，仅保留 5 档速度区间竖排（`0 ~ 15` `#ef4444`、`15 ~ 30` `#f59e0b`、`30 ~ 55` `#22c55e`、`55 ~ 95` `#16a34a`、`> 95` `#15803d`，与 `speedColor()` 一致），去掉起点、终点、当前车辆圆标。
- 卡片右上角新增收起按钮，点击后收缩隐藏到底边「车速图例」小标签（约 76 × 22 px），点击标签重新展开；折叠状态记入 `localStorage`（`lp_map_legend_collapsed`），刷新后保持。
- 回放控制坞显示时图例与底边标签自动上移避让（MutationObserver 监听 `playbackDock` 的 class），不遮挡播放控件；6.0.48 的官方统计页内弹窗、6.0.47 的日期区间与充电时长格式、固定每日 05:00 自动采集及 100 天/31 天增量窗口逻辑不变。

## 6.0.48（2026-12-28）地图轨迹图例与官方统计页内打开
- 行程轨迹地图左上角新增「轨迹渲染图例」：5 档速度着色（`#15803d` >95、`#16a34a` 55~95、`#22c55e` 30~55、`#f59e0b` 15~30、`#ef4444` 0~15 km/h，与 `speedColor()` 完全一致），以及「起」`#00C853`、「终」`#FF3B30`、「车」当前车辆圆标说明。
- 顶部「官方统计」按钮由 `window.open("./official-stats", "_blank")` 改为与充电记录、驻车/健康一致的当前页弹窗（`#officialStatsModal` + 同源 `iframe`）；已解锁主页面时 iframe 内免重复输入管理密码，内嵌页「返回行程工作台」改为「关闭」，支持关闭按钮、ESC、点击遮罩关闭并在关闭时释放 iframe。
- 服务版本常量与 `tracker-version.json` 升为 6.0.48；6.0.47 的日期区间与充电时长格式、固定每日 05:00 自动采集及 100 天/31 天增量窗口逻辑不变。

## 6.0.47（2026-12-28）默认日期区间与充电时长格式修复
- 修复周一进入官方统计页时默认区间显示为「2026/12/28 至 2026/12/27」的倒置问题：服务端 `periods.thisWeek` 的起始日收敛到昨天（周一等本周尚无完整日时 label 改为「昨天（本周尚无完整日）」）；前端 `initRange()` 在本周尚无完整日时默认展示「上周」整周，`applyQuick()`/`applyCustom()` 均自动校正为不超过昨天且起始日不晚于结束日。
- 官方充电记录列表「时长」列由 `xx 分钟` 改为 `x小时xx分钟`（不足 1 小时仍显示 `xx分钟`，如 404 分钟 → `6小时44分钟`、49 分钟 → `49分钟`）。

## 6.0.46（2026-12-27）固定每日 05:00 自动采集
- 后台调度由「启动即采 + 每隔 24 小时」改为固定北京时间每日 05:00（`_official_next_daily_run` 计算下一 05:00 等待秒数），不再跟随重启时间漂移。
- 以 `official_sync_log` 判定今日 05:00 后是否已有成功采集：已采则等到次日 05:00；创空间休眠或重启错过 05:00 时启动后补采一次，当天不重复。
- 采集窗口仍由数据库历史持久化决定（100 天首采一次，之后 31 天增量），重启不会重复 100 天；今天永不入库。
- 官方统计页备注同步显示「数据更新时间：… · 每日 05:00 自动采集一次（北京时间）」；服务版本常量升为 6.0.46。

## 6.0.45（2026-12-27）首采窗口持久化
- 修复 6.0.44 中 `first=True` 仅存于进程内存、且「立即补采」按钮写死 `days=100` 导致重启或重复点击总是重采 100 天的问题。
- `db.py` 新增 `earliest_official_daily_day(vin)`；`service.py` 新增 `resolve_official_sync_days()`：最早完整日 ≤ 今天−91 天走 31 天增量，否则走 100 天首采；后台循环与 `sync_official_stats(days=None)` 均走该判定，返回新增 `window_days`。
- `app.py` 的 `OfficialSyncRequest.days` 默认 `None`（仍可显式传 `days=100` 强制全量回填）；`web_ui.py`「立即补采」不传 days，由后端决定窗口并提示实际窗口天数。

## 6.0.44（2026-12-27）官方累计快照与 100 天回填
- `db.py` 新增 `official_lifetime_stats`（PG/SQLite 双 DDL）及 upsert/读取，落库总里程、总能耗、交付天数、能耗排名、增程油耗。
- `leap_client.py` 解析 `mileage/energy/detail` 的 `totalmileage`/`totalEnergy`/`deliveryDays`；新增 `query_energy_rank`（`getLastNweeks100kmECAndRank`）与 `query_fuel_average`（`getPlugInLastNweeks100kmEC`）。
- `service.py` 采集窗口改为首采 100 天、日常 31 天滚动复核；`getLastweekEC` 分项限近 31 天，最近 2 天强制重算，空分项 7 天冷却，最多约 40 次请求；`/api/official-stats` 返回 `summary` 与近 90 天区间。
- `web_ui.py` 官方统计页顶部新增 4 个固定 KPI（累计里程/累计能耗/累计天数/近 6 周能耗排名）及数据更新时间备注，新增「近 90 天」区间。

## 6.0.43（2026-12-27）官方统计库与官方充电记录
- 新增 `official_daily_stats` / `official_period_stats` / `official_charges` / `official_sync_log` 四表（与既有 Neon PG 共用库），今天永不入库。
- `leap_client.py` 新增 `query_official_daily_range`（`mileage/energy/detail`）与 `query_official_charges`（`charge/daily/detail/page`）。
- `service.py` 后台定时同步官方完整日、周/月汇总与官方充电记录，并与魔搭充电账本对账；新增 `/official-stats` 页面与 `/api/official-stats`、`/api/official-charges`、`/api/official-stats/sync`、`/api/official-stats/probe-charges`。
- 补采上限从 30 天扩至 60 天，随后改为读取库中全量完整日、支持自定义日期区间筛选，后台调度从每 30 分钟改为每天一次。

## 6.0.36～6.0.42（2026-12-26）中转链路与充电/行程口径
- **6.0.36**：新增 `POST /api/probe/egress` 只读直连出口探测；配套 EdgeOne Makers 免费版 relay 方案。
- **6.0.37**：`leap_client.py` 新增 `_ensure_relay_cookie()`，带 `eo_token` 预览链接时自动续 3 小时 Cookie，POST 发往裸路径避免 302 降级 GET。
- **6.0.38**：新增 `MAKERS_API_TOKEN` 自签发链路，每 2.5 小时或 401 时调 `DescribePagesEncipherToken` 签发新的 `eo_token`/`eo_time`，免备案域名、免人工续期；`service.py` 新增只读 `relay_auth` 状态字段。
- **6.0.39**：修复 6.0.24 遗留 `poller.py` `_get_amap_key` 导致的充电采样崩溃；上次/本次总里程优先上一周期锚点，CLTC 与动态续航解耦，异常样本排除 SOH 与平均功率，按网页端电价输出 `price_per_kwh` 与 `cost_per_km_cny`；新增 `3257/electricRangeStandard` CLTC 采集；充电/行程三曲线合并单图。
- **6.0.40**：新增行程/充电采样比率（实际成功采样次数 ÷ 应采次数，行程 15s、充电 90s，上限 100%）。
- **6.0.41**：行程详情「轨迹点」替换为「预估费用」（估算耗电 × 行程开始前最近一次充电有效电价）。
- **6.0.42**：服务端计算 `idle_wait_sec`（静止等待）与 `est_cost_cny`（预估费用），随 `/api/trips` 下发，App 直接同步不重复计算。

## 部署要点
1. 将 `lp-tracker-ms-6.0.47/` 内 12 个文件平铺上传至魔搭创空间（详见 `魔搭云端采集部署步骤.md`）。
2. 在魔搭「设置 → 密文变量（Secrets）」配置 `API_SECRET`（≥8 位，建议 16 位以上）；使用 EdgeOne Makers relay 时另配 `MAKERS_API_TOKEN` 与 `LEAP_RELAY_URL`、`LEAP_RELAY_SECRET`。
3. 重启创空间后，官方统计在次日 05:00 自动采集；需要立即回填可在 `/official-stats` 页面点「立即补采」（窗口由后端按数据库历史决定）。
