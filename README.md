# 零控改造说明

本目录基于 [LeapMore v0.1.13](https://github.com/MiRaToo/LeapMore)（GPL-3.0）改造，重新打包为 iOS ipa。上游原版说明见 [UPSTREAM-README.md](UPSTREAM-README.md)。

> 当前架构（2026-12-25 起）：**魔搭创空间 `lp-tracker-ms` 为唯一云端数据源**，24 小时云端轮询零跑只读接口，手机关机仍照常采集；魔搭容器出口被零跑阿里云 WAF 拦截时，仅将零跑官方域名请求经 EdgeOne Makers `/api/relay` 透传（不存 token、不落库、不采集），由 `MAKERS_API_TOKEN` 自动签发预览 token、免人工续期。早期腾讯云 CloudBase 双向同步数据源与中转方案已移除，下文「腾讯云」章节仅作历史记录。
> 魔搭服务端源码与版本记录见 [`modelscope/`](modelscope/)：**线上已上线 6.0.60**（含 6.0.59「车型管理」与「云端会话多级自动续签」）。变更日志按时间顺序追加在文末，最新为 **v0.1.90 / build 113**（座舱 `mobileControl` 证书持久化改走连接实例，修复 v0.1.89 Swift 编译报错 `has no member 'enrollment'`）、插件 `89eacdf`（行程定稿轨迹缓存失效修复 + 手动结束行程）、魔搭 `e260ccb`（6.0.60）；Codemagic 固定选 **`main`** 分支编译 `official-dylib`。
> 另有**官方零跑 App 注入改造**（`official-inject/`，2026-12-31 新增）：往官方 App（`com.leapmotor.developer` 1.22.78）注入 `LeapInject.dylib`，在官方 App 内提供「零控」悬浮球 → 面板读取官方登录态并推送到魔搭，同时可直接打开魔搭工作台，不再依赖零控 App。详见文末「官方 App 注入改造」与 [`official-inject/README.md`](official-inject/README.md)；该目录独立于 App 主工程，不随 App 版本号变化。

## 改了什么

1. **自有云双向同步**（`app/src/data/selfhost.ts`）
   - 对齐零控 0.1.34 ipa 的同步协议：`GET /api/records?vin=` 拉取、`POST /api/trips` / `POST /api/charges` 上传、设备心跳。
   - Bearer token 鉴权；默认服务器地址与令牌写在文件顶部常量，可用 localStorage 的 `selfhost-config-v2` 覆盖 `{ baseUrl, token }`，无需重新打包。
   - 上传字段与零控一致：行程含 `route` 轨迹点、`speeds`/`socSamples`/`batteryTemperatures`/`powerTimeline` 等序列；充电含 `type`/`kwh`/`socStart`/`socEnd`/`cost` 及曲线。
2. **接入主数据流**（`app/src/features/context.tsx`）
   - 启动时拉取云端记录，用 `combineTrips`/`combineCharges` 与本地、HA 记录合并去重。
   - 本地记录增减时把合并后的记录推回云端；演示数据不上传。
   - 单测 `app/tests/selfhost.test.ts`（6 项）覆盖序列化/反序列化、配置覆盖与同步状态默认值。
   - 设置页可见入口「腾讯云同步」：显示自动同步开关、上次同步时间、云端记录条数，支持「立即同步」手动重传，失败时显示原因。状态持久化在 `localStorage` 的 `selfhost-status-v2`。
3. **标识与品牌**：bundle id / App Group / URL scheme 由 `com.leapmore.app` 改为 `com.leapcontrol.app`，显示名改为「零控」，用户可见文案同步替换。内部文件名、上游仓库地址、release 文件名保持原样以兼容更新检查与构建脚本。

## 云端接口（已部署）

- 环境：`fantastic-roadrunner-d6a79991458`（上海，PG 模式）
- 网关：`https://fantastic-roadrunner-d6a79991458-1257782065.ap-shanghai.app.tcloudbase.com/api`
- 云函数：`leapcontrol`（`leapcontrol/cloudbase/functions/leapcontrol/`）

| 方法 | 路径 | 说明 | 鉴权 |
| --- | --- | --- | --- |
| GET | `/api/records?vin=` | 拉取该车 vin 的全部行程+充电 | Bearer ADMIN_TOKEN |
| POST | `/api/trips` | 上传一条行程（body 含 `vin`、`id`） | Bearer ADMIN_TOKEN |
| POST | `/api/charges` | 上传一条充电 | Bearer ADMIN_TOKEN |
| POST | `/api/admin/records/delete` | 清理某 vin 的自有云记录（`{vin}`） | Bearer ADMIN_TOKEN |
| GET | `/api/admin/ensure-collections` | 确保基础集合存在 | Bearer ADMIN_TOKEN |
| GET | `/api/health` | 健康检查（公开） | 无 |

**存储隔离**：PG 体验版无法在运行时新建集合，因此自有云记录复用已有的 `trips`/`charges` 集合，用 `__selfhost: true` 标记与 `sh|{vin}|{id}` 的 doc id 前缀，和云端自动采集数据逻辑隔离。按 `vin|id` 幂等（重复上传覆盖同一条），读取时按 `__selfhost` + `vin` 过滤。

## 打包 ipa

本机是 Windows，没有 Xcode，打包走 GitHub Actions 的 macOS runner：

```bash
# 1) 前端检查
cd app && pnpm typecheck && pnpm test && pnpm build

# 2) 通过 REST API 推送源码、触发 .github/workflows/ios-ipa.yml、下载 ipa
#    需 classic PAT（repo + workflow），只从环境变量读取
GH_TOKEN=<PAT> node scripts/publish-ios.mjs
# 断点续跑：RUN_ID=<id> GH_TOKEN=<PAT> node scripts/publish-ios.mjs --watch
```

- workflow 用 `macos-15-intel` / `macos-14` / `macos-15` 三个镜像并行抢队列（`fail-fast: false`），任一出包即可下载。
- `scripts/package-ios.sh` 会构建主 App + `LeapWidget` 小组件，输出 `零控-v<version>-ios.ipa` 到 `app/ios/build/`。
- 产物为**未签名包**，用 AltStore / Sideloadly / 爱思助手选自己的 Apple ID 重签后安装；使用 SideStore 时勾选「Keep App Extensions」以保留桌面小组件。

## 验证状态

- `pnpm typecheck` 通过、`pnpm build` 成功（主 JS ~1.15 MB）。
- 全量测试 170 项中 167 通过（含新增魔搭映射 4 项）；剩余 3 个鸿蒙 release 测试因 Windows 缺 `unzip`/`openssl` 失败，与本次改动无关。（另修正了一处遗留断言：诊断报告标题已随品牌改为「零控」。）
- 云端接口端到端验证通过：上传→拉取字段完整、重复上传幂等、不同 vin 隔离、测试数据已清理。
- 新入口文案与同步状态键已确认编译进 IPA 的 JS bundle。

## iOS 构建修复（iOS 26 API 兼容）

上游 LeapMore 原生 Swift 里有一组 iOS 26 专属功能（后台连续采集 `BGContinuedProcessingTask`、开始/结束记录快捷指令 `IntentModes`、屏幕方向锁 `prefersInterfaceOrientationLocked`），只有 Xcode 26（iOS 26 SDK）才有这些符号；而 workflow 用的是 Xcode 16.4（iOS 18.5 SDK），首次构建在 `pnpm package:ios` 报 `cannot find type 'BGContinuedProcessingTask'` 等 4 类错误。

处理：用 `#if compiler(>=6.2)` 条件编译守卫把这段 iOS 26 功能组排除（Xcode 26 = Swift 6.2，届时自动恢复），涉及 `LeapPlugins.swift`、`TripRecorder.swift`、`LeapTripPlugin.swift`、`RecordingShortcuts.swift`、`VehicleShortcuts.swift` 及 `ios-project.rb` 注入的 AppDelegate 代码。这些功能在 iOS 17/18 本就不可用；本改造的行程/充电同步走 JS 层 selfhost，不受影响。前端 `iosTrip.ts` 已用 `isPluginAvailable('LeapTrip')` 做优雅降级。

## 设置里的「腾讯云同步」入口

路径：**行程 → 记录与数据源 → 数据管理 → 腾讯云同步**。

- **自动同步开关**：默认开启；关闭后不再自动拉取/上传，仍可手动同步一次。
- **上次同步**时间与**云端记录**条数（行程 / 充电）。
- **立即同步**：手动拉取云端记录并合并显示，同时把本地记录推回云端；不受自动同步开关限制。
- 同步失败时显示原因（如「拉取云端记录失败」「N 条记录上传失败」）。
- 状态保存在 `localStorage` 的 `selfhost-status-v2`（`enabled`/`lastSyncAt`/`tripCount`/`chargeCount`/`lastError`），由 `selfhost.ts` 读写、`context.tsx` 接入主数据流。

## 魔搭云端采集数据源（24 小时后台采集，手机关机也照录）

参考 `lpauto-release` 项目的 `lp-tracker-ms`，新增**魔搭创空间（ModelScope）**作为第二种数据源。与腾讯云 selfhost 的区别：

| | 腾讯云 selfhost | 魔搭云端采集 |
| --- | --- | --- |
| 采集端 | 手机 / HA 采集后上传 | 云端服务 24h 轮询零跑只读接口 |
| 手机关机 | 不采集 | **照常采集** |
| 数据方向 | 双向（拉取+上传） | 只读拉取 |
| 免费政策 | 体验版 6 个月一续（活动至 2026-12-30） | 免费 CPU 档长期免费，仅需一次性实名 |

实现：
- `app/src/data/modelsource.ts`：魔搭协议客户端，鉴权头 `X-Tracker-Secret`（非 Bearer），`GET /api/trips`、`GET /api/charge-ledger`、`GET /api/tracks`、`POST /api/trips/stop`；字段映射成零控 `Trip`/`Charge`（魔搭 `start_time_ms`/`distance_km`/`energy_kwh`/`start_soc` 等）；active 行程的 `end_time_ms` 只是最后采样时刻，映射为 `endedAt: null`，App 才会显示为进行中；轨迹点逐段拉取并按 8 并发，失败降级为起终点两点。配置存 `localStorage` 的 `modelscope-config-v1`（`baseUrl` 魔搭 `.ms.show` 域名 / `secret` 即 API_SECRET）。
- `context.tsx`：`recordSource`（`local`/`modelscope`）来源切换，魔搭记录独立存储、不与腾讯云/本地合并；`findTrip`/`findCharge` 兼容 `ms-`/`msc-` 前缀 id 以便详情页查看；新增 `modelscope.stopCurrentTrip()`，结束云端当前行程后自动重新拉取。
- 行程/充电列表页顶部加**来源切换**（本机/腾讯云 ↔ 魔搭云端），魔搭来源可手动刷新、显示错误。设置页「数据管理」加「魔搭云端采集」入口，可填服务地址+密码并测试连通，再点「同步凭据」把本机已登录零跑会话推送到魔搭（单一按钮，不需要二次确认弹窗）。
- **手动结束行程**：行程页与行程详情页都有「结束行程」按钮，带确认弹窗；解决地库无信号时车机状态冻结、行程一直记录的问题。云端同步登记冻结保护，下一段行程须有里程/GPS 位移或驻车挡→行驶挡切换才开新单。
- **腾讯云功能全部移除**：删除 `src/data/selfhost.ts` 与对应测试；`context.tsx` 不再拉取/合并/上传腾讯云记录，也不再暴露 `selfhost` 与 `recordSource`；行程/充电页去掉「本机/腾讯云 ↔ 魔搭云端」来源切换，默认且仅显示魔搭记录；「记录与数据源」页去掉「选择数据源」模块与「腾讯云同步」入口，标题改为「记录设置」。App 内不再出现任何腾讯云配置或同步按钮。

服务端部署（用户自行操作，涉及账号与隐私）：见 `leapcontrol/魔搭部署/魔搭云端采集部署步骤.md` 和 `lp-tracker-ms.zip`（12 个部署文件，从上游官方仓库原样打包）。魔搭免费 CPU 实例空闲会休眠，需配免费 UptimeRobot 每 5 分钟访问 `/health` 保活；零跑凭据用「同步凭据」推给云端，建议用家庭共享副账号避免与手机主账号互踢。

## 本次出包（已验证）

- 最终产物：`leapcontrol/零控-v0.1.13-ios.ipa`（6.6 MB，未签名，SHA256 `dc036c34f40778a526b37288d712611f5bcded8d88bc503560407ea6ccdb27cd`），含魔搭「同步凭据」「结束行程」按钮，且已移除全部腾讯云入口。
- 由 GitHub Actions `iOS IPA` workflow run `50749861697`（`macos-15-intel`）构建；源码 commit `42172ca`，tag `v0.1.13-msonly`。
- IPA 结构校验：bundle id `com.leapcontrol.app`、显示名「零控」、版本 `0.1.13`、`MinimumOSVersion = 15.0`（兼容 iOS 17）、含 App 扩展与 `_CodeSignature`。
- 已确认 JS bundle 内嵌 `/api/trips/stop` 与「结束行程」文案；不再包含 `selfhost-config-v2`、「腾讯云同步」「本机 / 腾讯云」等旧字符串。魔搭地址与管理密码仍需在 App 内手动填写，未写入公开仓库。
- **CORS 修复**：魔搭网关的 CORS 白名单不含 `X-Tracker-Secret`，WebView 的 `fetch` 带该头会被预检拦截（`TypeError: Failed to fetch`，App 显示「无法连接」）。`modelsource.ts` 的 `request()` 改为原生平台走 `CapacitorHttp.request()`（原生网络层无 CORS 限制），Web 仍用 `fetch`。已用真实浏览器复现确认修复有效。
- 验证：`pnpm typecheck` 通过；`tests/modelsource.test.ts` 6/6 通过（字段映射/降级/active 行程/快慢充/默认状态/凭据载荷）；全量 166 项中 163 通过，剩余 3 个鸿蒙 release 测试因 Windows 缺 `unzip`/`openssl` 失败，与改动无关。服务端 Python 文件 `py_compile` 通过，手动结束与冻结保护逻辑已用桩测试验证（冻结旧值不开单、真实位移后开新单）。
- 安装：用 AltStore / Sideloadly / 爱思助手选自己的 Apple ID 重签侧载；SideStore 勾选「Keep App Extensions」保留桌面小组件。

## 增补：魔搭 ⚠️ 字段补齐 + 驻车掉电页面（2026-12-21）

按另一个 App 的行程/充电详情截图核对后，把服务端已存但 App 此前未映射的 ⚠️ 字段补进详情页，并新增驻车掉电页面。服务端 `lp-tracker-ms` 无需改动——这些字段原本就在接口返回里，只改 App 映射与展示。

- **行程详情**（`MoreTripMetrics` / `modelsource.ts`）：新增「最高速度」（优先用服务端 `max_speed_kmh`，比采样更准）、「静止等待」（原零速时长）、「车内最低温 / 最高温」（轨迹点 `interior_temp_c` 采样）。服务端 `/api/tracks` 早已返回 `interior_temp_c`，本次映射成 `interiorTempSamples`。
- **充电详情**（`ChargeDetailContent`）：新增「云端充电统计」分组——上次/本次总里程（`anchor_odometer_km` + `settled_driven_km`）、补能速度（里程差÷充电时长）、最低/最高/平均桶功率与高功率占比（由 5 分钟电量桶 `energy_slices` 换算，桶功率≥峰值 60% 的时长占比，标注为参考值）。
- **驻车掉电页面**（新增 `ParkedDrains.tsx`，路由 `/parked-drains`）：从记录页右上角「驻车」入口进入。顶部本周汇总（归档次数 / 累计待机耗电 / 日均掉电率 / 已同步标记，按电价估算金额），下方每次驻车记录卡片（静置时段、休眠静置标签、静置时长、起止 SOC、电池最低温、掉电幅度、待机耗电≈¥、折算日掉电率）。汇总按本周（周一 00:00 起）口径，记录列表展示最近所有归档（跨周可见，与截图一致）。
- **数据层**：`modelsource.ts` 新增 `GET /api/parked-drains` 拉取、`ParkedDrain` 类型与 `mapParkedDrain`；`context.tsx` 随魔搭同步一并拉取驻车记录并暴露 `modelscope.parkedDrains`。补 3 条单测（⚠️ 字段映射、电量桶、驻车掉电）。
- 验证：`tsc --noEmit` 通过；`modelsource.test.ts` 9/9 通过；用真实浏览器注入模拟魔搭数据确认驻车页面本周汇总与记录卡片渲染正常、无 console 错误。

### 本次出包（已验证，2026-12-21）

- 最终产物：`leapcontrol/零控-v0.1.13-ios.ipa`（6.6 MB，未签名，SHA256 `6b3727ea41f8a6538db382beb1a8a52d8caad854f5af732eeddc22549f1bc0fe`）。
- 由 GitHub Actions `iOS IPA` workflow run `50767334875`（`macos-15-intel`）构建；源码 commit `375bdd2`，tag `v0.1.13-parked-drains`。（`macos-14` job 因 runner 配置不支持失败，不影响产物。）
- IPA 校验：bundle id `com.leapcontrol.app`、版本 `0.1.13`、`MinimumOSVersion=15.0`、含 App 扩展；JS bundle 内确认含「驻车掉电 / parked-drains / 折算日掉电 / 最高桶功率 / 补能速度 / 结束行程」等字符串，且不含腾讯云旧字符串。
- 安装：用 AltStore / Sideloadly / 爱思助手选自己的 Apple ID 重签侧载。

## 增补：详情字段默认展开 + 驻车改为第三 tab（2026-12-21）

- **详情字段默认展开**：用户反馈补充的 ⚠️ 字段藏在「行程数据/充电数据与费用」卡片底部的可折叠区（小横杠），默认收起看不见。`ExpandableMetrics` 新增 `defaultOpen` 参数，行程 `MoreTripMetrics` 与充电 breakdown 均传 `defaultOpen`，一进详情即展开；仍尊重用户手动收起/展开的记忆。另说明：08:04–08:04 的 0km、1 轨迹点行程是地库失联手动结束的空行程，无速度/温度采样，字段即使展开也是「—」，需真实行程才有数据。
- **驻车改为记录页第三 tab**：按用户要求把「驻车掉电」从右上角入口按钮改成与行程/充电并列的第三个 tab，支持左右滑动切换。
  - `pages.tsx` 的 `RecordsPage` tab 类型扩到 `0|1|2`，顶部 `SlidingSelector` 选项改为 `['行程','充电','驻车']`，URL 用 `?tab=parked`；去掉右上角驻车按钮；tab=2 时渲染驻车内容，刷新按钮改走 `modelscope.syncNow`；隐藏不适用的周期选择器。
  - `ParkedDrains.tsx` 拆出 `ParkedDrainsContent`（本周汇总 + 驻车记录卡），供 tab 与独立页（兼容旧链接）共用。
  - `RecordSurfaces.tsx` 的 `Tab` 扩到 `0|1|2`，缓存与视图映射同步更新。
  - `App.tsx` 三 tab 滑动邻居 `recordTabRoute`（行程→充电→驻车，两端接主导航）、预览缓存 tab 类型扩到 2、`RecordSurfaces active` 传 `recordTabIndex`。
- 验证：`tsc --noEmit` 通过；`modelsource.test.ts` 9/9；CDP 浏览器确认三 tab 渲染、点击驻车 tab、键盘方向键与鼠标水平滑动切换均正常，无 console 错误。全量 169 项 166 通过，3 个鸿蒙 release 测试因 Windows 缺 unzip/openssl 失败（与改动无关）。

### 本次出包（已验证，2026-12-21）
- 最终产物：`leapcontrol/零控-v0.1.13-ios.ipa`（6.6 MB，未签名，SHA256 `857008de5e36dbd06aaaedd64af9dc4b5f55d1f62953084fd714ec71c35373e8`）。
- GitHub Actions run `50772244827`（tag `v0.1.13-three-tabs`，commit `7b58090`），macos-15-intel job success 产出 IPA（macos-15/macos-14 job 因 runner 配置失败/排队，不影响产物）。
- IPA 校验：bundle id `com.leapcontrol.app`、版本 `0.1.13`、iOS 15.0+；含 `tab=parked`/驻车/云端充电统计/最高速度/车内最低温/结束行程 等字符串，无腾讯云旧字符串。

## 增补：蓝牙钥匙认证对齐壹跑协议（2026-12-21，v0.1.14）

- 现象：用户实测扫描到车机蓝牙、点击后被车端拒绝（`车辆拒绝了蓝牙钥匙认证`）。对照 `小零助手.ipa`（bundle id `top.dreamforge.leapmotor`，壹跑）及其开源源码 `superchainyd/yipao` 后，确认认证帧字段与官方 1.22.66 口径不一致。
- 根因（iOS/Android 同一处协议实现）：
  1. 认证末尾的 `supportsButton` 位写死为 `0`，官方实车要求固定为 `1`。
  2. 协议 `minor >= 9` 时，总开关位是 `isEnabled=1`；配置帧里之前误写成 `autoUnlock || autoLock`，首次只绑定手动控车时变成 `0`。
  3. 认证文本只取 `plainText` 的前 6 个字段，丢弃了后续字段；官方实现是保留完整 `plainText`，只替换 `[1]=accountId`、`[2]=deviceId`。
  4. 认证帧没有按 `minor` 区分字段数：`minor >= 9` 应 4 个标志位，`minor < 9` 只有 2 个标志位；之前固定发 4 位。
- 修复：
  - `app/native/ios/VehicleKeyProtocol.swift`、`app/native/android/VehicleKeyProtocol.java` 的 `authenticate()` 按 `minor` 生成标志位，`minor>=9` 使用 `1;autoLock;autoUnlock;1`，`minor<9` 使用 `legacyPassiveEnabled;autoLock`；保留完整证书字段并只替换账号/设备号。
  - `configurationBody()` 的 `minor>=9` 配置改为 `1;autoLock;autoUnlock;1`。
  - 调用处传入实测/已保存的 `minor`（iOS `link.minor`、Android `key.minor()`）。
  - iOS 拒绝帧新增 `resultCode` 解码与文字说明，便于后续定位（如 `验签不通过`、`参数解析错误`）。
- 验证：`npm run typecheck` 通过；`npm test` 166/169，3 个失败仍是 Windows 缺 `unzip/openssl` 的鸿蒙 release 用例，与本次改动无关。
- 补充对照：用户后续提供的 `nnkk000023/lingpaozhikong-ios` 开源实现中，`BLECrypto.swift` 会话密钥派生、`BLEFrameCodec.swift` 认证帧（完整 plainText 只替换 `[1]/[2]`、`minor>=9` 四位标志、尾部 `[0x01,0x09]`、UInt16 长度）与本次修复一致；`stephenwang1011/lpauto-release` 为闭源发行仓库，无可分析 BLE 源码。事件帧长度字段仍按壹跑 iOS 实车抓包口径（0xAC 4 字节长度、messageType 在 offset 5）处理。
- 出包与交付：commit `b6ff898` / tag `v0.1.14-bluetooth-key`，Actions run `50786371588`；macos-15-intel artifact `LeapControl-iOS-macos-15-intel`（zip SHA256 `0b192c27d43171fee2deb9ac23d17848d83c5e5d7016b6f30ecba4c7ec10fdc6`）解出 `leapcontrol/零控-v0.1.14-ios.ipa`，IPA SHA256 `fed6fcff132bf4ffe548f274017759bd1bf1e2727d67066612279015ebfcbe43`，bundle id `com.leapcontrol.app`、版本 `0.1.14`（build 37）、iOS 15.0+。待实机复测。

## 增补：驻车页补齐时间范围筛选（2026-12-21，v0.1.15）
- 用户反馈：行程、充电 tab 右上角有「最近一次 / 本周 / 本月 / 全部」下拉，驻车 tab 没有，需要补齐。
- 改动：
  - `app/src/features/records/pages.tsx`：顶部筛选按钮改为三个 tab 都显示，驻车 tab 的 aria 标签写「驻车时间范围」，与行程/充电共用 `m.recordPeriod`。
  - `app/src/features/records/ParkedDrains.tsx`：驻车汇总与列表不再固定为本周/全部，改为按 `periodStart(m.recordPeriod)` 过滤；`recent` 只显示最新一次驻车归档；有云端记录但当前时段为空时提示「该时段暂无驻车记录。」。
- 验证：`npm run typecheck` 通过；`npm run build` 通过；`npm test` 166/169，3 个鸿蒙 release 用例仍因 Windows 缺 `unzip/openssl` 失败，与本次改动无关。
- 版本：`0.1.15`，build 38。

## 增补：iOS 蓝牙钥匙补系统定位权限（2026-12-21，v0.1.16）
- 用户反馈：其他第三方车控 App 使用蓝牙数字钥匙时会申请系统定位权限，用于后台自动感应解锁。
- 说明：Android 端本来就会在蓝牙钥匙场景申请 `ACCESS_FINE_LOCATION`（或 Android 12+ 的「附近设备」权限），并检查系统定位开关；iOS 端此前刻意移除了定位权限，只保留蓝牙权限 + `bluetooth-central` 后台模式。
- 改动：
  - `app/scripts/ios-project.rb`：恢复 `NSLocationWhenInUseUsageDescription` / `NSLocationAlwaysAndWhenInUseUsageDescription`，并把 `location` 加回 `UIBackgroundModes`。
  - `app/native/ios/VehicleBluetoothPlugin.swift`：新增 `requestLocationAccess` 原生方法；开启自动解闭锁时请求「始终允许」定位；用 `CLLocationManager.significantLocationChangeMonitoringAvailable()` 的显著位置变化监听唤醒后台蓝牙钥匙扫描，不持续 GPS；关闭钥匙或非自动模式自动停止监听。
  - `app/src/features/vehicle/vehicleBluetooth.ts`：iOS 且启用自动解闭锁时调用 `requestLocationAccess()`；拒绝权限不影响手动蓝牙钥匙。
- 验证：`npm run typecheck` / `npm run build` 通过；Swift 由 GitHub Actions 的 Xcode 构建验证。
- 版本：`0.1.16`，build 39。
- 出包与交付：commit `d3d0fdf` / tag `v0.1.16-location-wake`，Actions run `50791299209`；macos-15-intel artifact `LeapControl-iOS-macos-15-intel`（zip SHA256 `dbdf14853ed31843bb2c099cfdcb349a239fa107663c8007e671eeb38e519547`）解出 `leapcontrol/零控-v0.1.16-ios.ipa`，IPA SHA256 `13f83a4e9a3d11a955b53fc4c15e683920587ca6e2c8535012fff5c6df09509d`。IPA 内 Info.plist 已确认含 `NSLocationWhenInUseUsageDescription` / `NSLocationAlwaysAndWhenInUseUsageDescription`，`UIBackgroundModes = processing, bluetooth-central, location`；二进制含 `requestLocationAccess`，构建 JS 含驻车筛选与定位请求逻辑。
- 驻车筛选出包：v0.1.15（commit `c211239` / tag `v0.1.15-parked-period`，run `50789969165`）已构建通过，其改动已包含在 v0.1.16 中，最终交付以 v0.1.16 为准。

## 增补：蓝牙钥匙 resultCode=9 参数解析错误修复（2026-12-21，v0.1.17）
- 用户反馈：安装 v0.1.16 后实机测试，蓝牙钥匙认证被车机拒绝，提示 `resultCode=9`（参数解析错误）。
- 根因定位（对照壹跑 `superchainyd/yipao` 与 `nnkk000023/lingpaozhikong-ios` 源码逐字段比对）：
  - 认证文本结构、密钥派生、帧头、标定字符串、标志位口径均与两个参考项目一致，不是这些环节出错。
  - 真正差异在**协议版本 minor 的判定**：车机是 1.9 协议，认证文本需要 4 个开关字段（`1;autoLock;autoUnlock;1`）；而当前实现在广播未提供 `000001xx` 版本 UUID 时把 minor 默认成 8（`modern ? 9 : 8`），只发 2 个开关字段，车机按分号解析参数时字段数不符 → `resultCode=9`。
  - iOS 的 CoreBluetooth 扫描响应经常省略 service UUID，导致拿不到版本 UUID；非 C10/C16 车型（modernCar=false）必然落到 8。壹跑对此明确处理：`resolvedProtocolMinor` 拿不到版本时绝不隐式降级为 1.8，而是拒绝认证并联网查询；无独有偶，其注释直接写明「Missing advertisements are not 1.8 evidence」。
- 修复：
  - `app/native/ios/VehicleBluetoothPlugin.swift`：初始 minor 默认由 `modern ? 9 : 8` 改为 `9`，永不隐式降级；广播/已保存记录若有明确版本仍优先采用。
  - 兼容已绑定（旧记录 minor=8）用户：认证阶段收到 `resultCode=9` 且 `minor<9` 时，自动升级 minor 到 9 并重发认证帧一次，同时把升级后的 minor 持久化；认证帧发送抽成 `sendAuthentication(_:)` 便于重发；拒绝帧解析保留 `resultCode` 诊断。
  - `app/native/ios/VehicleKeyProtocol.swift`：`authenticate()` 增加账号/设备号分号校验，防止注入的账号/设备含分号导致车机按分号解析错位（同为 code9 诱因）。
  - `app/native/android/VehicleKeyConnection.java`：初始 minor 默认同步改为 `9`（Android 侧本来就有账号分号校验和广播版本提取）。
- 验证：`npm run typecheck` / `npm run build` 通过；Swift 由 GitHub Actions Xcode 构建验证。
- 版本：`0.1.17`，build 40。
- 出包与交付：commit `5a578c6` / tag `v0.1.17-bt-minor`，Actions run `50796267956`；macos-15-intel artifact `LeapControl-iOS-macos-15-intel`（zip SHA256 `0444772f081062d251a600c68e4ff265778337d70e8d7cd08afe8ecce162f7b2`）解出 `leapcontrol/零控-v0.1.17-ios.ipa`，IPA SHA256 `7fcfc6d978ff07024fd6badffe07827fefb93d5f2625b9a1b223e5710b203952`，bundle id `com.leapcontrol.app`、版本 `0.1.17`（build 40）、iOS 15.0+，`UIBackgroundModes=processing,bluetooth-central,location`。二进制已确认内嵌 `authenticationRetried` / `sendAuthentication` / `参数解析错误` / `requestLocationAccess`。待实机复测。

## 增补：拒绝帧双口径兼容 + 双向版本重试（2026-12-21，v0.1.18）
- 用户反馈：安装 v0.1.17 后实机测试仍提示「车辆拒绝了蓝牙认证」，且**没有 resultCode**。
- 二次定位：
  - 当前代码的 `.rejected` 分支理论上必带 resultCode（payload 至少 1 字节），"无错误码"说明拒绝帧可能没被解析成 `.rejected`。
  - 对照两个参考项目发现 `AA AC` 事件帧存在两套口径：壹跑按 4 字节小端声明长度、`messageType=bytes[5]`；lingpao 按 2 字节声明长度、`eventType=payload[0]`（bytes[10]）。当前实现只支持壹跑口径，若车机按 lingpao 口径返回则事件类型识别错位。
  - 另一个可能：v0.1.17 的 minor 单向重试只做 8→9；若车机实为 1.8 而默认已按 9 认证，则不会降级。
- 修复：
  - `app/native/ios/VehicleKeyProtocol.swift` / `app/native/android/VehicleKeyProtocol.java`：事件帧长度统一按低 2 字节读取（兼容两种口径，拒绝帧 payload < 65535）；事件类型同时识别 `bytes[5]` 与 `payload[0]`；`VehicleKeyFrame.rejected` / `Frame` 携带原始帧字节。
  - `app/native/ios/VehicleBluetoothPlugin.swift` / `app/native/android/VehicleKeyConnection.java`：拒绝提示附带 `resultCode` 与**原始回执十六进制**（无码时也显示原始帧）；认证阶段 `code9` 改为**双向翻转 minor**（9↔8）重试一次并持久化，覆盖车机实为 1.8 或 1.9 两种误判。
- 验证：`npm run typecheck` / `npm run build` 通过；Swift/Java 由 GitHub Actions 构建验证。
- 版本：`0.1.18`，build 41。
- 出包与交付：commit `9783b0f` / tag `v0.1.18-bt-frame`，Actions run `50804614712`；macos-15-intel artifact `LeapControl-iOS-macos-15-intel`（artifact id `17440205347`，zip SHA256 `bb790f9a9bc98143531cfab321b4b27b7251be756d51833e5fc74d6187df0daa`）解出 `leapcontrol/零控-v0.1.18-ios.ipa`（6,968,330 字节，IPA SHA256 `d4dae3e1273a7b0e0f7238cff5e36fa8a24d5de43eb3e586da427c5259fde4c4`），bundle id `com.leapcontrol.app`、版本 `0.1.18`（build 41）、iOS 15.0+，`UIBackgroundModes=processing,bluetooth-central,location`。二进制已确认含 `无错误码`/`authenticationRetried`/`sendAuthentication`/`参数解析错误`/`requestLocationAccess`。待实机复测；若仍拒绝，错误提示会带 resultCode 与原始回执十六进制，可直接据此定位。

## 增补：全链路诊断轨迹上报（2026-12-21，v0.1.19）
- 用户反馈：安装 v0.1.18 后，扫描到车机、点击设备后「没有任何反应」——车机列表消失，过一会回到「重新连接」按钮，无错误提示。
- 判定：v0.1.18 的改动只在拒绝帧解码与重试，未碰连接建立与扫描；"点了没反应"说明底层连接跑完一圈后 `close()` 了但失败原因没显示。协议字段已连续 5 版盲改未果，停止猜测，改为先拿完整链路数据。
- 修复（诊断版）：
  - `app/native/ios/VehicleBluetoothPlugin.swift`：新增 `trace` 环形缓冲（最多 24 条），在连接设备、发起 central.connect、didConnect、发现服务/特征、认证帧发送、收到回执（含前 48 字节 hex）、解码帧数、加密回执明文、认证通过、拒绝帧（code + 原始 hex）、关闭原因等各阶段埋点。`getSession` 在任一状态下返回 `diagnostic` 字段（轨迹用 ` | ` 拼接）。
  - `app/src/features/vehicle/vehicleBluetooth.ts`：`VehicleSession` 增 `diagnostic` 字段，新增 `keyDiagnostic` 状态由 `getSession` 回填并暴露。
  - `app/src/features/vehicle/BluetoothKeyCard.tsx` / `app/src/app.css`：非演示模式、未连接且存在诊断时，卡片顶部显示 `.bt-diagnostic` 块（长按可复制），便于用户一次性发回完整链路。
- 验证：`npm run typecheck` / `npm run build` 通过；构建产物含「蓝牙诊断」「长按可复制」；Swift 由 GitHub Actions Xcode 构建验证。
- 版本：`0.1.19`，build 42。
- 出包与交付：commit `28624d3` / tag `v0.1.19-bt-diagnostics`，Actions run `50811689131`；macos-15-intel artifact `LeapControl-iOS-macos-15-intel`（artifact id `17442039718`，zip SHA256 `c1bd7ee0c307dfacc3ff88f13bf8f9616b8bf1feea610d7072594b33f588d180`）解出 `leapcontrol/零控-v0.1.19-ios.ipa`（6,972,951 字节，IPA SHA256 `ec067490bdb0f375c01bfb26e22b85c9e5a3394f228665c8f5226d3816e6fde9`），bundle id `com.leapcontrol.app`、版本 `0.1.19`（build 42）、iOS 15.0+，`UIBackgroundModes=processing,bluetooth-central,location`。二进制已确认含 Swift 埋点字符串（`认证帧已发送`/`收到回执`/`记录`），JS bundle 含「蓝牙诊断」「长按可复制」。待用户实机复测：点设备连接后，把卡片顶部「蓝牙诊断」块的内容（长按复制）发回即可一次定位。

## 增补：车况改为手动刷新（2026-12-22，v0.1.20）
- 用户反馈：每次打开 App 都会自动刷新车机状态，增加车辆电耗。要求改为仅手动刷新才更新，否则显示上次刷新的车况。
- 定位：车况由 `cloudState` 查询驱动，原先有三重自动触发——`refetchOnWindowFocus: 'always'`（App 回前台）、`refetchInterval: 30_000`（持续轮询）、默认 `refetchOnMount`（数据过期即拉）；另有两个隐藏路径：`focusManager.subscribe` 在失败时聚焦自动重拉、原生采样结束后的 `invalidateQueries`；「保持哨兵」的 `SentryCheck` 每次进前台也会强制 `readVehicleReport()`。
- 修复：
  - 新建 `app/src/data/cloud/stateCache.ts`：按 `账号:车辆ID` 把上次车况与本机刷新时间存入 localStorage，提供读/写/按车清除/全部清除；异常和旧格式一律忽略。
  - `app/src/features/context.tsx`：`cloudState` 用 `initialData` + `initialDataUpdatedAt` 直接填充上次车况；设 `staleTime: Infinity`、`refetchOnMount/WindowFocus/Reconnect: false`、`refetchInterval: false`，彻底关闭自动查询；删除聚焦自动重试与原生采样结束后的 invalidate；成功查询后写回本地缓存；退出登录清空缓存。`refresh()` 仍走 `refetch()`，手动按钮照常工作。
  - `app/src/features/vehicle/useLiveSentry.ts`：保持哨兵检查改为只读缓存车况（其自带 30 分钟新鲜度校验，过期自动跳过），不再强制联网查询。
  - `app/src/features/vehicle/Home.tsx` 刷新按钮加「手动刷新车况」提示；`settings/pages.tsx` 故障诊断说明同步改为手动刷新口径。
- 验证：`npm run typecheck` / `npm run build` 通过；新增 `tests/state-cache.test.ts` 2/2；全量 171 项 168 通过（3 个鸿蒙 release 用例在 Windows 因缺 unzip/openssl 失败，与改动无关）。
- 版本：`0.1.20`，build 43；commit `a46d257` / tag `v0.1.20-manual-refresh`。
- 出包与交付：Actions run `50981908495`，macos-15-intel artifact id `17515441926`（zip SHA256 `5117a4130bae584e97c5bc2115aaee24c8b8bd445b41d2d2b71c0af09e1a9f89`）解出 `leapcontrol/零控-v0.1.20-ios.ipa`（6,972,926 字节，IPA SHA256 `016c04b3fdf7056fd4c8aca752b147419c65c32cc9eb5206de9a54cd84a37217`），bundle id `com.leapcontrol.app`、版本 0.1.20（build 43）、iOS 15.0+，`UIBackgroundModes=processing,bluetooth-central,location`。JS bundle 已确认包含「手动刷新车况」与 `leapmore.last-car-state:` 缓存键。

## 增补：蓝牙钥匙接入云端真实协议版本与距离标定（2026-12-22，v0.1.21）
- 背景：yipao 源码分析确认，之前 5 版盲改认证帧字段方向错；真正缺的是云端下发的①协议版本、②距离标定（③快速重连 AA EE 暂未做）。核实魔搭服务端与 App 侧凭据/签名能力后，选择 App 直连方案（复用证书接口同款凭据与动态 host，不新增登录链路、不改魔搭）。
- 改动：
  - `app/src/data/cloud/LiveClient.ts`：新增 `fetchBLEProtocolMinor()`（POST `{appCenter}/carownerservice/v3/api/commoninfo/sync`，老链路签名，取 `data.list[0].bluetoothInfo` 末段版本，`cloudProtocolMinor` 口径 major>1 或 minor>=9→9）与 `fetchBLECalibration()`（POST `{globalHost}/app/app-global-service/v3/api/bluetoothkey/getAnchorPoint/calibrateParams`，新网关签名，取 `data.anchorPointParams` 并校验 4 段格式）。两者在 `getBluetoothKey()` 里 best-effort 调用，失败降级、不阻断证书获取；作为可选字段 `protocolMinor`/`calibrationText` 随 ticket 下传。
  - `app/src/features/vehicle/vehicleBluetooth.ts`：`enrollKey({ ...ticket, ... })` 自动透传新字段，无需改动。
  - iOS `VehicleBluetoothPlugin.swift`：`VehicleKeyEnrollment`/`Link` 加 `calibration`/`minorFromCloud` 字段（可持久化、旧记录默认 nil/false）；enroll 时云端 `protocolMinor` 优先于广播推断；扫描处广播版本不再覆盖云端版本；code9 翻转时清 `minorFromCloud` 并保留标定；认证/确认保存均透传标定。
  - iOS `VehicleKeyProtocol.swift`：`authenticate` 增加 `calibration` 参数；新增 `calibrationText(_:zone:)` 校验并按感应区档位应用（默认档保留云端解锁标定，较近/较远用 04/07），非法或缺失时回退写死值。
  - Android `VehicleKeyConnection.java`：`Credential` record 加 `calibration`/`minorFromCloud` 并持久化（encode/decode/fromCall/withMode/withMinor/withZone/confirmed 全构造点同步）；云端 `protocolMinor` 优先、扫描广播不覆盖；认证传入标定。
  - Android `VehicleKeyProtocol.java`：新增带 `cloudCalibration` 的 `authenticate` 重载与 `calibrationText()` 校验应用（旧重载保留），认证优先用云端标定、否则写死值。
  - 同步更新 `native/android-test` 两处 Credential 构造点（补 `null, false`）。
- 验证：`npm run typecheck` / `npm run build` 通过；全量 171 项 168 通过（3 个鸿蒙 release 用例在 Windows 因缺 unzip/openssl 失败，与改动无关）；原生 Swift/Java 由 GitHub Actions Xcode 构建验证。
- 版本：`0.1.21`，build 44。
- 出包与交付：Actions run `51004707293`，macos-15-intel artifact id `17524920530`（zip SHA256 `3878153eeb498df413dd032ccdce83806b9aaf3bf5e399a33b970478e3622d8d`）解出 `leapcontrol/零控-v0.1.21-ios.ipa`（6,977,000 字节，IPA SHA256 `6dbafc2b03e515b0f906e4c9f21f5b2f109a685099993abdc434fddac12c49a0`），bundle id `com.leapcontrol.app`、版本 0.1.21（build 44）、iOS 15.0+，`UIBackgroundModes=processing,bluetooth-central,location`。已确认 JS bundle 含两个云端接口路径与 `protocolMinor`/`calibrationText`，Swift 二进制含 `minorFromCloud`/`calibrationText`。

## 增补：行程详情地图轨迹回放（2026-12-22，v0.1.22）
- 用户诉求：参照 lpauto-release 的 trip-track-demo 动图，以及魔搭创空间「行程轨迹工作台」的回放效果，改造行程详情页地图轨迹呈现。
- 现状基础：AmapView 已有高德深色底图、按速度分色轨迹、起终点标记与选点交互；`tripTimeline()` 已逐点算好速度/SOC/累计里程，数据齐全。默认底图沿用「跟随系统」。
- 改动：
  - 新增 `app/src/features/records/TripPlayback.tsx`：回放状态 hook `useTripPlayback`（requestAnimationFrame 按真实行程时长推进，倍速 ×5/×15/×30/×60 对齐魔搭工作台；播放到终点自动停；拖动进度条定位）与控制条（播放/暂停、进度、实时 速度/电量/里程、倍速、跟随车、全览）。
  - 新增 `app/src/features/records/playbackMath.ts`：`interpolateAt()` 按时间戳在轨迹点间线性插值，车标平滑移动、速度同步插值；端点钳制、速度缺失回退、同时间戳防除零。
  - `AmapView.tsx`：新增 `playbackAt`/`playbackFollow`/`fitSignal` 三个 props；SVG 上绘制带速度读数的绿色车标（大圆点+halo+km/h）；回放时车标接近视口边缘自动平移跟随；`fitSignal` 变化触发 fit 整段路线（全览）。保留原选点交互，回放时点轨迹会停止回放。
  - `pages.tsx` 的 `TripDetailContent`：接入回放 hook 与控制条；回放与手动选点互斥；全览会清除回放/选点状态。
  - `app.css`：新增 `.trip-playback*` 与 `.amap-playback-*` 样式，复用现有主题变量。
- 验证：`npm run typecheck` / `npm run build` 通过；新增 `tests/playback-math.test.ts` 6/6；全量 177 项 174 通过（3 个鸿蒙 release 用例在 Windows 因缺 unzip/openssl 失败，与改动无关）。构建产物已确认含「播放回放/全览轨迹/trip-playback-*」字符串。
- 版本：`0.1.22`，build 45。
- 出包与交付：Actions run `51028382984`，macos-15-intel artifact id `17535116172` 解出 `leapcontrol/零控-v0.1.22-ios.ipa`（6,979,160 字节，IPA SHA256 `eab49d04aa493ebbba7f3981b6bf7813dbd87fadd0dae9c70b46ed3ae1164b73`），bundle id `com.leapcontrol.app`、版本 0.1.22（build 45）、iOS 15.0+，`UIBackgroundModes=processing,bluetooth-central,location`。已确认 JS bundle 含「播放回放/暂停回放/全览轨迹/回放时跟随车辆/回放进度」与 `trip-playback`/`amap-playback-car` 等新字符串。

## 增补：驻车条数统计与充电空态清理（2026-12-22，v0.1.23）
- 用户反馈：驻车页顶部缺统计项（应按旁边时间选择项统计并展示条目）；充电无记录时仍显示「当前已关闭采样，可选择数据源开始记录」和「选择数据来源」按钮，与实际只用魔搭数据源不符。
- 改动：
  - `app/src/features/records/ParkedDrains.tsx`：抽出 `visibleParkedDrains(drains, period)`，把「按时间范围筛选 + 最近一次只取最新一段」统一成单一口径，汇总卡与条目列表共用。
  - `app/src/features/records/pages.tsx`：记录类型切换标签改为动态 `驻车 (N)`；N 由 `visibleParkedDrains()` 按当前时间范围计算，顶部统计与下方条目/汇总实时一致。
  - `EmptyRecords()` 删除旧数据源分支及按钮，空态只保留图标 + 「暂无行程/充电记录」。
- 验证：`npm run typecheck` / `npm run build` 通过；全量 177 项 174 通过（3 个鸿蒙 release 用例在 Windows 因缺 unzip/openssl 失败，与改动无关）。
- 版本：`0.1.23`，build 46；commit `a5aadc2` / tag `v0.1.23-record-ui`。
- 出包与交付：Actions run `51032117261`，macos-15-intel artifact id `17534479291` 解出 `leapcontrol/零控-v0.1.23-ios.ipa`（6,978,892 字节，IPA SHA256 `34bee50db3fa6970fd33ce9fb675da0a9d78f578af0b61fb7373ab90f21fb96f`），bundle id `com.leapcontrol.app`、版本 0.1.23（build 46）、iOS 15.0+，`UIBackgroundModes=processing,bluetooth-central,location`。已确认 JS bundle 含「暂无充电记录」与「驻车 (」。

## 增补：驻车汇总行与行程回放遥测面板（2026-12-22，v0.1.24）
- 用户反馈：驻车不要用标签括号计数，要和行程/充电一样有一行汇总行（归档次数、累计待机耗电、日均掉电率），汇总与明细参照截图设计；行程详情回放参照魔搭工作台，车标用三角形并在上方显示速度，功率/温度/速度用曲线，其他数据在状态板呈现。
- 改动：
  - `RecordSummary.tsx` 新增 `ParkedSummary()`，复用行程/充电的 `period-summary` 汇总行结构，驻车三项指标配色沿用截图（耗电绿、掉电率橙）；`ParkedDrains.tsx` 始终渲染该汇总行，标题恢复为「驻车」，不再在标签里显示 `(N)`。
  - `measurements.ts` 的 `TrackSample` 扩展 `voltage/current/power/batteryTemp/interiorTemp`，`Trip` 新增 `telemetry`；`modelsource.ts` 把魔搭轨迹点 `voltage_v/current_a/battery_temp_c/interior_temp_c` 映射进遥测，并按 `V×A/1000` 算功率（保留充放电正负号）；`tripTimeline()` 合并遥测，无需额外网络请求。
  - `AmapView.tsx` 回放车标改为绿色三角形 + 上方速度胶囊；`TripPlayback.tsx` 底部读数改为 速度/SOC/功率/电池温度。
  - 新增 `PlaybackTelemetry.tsx`：速度、功率、电池温度三条曲线（带回放游标、当前值、区间），下方状态板显示电压、电流、功率、电池温度、车内温度、电量、里程、时刻；`app.css` 补充对应样式。
- 验证：`npm run typecheck` / `npm run build` 通过；全量 177 项 174 通过（3 个鸿蒙 release 用例在 Windows 因缺 unzip/openssl 失败，与改动无关）。
- 版本：`0.1.24`，build 47；commit `d12a800` / tag `v0.1.24-telemetry`。
- 出包与交付：Actions run `51047846650`，macos-15-intel artifact id `17541429893` 解出 `leapcontrol/零控-v0.1.24-ios.ipa`（6,980,130 字节，IPA SHA256 `c8b92aa13833229080b81d0a8dfd572d1178f8c6b7c03d301d09bda9a766b651`），bundle id `com.leapcontrol.app`、版本 0.1.24（build 47）、iOS 15.0+，`UIBackgroundModes=processing,bluetooth-central,location`。已确认 JS bundle 含「轨迹曲线/电池温度/日均掉电率/累计待机耗电」与 `trip-telemetry`/`amap-playback-triangle` 等新字符串。

## 增补：回放控制条布局与曲线选点（2026-12-22，v0.1.26）
- 用户反馈：控制条倍速与实时数据固定成两行，按钮不能上下跳动；曲线增加电量；三角形顶角指向行车方向；去掉底部原「行程采样」信息栏；曲线下方电压/电流/里程移到进度条下方，重复项取消。随后追加：拖轨迹要同步实时数据与曲线，拖曲线也要同步轨迹与实时数据。
- 改动：
  - `TripPlayback.tsx` 重排为 播放/进度、7 项实时读数、倍速+工具 三块，CSS 用 grid 固定读数行与倍速行，读数增加电压/电流/里程；`app.css` 同步调整。
  - `PlaybackTelemetry.tsx` 新增电量曲线，曲线下只保留车内温度与时刻；`pages.tsx` 移除行程详情底部 `RecordFaces` 的采样曲线栏。
  - `playbackMath.ts` 新增 `headingAt()` 按轨迹段求航向；`AmapView.tsx` 三角形按航向旋转（速度胶囊保持水平）；新增单测。
  - 双向联动：地图 `onRouteSelect` 在回放态直接 `playback.seek()`；曲线 SVG 支持 pointer 按下/拖动按横向比例换算时间并 `onSeek()`，地图车标、进度条读数、四条曲线同步。
- 验证：`npm run typecheck` / `npm run build` 通过；test 175/178（3 个鸿蒙用例为既有 Windows 缺工具失败）。
- 版本：`v0.1.25` 为中间布局版本（commit `56a7877`）；最终版本 `0.1.26`，build 49，commit `d630271` / tag `v0.1.26-scrub-sync`。
- 出包与交付：Actions run `51054452341`，macos-15-intel artifact id `17545042407` 解出 `leapcontrol/零控-v0.1.26-ios.ipa`（6,980,303 字节，IPA SHA256 `f9be43751f13fb47102256d83668c08a91cb1cb878ffa62539c55eabbbe6c0fa`），bundle id `com.leapcontrol.app`、版本 0.1.26（build 49）、iOS 15.0+，`UIBackgroundModes=processing,bluetooth-central,location`。已确认 JS bundle 含 `trip-playback-actions`/`trip-playback-tools`、「轨迹曲线/电量 · 电池温度/车内温度/可拖动选点」，且旧「行程采样」栏文案已移除。

## 增补：回放面板精简（2026-12-22，v0.1.27）
- 用户反馈：曲线下方的车内温度、时刻也删掉；倍速最右两个图标按钮删掉；滑动曲线不要触发「导出轨迹」。
- 改动：`PlaybackTelemetry.tsx` 删除曲线下状态板；`TripPlayback.tsx` 移除跟随/全览按钮及相关 props；`pages.tsx` 去掉 `playbackFollow`/`fitSignal` 状态，并在行程详情左滑手势排除列表中加入 `.trip-playback`、`.trip-telemetry`，避免曲线拖动误触导出；`app.css` 清理相应样式。
- 验证：`npm run typecheck` / `npm run build` 通过；test 175/178（3 个鸿蒙用例为既有 Windows 缺工具失败）。
- 版本：`0.1.27`，build 50，commit `d787879` / tag `v0.1.27-playback-trim`。
- 出包与交付：Actions run `51058059478`，macos-15-intel artifact id `17547945428` 解出 `leapcontrol/零控-v0.1.27-ios.ipa`（6,979,879 字节，IPA SHA256 `eb94d3ea6ab991b1b751ee18c61c42ac47e137a0077676109735538bb0a7fe91`），bundle id `com.leapcontrol.app`、版本 0.1.27（build 50）、iOS 15.0+，`UIBackgroundModes=processing,bluetooth-central,location`。已确认 JS bundle 中 `trip-telemetry-board`/`trip-playback-follow`/`trip-playback-tools` 均已移除，`trip-playback-rates` 与「可拖动选点」保留。

## 增补：魔搭驻车/温度算法、v0.2.0 蓝牙差异评估与首页车窗修复（2026-12-23，v0.1.28 / 魔搭 6.0.4）
### 魔搭服务端 `lp-tracker-ms` 6.0.4（需覆盖上传 12 个文件并重启创空间）
- 问题：22→23 日长时驻车掉约 2 km 续航却显示「暂无长时驻车掉电记录」；22 日电池最低温未更新；胎压为空属本车无 TPMS 自动采集的正常现象。
- 根因：`poller.py::_flush_watch` 门槛 `soc_drop < 0.8` 与 `db.py::record_parked_drain` 门槛 `soc_drop < 0.5` 过高（2 km ≈ 0.4~0.5% SOC）；且只有发车/插枪或满 24h 且 ≥1.5% 才落盘。每日健康快照 `_observe_daily_health_snapshot` 强制 `effective_driving`，驻车态即使有 `min_battery_temp_c` 也直接跳过，同日刷新还要求降温 ≥1.0°C。
- 修复：门槛统一降至 0.3%，长时驻车每 6 小时按同一 `start_ts_ms` 幂等刷新一次；电池最低温改为行车/驻车/充电共同取自然日最低，同日 0.05°C 变化即更新；弹窗注明胎压未上报显示 `--` 不影响温度记录。
- 产物：`leapcontrol/魔搭部署/lp-tracker-ms.zip`（6.0.4，12 个根目录文件）；模拟验证 12 小时 61.6→61.1% 掉电与 6.0→2.5°C 温度快照均正确。

### v0.2.0 源码蓝牙钥匙算法对比（附件 `LeapMore-v0.2.0-source.zip`）
- 结论：**不可整体替换**。v0.2.0 的蓝牙更新集中在「个人后端完整配对」的授权签发、原机续用与诊断（`VehicleKeyGrant.swift`、`VehicleKeyDiagnostics.swift`、`PairedVehicle*`、`keyDiagnostics.ts`、`docs/backend-bluetooth.md`），文档明确写明云端签发与近车认证仍待实车验证；其手机直连认证反而回退了本项目 v0.1.21 已落地的云端真实 minor/标定、完整 plainText、`supportsButton=1`、事件帧双口径与 resultCode 诊断。
- 可直接复用的一项：`VehicleKeyProtocol.protocolMinor(_ uuid:)` 同时兼容 CoreBluetooth 短服务 UUID（`0109`）与完整 128 位形式；已移植到本项目 `VehicleBluetoothPlugin.swift`。
- 诊断记录思路（区分手动/自动连接、只记编译期标签与错误码）与本项目 v0.1.19 全链路 trace 等价，无需重复搬运。

### 首页车窗控制不可点选（v0.1.28）
- 根因：v0.1.20 改为手动刷新并缓存车况后，超过 30 分钟进入 `stale`；`controls.tsx` 的 `canToggleWindow` 额外要求 `model.scenario !== 'stale'` 与 `windowPosition !== 'unknown'`，导致仅车窗按钮置灰（车门/后备箱/遮阳帘不受此限）。另 `LiveClient.mapState` 要求四路车窗信号齐全才判定 `windowOpen`，缺报一路即永久未知。
- 修复：`canToggleWindow` 仅受 `cmd.reason('window')`（授权/行驶态/停车挡）约束；`mapState` 改用 `deriveWindowOpen()` 按已上报信号汇总；状态未知时点击默认打开开度选择或安全执行「关闭车窗」，避免误开。
- 验证：`npm run typecheck` / `npm run build` 通过，test 177/180（3 个既有 Windows 缺工具鸿蒙用例）；新增 `tests/window-control.test.ts`。
- 版本与出包：`0.1.28`，build 51，commit `9a13924` / tag `v0.1.28-window-and-minor`。首次 run `51217475953` 因 macOS 排队超时被取消（非代码失败），重新手动触发 run `51220081807` 的 `macos-15-intel` 成功，artifact `17616287514` 解出 `leapcontrol/零控-v0.1.28-ios.ipa`（6,980,014 字节，IPA SHA256 `4314bf68c53003a4f32c1c9dfee1d05027fe3697d73df01168d720b185b66b76`）；bundle id `com.leapcontrol.app`、iOS 15.0+、`UIBackgroundModes=processing,bluetooth-central,location`，JS bundle 含「车窗状态未知」。

## 增补：魔搭服务端 6.0.5～6.0.15 持续迭代（2026-12-23～12-24）

产物统一为 `leapcontrol/魔搭部署/lp-tracker-ms.zip`（12 个根目录文件），在魔搭创空间覆盖上传并重启生效；域名仍为 `https://paulzhaojoy-lp-tracker.ms.show`。

| 版本 | 变更 |
| --- | --- |
| 6.0.4 修订 | 修复 `service.py` 的 `TRACKER_SERVICE_VERSION` / `VERSION_CODE` 漏改，`/health` 与 `tracker-version.json` 一致报 6.0.4 |
| 6.0.5 | 新增「当前驻车实时掉电（观察中）」只读展示卡片（`poller.parked_watch_snapshot`、`service.get_live_parked_drain`、`GET /api/parked-drains/live`），仅 Web 弹窗展示、不写库不归档 |
| 6.0.6 | `/api/parked-drains/live` 加 `getattr` 兼容与 try/except 异常返回 `error`；前端单独 catch，异常时仍显示归档表与快照 |
| 6.0.7 | 修正确认真因：`_parked_watch_by_vin` 属于 `poller.processor` 而非 `poller`，改为 `self.processor._parked_watch_by_vin.get(clean_vin)`，消除 HTTP 500 |
| 6.0.8 | 实时驻车卡片的「当前剩余续航」改为「剩余续航变化」（`起点 km → 当前 km -X km`），watch 记录 `start_range_km` / `last_range_km`，旧 watch 惰性回填首次采样续航并标注不可回溯 |
| 6.0.9 | 驻车归档门槛由 0.3% 降至 **≥0.1% SOC**，移除 0.05 kWh 最小能量过滤，保留时长门槛与 `start_time_ms` 幂等防重 |
| 6.0.10 | `parked_drain_logs` 新增 `start_range_km` / `end_range_km`（SQLite/PG DDL 与自动迁移），归档表与 App 同步展示「SOC 变化 / 剩余续航变化 / 驻车最低电池温 / 哨兵占比」 |
| 6.0.11 | `trips` 新增 `start_range_km` / `end_range_km` / `energy_kwh`，`track_points` 新增 `remaining_range_km`（含自动迁移）；`list_trips` 对历史行程按官方分项能耗或 SOC 差×容量现算 `energy_kwh` |
| 6.0.12 | 魔搭行程右侧详情卡对齐 App 的 11 项指标（新增估算耗电、百公里电耗、起始/结束表显续航、续航达成率），`updateTripRangeMetrics()` 用轨迹点首尾续航兜底 |
| 6.0.13 | 修复 `/api/trips/stop` 手动结束漏写 `end_range_km` / `energy_kwh`，结束续航按末采样→末轨迹点→随后驻车观察起点兜底，并自愈历史行程 |
| 6.0.14 | 无信号地库出发按上一驻车基线继承 `start_range_km`，开单瞬间缺失则在首个有效 `remaining_range_km` 一次性回填；历史缺起始续航按首轨迹点→出发前驻车基线补齐写回 |
| 6.0.15 | 登录页去掉「离谱汽车· 」前缀（含中点与空格），标题与 `<title>` 统一为「行程轨迹工作台」 |

## 增补：驻车归档明细、行程续航字段与蓝牙认证突破（2026-12-23～12-24，v0.1.29～v0.1.32）

- **v0.1.29 / build 52**（`v0.1.29-parked-details`）：配合魔搭 6.0.10，`modelsource.ts` 映射 `ParkedDrain.startRangeKm` / `endRangeKm` / `energyKwh`；`ParkedDrains.tsx` 的三列汇总与卡片展示 SOC 变化、剩余续航变化、驻车最低电池温。Actions run `51258468256` 的 `macos-15-intel` 成功产出 `零控-v0.1.29-ios.ipa`（6,980,259 字节，SHA256 `76031ab96e049a287a57885cd348f4b4e7d9d50b1173c8cda5828d8f8fe006f8`）。
- **v0.1.30 / build 53**（`559b772` / `v0.1.30-parked-align`）：驻车汇总改为静态三列等宽居中、数字统一 24px 同一水平线，去掉 tab 2 内多余的 `.parked-page` 包裹以消除双重内边距，卡片宽度与充电页一致；`.github/workflows/ios-ipa.yml` matrix 精简为 `[macos-15-intel]`。GitHub 公共 macOS runner 持续拥堵，本版未单独出包，改动并入后续版本。
- **v0.1.31 / build 54**（`405e702` / `v0.1.31-ble-auth`，蓝牙诊断突破）：实车诊断日志证实**车辆其实已通过认证**——`0;2;2.0.0` 是官方认证应答（锁状态 2=闭锁、版本 2.0.0），`1;007783B4` 是快速重连凭证，`AAAC02000003020000000701` 是区域事件「进入解锁区域」(bytes[5]=3, area=1, 尾字节 `07` 为 CRC8)，最后「关闭(认证中):蓝牙连接已关闭」来自 App 主动 `disconnectKey`。修复两处解析 bug：① `VehicleBluetoothPlugin.swift` 认证成功正则 `^0;[^;\r\n]+;?$` 只接受 1~2 段，漏掉带版本号的 `0;2;2.0.0`；② `VehicleKeyFrameDecoder` 把 payload[0]（CRC8）当 eventType，导致区域帧被判「解码出 0 帧」。改为按官方首字段分派（`0`=认证并取锁状态、`1`=重连凭证），事件帧用 `bytes[5]` 判 messageType 并新增 `.areaEvent` 诊断；同步修 Android 对应实现。本版未单独出包，改动并入 v0.1.32/v0.1.33。
- **v0.1.32 / build 55**（`73b08f4` / `v0.1.32-trip-and-control`）：配合魔搭 6.0.11，`modelsource.ts` 映射 `startRangeKm` / `endRangeKm` / `energyKwh` 并从轨迹点起止续航兜底，补齐行程详情「估算耗电 / 百公里电耗 / 起始表显续航 / 结束表显续航 / 续航达成率」。同时首次尝试把标准远控改走区域网关（后被 v0.1.37 证实与 `oppwd` 加密口径冲突并回退）。本版未单独出包，改动并入 v0.1.33。

## 增补：每日签到官方复核与构建通道迁移（2026-12-24，v0.1.33）

- **每日签到假成功修复**（`bd4046a` / `v0.1.33-daily-checkin`）：与源项目 `LeapMore-v0.2.0` 及 IPA 逐字节比对确认签到实现完全一致，根因是本项目本地 `done` 永久跳过复查、`submitted` 标记绕过官方提交。`useAutoCheckIn.ts` 改为每次回前台对缓存 `done` 向官方账号网关复核（60 秒节流），官方未签到则清缓存重办；取消 `submitted` 跳过分支，统一以官方 `signInState` 为准。iOS `DirectQuickRuntime.swift` 新增 `DirectQuickVault.appRead`，`LeapCheckInPlugin.swift` 改用与 `LeapVaultPlugin.read` 一致的 App Group 迁移读取路径。
- **构建通道迁移**：GitHub Actions 的 `macos-15-intel` 长期排队超时、runner 分配失败（`macos-14` 标签已下线），Bitrise 注册遭免费邮箱域名拦截，最终切到 **Codemagic**（`codemagic.yaml`：`mac_mini_m2`、Node 24、Xcode latest、`cd "${CM_BUILD_DIR:-$PWD}/app"`、artifacts `app/ios/build/*.ipa`）。期间修复 Swift 编译错误 `VehicleLockAction` 无 `.none` 成员（改为 `active: true`，commit `fc5d8ca`）。
- **出包与交付**：`leapcontrol/零控-v0.1.33-ios.ipa`（7,051,167 字节，SHA256 `b5b094bb8d032a55651e6a26c80fcc117c5ae58eb06649a095bce9a04e73961b`），主 App 与 Widget 均 0.1.33/build 56；Codemagic 下载时文件名中的中文「零控」被剥离，以 Info.plist 版本号为准。

## 增补：蓝牙钥匙配置回执、code17 重试与 AA EE 快速重连（2026-12-24，v0.1.34 / v0.1.35）

- **v0.1.34 / build 57**（`12f97b1`）：依据实车日志定位配置回执 `2;00;3` 的字段顺序是 `2;<结果码>;<命令号>`（`00` 成功、`3` 配置命令），而 `acceptsConfiguration` 写成期待 `2;3;0`/`2;3;00`，把车端「配置成功」误判为拒绝并 `clearPassive()`。修复 iOS/Android 两端判定并新增 `isConfigurationReply`。交付 `零控-v0.1.34-ios.ipa`（7,051,311 字节，SHA256 `6c82e0e2bf4442eeea0339738e3384e6c15d9a396dee0edde0e8af4901093bdd`）。
- **v0.1.35 / build 58**（`eb30a17` → `e336cb3` → `1c0c02e`）：
  - 用户实测认证帧 `AAAE3301 len=311` 后车端回 `resultCode=17 加密芯片无应答`（与壹跑实车测试向量同构，属车端 SE 侧问题）。新增恢复策略：等待 1.2 秒按原 minor 重发，二次失败翻转 minor `9 ↔ 8` 再试 0.8 秒。
  - 对照小零助手「数字钥匙」界面，确认协议口径（v2.0→minor=9→v1.9、AA AE 尾 `[1,9]`、SM2/SM4）已一致；补齐两项关键差距：① 车端下发 `1;<hex>` 快速重连凭证后保存到 Keychain，下次优先发 `AA EE` + 16 字节 SM3/SHA256 摘要，被拒或构造失败自动回退完整 `AA AE`；② 配置失败不再 `clearPassive()`，降级为手动蓝牙控锁并保留钥匙。诊断日志扩充算法 profile、距离标定串、云端版本、重连凭证与重试 minor。
  - 修复 Codemagic 编译错误 `VehicleKeyProtocol.swift:306 cannot convert Void to Bool`（`lm_sm_digest` 为 Void 返回，移除误用的 `guard`）。
  - 交付 `零控-v0.1.35-ios.ipa`（7,056,058 字节，SHA256 `b215c2e61272a502b57fb624cef54bfa705a66a0af80dcfd4ffc715c859452d1`）；用户实测**蓝牙钥匙已可用**。

## 增补：电池温度明细页、驻车实时观察与明细折叠展开（2026-12-24，v0.1.36）

- **记录页新增第 4 个 tab「电池温度」**：与行程/充电/驻车并列，URL `?tab=health`，可与驻车、统计左右滑动串接。新增 `HealthSnapshots.tsx` 呈现魔搭 `/api/health-snapshots` 每日四轮胎压（kPa→bar 两位小数、未上报 `--`）与动力电池最低温明细，按 `recordPeriod` 过滤；数据层 `modelsource.ts` 新增 `fetchModelScopeHealthSnapshots`，`context.tsx` 并行拉取并暴露 `healthSnapshots`。
- **驻车汇总行可展开实时观察**：`RecordSummary.tsx` 的 `ParkedSummary` 由静态三列改为可点击展开/收起，展开显示魔搭 `/api/parked-drains/live` 实时掉电观察卡片（驻车起点、已驻车时长、SOC 变化、剩余续航变化、驻车最低电池温、哨兵占比及「仅展示 · 不计入归档」说明）。
- **驻车记录明细默认简洁 + 点击展开**（按用户两张截图）：默认态显示起止时间、`休眠静置 / 哨兵开启` 标签、静置时长·哨兵占比·最低电池温与淡展开箭头；展开态显示 SOC 变化、剩余续航变化、驻车最低电池温明细与掉电幅度·待机耗电·折算日掉电三项指标（展开态最低电池温从副行移入明细，避免重复）。折叠状态由 `data-page-fold` 与 `useSavedPageView` 记忆。
- 验证：`pnpm typecheck` / `pnpm build` 通过；版本 `0.1.36` / build 59，提交 `4d91ecd`（10 文件，+347/-59），含 v0.1.30～v0.1.35 全部改动。

## 增补：远控操作密码错误修复（2026-12-24，v0.1.37）

- **现象**：v0.1.36 蓝牙钥匙已可用，但远程控车弹「零跑操作密码错误，请核对后再试」（云端业务码 4）。
- **根因**：v0.1.32 的提交 `73b08f4` 新增 `postRegionalControl`，把标准远控改走区域网关 `/app/app-control-service/v3/api/appremotectl` + 老链路短 MD5 表单签名（`account.token`），而表单里的 `oppwd` 仍按源项目 v2.0 口径、用 `car.accessToken` 派生 AES-CBC 加密。PIN 校验接口（走 `CAR_BASE` v2.0 签名）能通过，区域网关下发时却把 `oppwd` 判为操作密码错误。
- **修复**：`LiveClient.ts` 移除 `regionalControlOrigin` / `postRegionalControl`，恢复源项目 `post('v3/api/appremotectl', payload)`（v2.0 HMAC `signedHeaders`），保留源项目既有的 `queryRoutedCommand` 区域回执 GET 查询；`sendCommand` 与源项目逐行一致。蓝牙钥匙相关代码未动。
- **验证与交付**：`pnpm typecheck` / `pnpm build` 通过；版本 `0.1.37` / build 60，提交 `0bc6d46`；`leapcontrol/零控-v0.1.37-ios.ipa`（7,058,564 字节，SHA256 `2ac232d91051f5bb7859c16041003ad691b65d5fde5b88f7a2a935bf06a64ed1`），主 App 与 Widget 均 0.1.37/build 60、Bundle ID `com.leapcontrol.app(.widget)`、iOS 15.0、CodeResources 齐全。前端确认含电池温度 tab、驻车折叠展开、实时观察与 `verifyoperatepwdnew`，区域网关仅保留 GET 回执查询，无 POST 下发。

## 增补：蓝牙钥匙解绑/重连稳定性与记录页统一刷新（2026-12-25，v0.1.38）

- **现象**：关闭蓝牙钥匙开关再打开，认证阶段车端直接断链；用零控开启后关闭、再切回官方 App 登录，官方 App 蓝牙钥匙长时间连不上（手机系统蓝牙已连接）。
- **根因**：① `disableKey` 只删本机 Keychain enrollment，未向车端同步 `isEnabled=false` 关闭配置，车端仍保留零控 `deviceID` 的钥匙，顶住官方 App；② 车端下发的 `AA EE` 快速重连凭证存在 enrollment 主记录内，关闭开关时被一并删除，重开只能退回车端 SE 不稳定的完整 SM2/SM4 握手；③ 认证阶段车端直接断链走 `didDisconnectPeripheral` 一次判死，无重试。
- **修复**：
  - `VehicleKeyProtocol.swift` 的 `configuration` / `configurationBody` / `configurationWireBytes` 新增 `enabled` 参数（默认 `true`）；关闭时发 `isEnabled=false`、自动解闭锁全 0、`supportsButton=1` 的关闭配置帧，收到车端 `2;00;3` 回执后才清 enrollment 与快速重连凭证；车端同步不上则仅停用本机、保留凭证并提示「请靠近车辆后重试关闭」。
  - 新增 `VehicleReconnectToken` 独立 Keychain 项（按 `account:vin` 索引，不含私钥/证书），凭证与开关解耦；旧记录自动迁移；重新开启时自动回填并优先发 `AA EE` 快速重连。
  - `didDisconnectPeripheral` 若发生在 `.authenticating`，延迟 1.2 秒重连重试一次；仍失败再翻转 minor 9↔8 降级一次，而不是直接判死。
  - 记录页去掉行程/充电/驻车/电池温度各子页面中间的「刷新」按钮，右上角刷新统一调用 `m.modelscope.syncNow()` 并发刷新魔搭四类数据；独立驻车兼容页也同步移除自带刷新按钮。
- **验证与交付**：`pnpm typecheck` / `pnpm build` 通过；`pnpm test` 178/181（3 项为 Windows 下既有 `harmony-release-paths` 用例失败，与本次改动无关）；Codemagic 真机编译通过，版本 `0.1.38` / build 61，提交 `fee342f`；`leapcontrol/零控-v0.1.38-ios.ipa`（7,065,685 字节，SHA256 `03fcb0fee0b9fc3394d39cbbbbc3cd1ceb2cde439b8df190a5ed2d26f0183d60`），主 App 与 Widget 均 0.1.38/build 61、Bundle ID `com.leapcontrol.app(.widget)`、iOS 15.0、CodeResources 齐全。已确认 Swift 二进制含 `VehicleReconnectToken`/`pendingDisable`/`reconnectAfterAuthenticationDrop`，JS bundle 含「已刷新魔搭行程、充电、驻车与电池温度」与新关闭提示，旧子页面刷新按钮文案已移除。

## 增补：充电详情补录与展示（2026-12-25，v0.1.39 / 魔搭 6.0.20）

- **背景**：魔搭 12/17 前后两次充电未采到（充电台账为 0 条），从另一个 App 的充电列表与详情截图转录两次充电的汇总字段补录；无原始逐点采样，曲线留空。
- **魔搭 6.0.20**：`charge_cycles` 新增 `ext_json` 列（PostgreSQL/SQLite 均自动迁移），`POST /api/charge-ledger/sync` 支持 `cycles[].ext` 落库，`GET /api/charge-ledger` 原样返回 `cycles[].ext`；合并时新扩展优先，主表电量/SOC/起止时间/锚点里程仍由 poller 维护。
- **App 0.1.39**：`Charge.ext` 与 `mapModelscopeCharge` 映射扩展字段；充电详情页新增「充电概览（补能续航/CLTC 起止/充电价格/采样比例/地点）」「电池健康度（SOH 估算，标注非官方）」「功率统计（最高/最低/平均功率、最长功率持续、高功率占比、降功率、异常）」；`chargeMinutes()` 统一优先取 `ext.durationMin`，列表行、汇总、详情页时长口径一致；补能速度、上次/本次总里程优先取 `ext` 精确值；无电量桶时不显示功率说明与曲线。
- **补录数据**：2026-11-30 22:01～12-01 07:06（41.8 kWh、21%→100%、CLTC 103→505、¥15.88、SOH 98.6%，时长 6小时55分）与 2026-12-10 22:01～12-11 07:06（45.0 kWh、13%→100%、CLTC 67→505、¥17.1、SOH 98.6%，时长按详情 5小时30分，不采用列表 7小时30分）。
- **验证**：`pnpm typecheck` / `pnpm build` 通过；魔搭 `db.py` 编译与 SQLite 扩展字段往返测试通过。

## 版本与交付清单（v0.1.28～v0.1.39）

| 版本 | build | 关键改动 | 交付 IPA / SHA256 |
| --- | --- | --- | --- |
| 0.1.28 | 51 | 首页车窗修复、短服务 UUID 兼容 | `零控-v0.1.28-ios.ipa` / `4314bf68…b66b76` |
| 0.1.29 | 52 | 驻车 SOC/续航/最低温明细（魔搭 6.0.10） | `零控-v0.1.29-ios.ipa` / `76031ab9…fe006f8` |
| 0.1.30 | 53 | 驻车汇总三列对齐、Actions matrix 精简 | 未单独出包（runner 拥堵，并入后续） |
| 0.1.31 | 54 | 蓝牙认证首字段分派、CRC8 区域帧诊断 | 未单独出包（并入 v0.1.32/v0.1.33） |
| 0.1.32 | 55 | 行程续航/耗电字段、首次远控网关调整 | 未单独出包（并入 v0.1.33） |
| 0.1.33 | 56 | 每日签到官方复核、Codemagic 构建通道 | `零控-v0.1.33-ios.ipa` / `b5b094bb…397961b` |
| 0.1.34 | 57 | 蓝牙配置回执 `2;00;3` 修复 | `零控-v0.1.34-ios.ipa` / `6c82e0e2…1093bdd` |
| 0.1.35 | 58 | code17 重试、AA EE 快速重连、手动控锁降级 | `零控-v0.1.35-ios.ipa` / `b215c2e6…859452d1` |
| 0.1.36 | 59 | 电池温度 tab、驻车实时观察、驻车明细折叠 | 未单独归档（用户实测蓝牙钥匙已可用） |
| 0.1.37 | 60 | 恢复源项目 v2.0 签名远控，修复操作密码错误 | `零控-v0.1.37-ios.ipa` / `2ac232d9…06a64ed1` |
| 0.1.38 | 61 | 蓝牙钥匙关闭同步/凭证解耦/断链重试，记录页统一刷新 | `零控-v0.1.38-ios.ipa` / `03fcb0fe…183d60` |
| **0.1.39** | **62** | **充电详情扩展字段（CLTC/SOH/功率统计/价格/地点），配合魔搭 6.0.20/6.0.21** | `零控-v0.1.39-ios.ipa` / `708e46cf…c88` |

> 所有 IPA 均为未签名包，用 AltStore / Sideloadly / 爱思助手选自己的 Apple ID 重签侧载；SideStore 勾选「Keep App Extensions」保留桌面小组件。当前 `main`（默认分支）与 `master`（Codemagic 构建分支）均指向最新代码，旧 `main` 快照保留在 tag `snapshot-main-20261227`。

## 增补：充电记录同步修复与 PC 弹窗字段补全（2026-12-25，魔搭 6.0.21）

- **App 端无充电记录根因**：`/api/charge-ledger` 的 `cycles[]` 未返回主键 `id`，而 `mapModelscopeCharge()` 以 `id == null` 直接过滤，导致补录的两条充电在 App 全部丢失。
- **魔搭 6.0.21**：`_row_to_cycle_dict()` 返回 `id`；PC 端充电记录弹窗扩为 9 列（开始时间/时长/类型/充入电量/SOC 变化/充后行驶/充电价格/CLTC 增量/SOH 估算），每行下方展示结束时间、CLTC 起止、补能速度、采样比例、功率统计、上次/本次总里程、充电地点与备注；「充后行驶」优先取 `ext.driven_after_km` / `ext.driven_after_note`（避免被 poller 按锚点里程重算覆盖），时长优先取 `ext.duration_min`。
- **App 端补丁**：`mapModelscopeCharge()` 用 `startedAt` 兜底 `id`，`Charge.ext` 增加 `drivenAfterKm` / `drivenAfterNote`，`settledDrivenKm` 优先取 `ext.driven_after_km`；现有 0.1.39 IPA 在魔搭 6.0.21 上线后即可显示充电记录，补丁待下次构建生效。`pnpm typecheck` / `build` 通过。
- **补录数据**：11/30 写入 `driven_after_km=367`（充后行驶按列表 367 km），12/10 写入 `driven_after_note=本周内`；时长仍按详情 415 / 330 分钟，曲线留空。

## 增补：EdgeOne 自签发中转、官方 H5 迁移与统计页魔搭化（2026-12-26～12-28，v0.1.40～v0.1.54 / 魔搭 6.0.22～6.0.49）

- **中转链路**：魔搭容器出口被零跑阿里云 WAF 拦截，经 EdgeOne Makers 免费版 `/api/relay` 透传；6.0.38 起用永久 `MAKERS_API_TOKEN` 调 `DescribePagesEncipherToken` 自动签发 `eo_token`/`eo_time` 并换 3 小时 Cookie，免备案域名、免人工续期，App 与魔搭均无需再填会过期的预览链接。
- **官方 H5 能力迁移**（基于官方 iOS IPA `零跑_1.22.77.ipa` 的静态分析与桥接复刻，不搬二进制）：
  - v0.1.46～v0.1.49：「预约维保」WKWebView（`apptec.leapmotor.cn/lpv/maintenance/index.html?sr=app`）+ `reservation-bridge.js` 注入 `LMGetID1`/`LPMRefreshToken`/省市定位回调，修复门店列表只显示部分门店；「我的能量」`my-energy.html` + `energy-bridge.js` 与 `myEnergy.ts` 明细求和兜底；官方每日签到 `user-growth.leapmotor.com/sign-in`，按 `check-lottery` + `lotteryUrl` 判定连续 7 天抽签资格并自动打开幸运大抽奖页；统计页新增「官方充电记录」卡。
  - v0.1.51：「我的预约」入口（`lptestdrive.leapmotor.com/my-reservation-list?platform=app&APPFullScreen=true`），原生 WKWebView 放行 https 链接与页面内元素点击；按用户要求取消「我的消息」菜单。
  - v0.1.50：自动签到状态行在「今日已签到」后显示「当前能量xx」。
- **统计页魔搭化（v0.1.52～v0.1.54）**：
  - 魔搭 6.0.43 新建 `official_daily_stats` / `official_period_stats` / `official_charges` / `official_sync_log` 四表，后台每日采集官方完整日（今天永不入库）与官方充电记录；6.0.44 新增 `official_lifetime_stats` 累计快照（总里程/总能耗/交付天数/排名/增程油耗），首采 100 天、日常 31 天滚动复核，顶部 4 个 KPI 后附数据更新时间备注。
  - App 除「今日里程/今日能耗」保持原零跑云实时日值 + 本地行程兜底外，其余统计卡切换魔搭官方日表、`summary` 与自建库；6.0.45 把首采窗口判定持久化到数据库，6.0.46 改为固定北京时间每日 05:00 自动采集（休眠/重启漏拍补一次），不再随重启重复 100 天或漂移触发时间。
  - v0.1.53 修复今日卡误显示昨天 97km 的日期错位（`LiveClient.getEnergy` 加 `includeToday` 开关，仅今日卡启用），并修复 `restoreCards` 迁移判断 `version !== 2` 导致累计天数/累计里程/累计能耗/本月行驶 4 张卡无法删除或排序的问题。
  - v0.1.54 为官方统计与官方充电记录增加 IndexedDB 落盘快照（`offlineCacheFallback`、`networkMode: 'offlineFirst'`、`gcTime: 24h`），冷启动离线仍显示最近一次同步的数据。
- **魔搭服务端源码与记录**：见 [`modelscope/lp-tracker-ms-6.0.49/`](modelscope/lp-tracker-ms-6.0.49/)（12 文件平铺，直接上传魔搭替换重启），详细版本变更见 [`modelscope/CHANGELOG.md`](modelscope/CHANGELOG.md) 与 [`modelscope/魔搭云端采集部署步骤.md`](modelscope/魔搭云端采集部署步骤.md)。密钥仅配置在魔搭密文变量中，不入库。

- **v0.1.55 行程详情同步 CLTC 起止续航与达成率（配合魔搭 6.0.53/6.0.54）**：`Trip` 新增 `cltcRangeStartKm` / `cltcRangeEndKm`，`mapModelscopeTrip()` 映射 `/api/trips` 的 `start_cltc_range_km` / `end_cltc_range_km` 并以轨迹点 `cltc_range_km` 首尾兜底（仅真实保存的 3257 值，历史缺失不借用表显续航推算）；行程详情「行程数据」在原表显续航三项之后新增「CLTC 起始表显续航」「CLTC 结束表显续航」「CLTC 续航达成率」，达成率 = 行驶里程 / (CLTC 起始 − CLTC 结束) × 100%，保留 1 位小数，缺失或未下降显示 `—`；折叠记忆键升级为 `more-metrics-v2`，确保新增行默认展开可见。

- **v0.1.56 行程详情「结束电量」改为「SOC 消耗」**：与魔搭行程详情 `fmtSocUsedFallback` 完全同口径——起止 SOC 各夹取 0~100 并保留 1 位小数后求差，正常显示 `xx.x%`，能量回收（结束 SOC 高于起始）显示 `+xx.x%(回收)`，任一缺失显示 `—`；其余行程列表与轨迹导出字段不变。

- **v0.1.57 行程起终点直接同步魔搭已翻译地名，避免重复反查高德**：`Trip` 新增 `startLocation` / `endLocation`，`mapModelscopeTrip()` 映射 `/api/trips` 的 `start_location` / `end_location`（`cloudPlaceText()` 过滤「经度,纬度」透传文本）；行程详情与行程列表均改为魔搭地名优先，仅当对应端缺失时才回退到手机端高德/Apple 反查缓存。充电位置此前已同步 `ext.location_text`，无需再翻译。

- **v0.1.58 「我的权益」官方 H5 入口**：按线上 `htmlUrlStr` 的 `MyEquity` 接入 `https://apptec.leapmotor.com/lpv/equity.html?source=app&APPFullScreen=true`，在「我的 → 车辆」分组新增入口，走现有 `LeapOfficialPage` 官方壳桥接容器。

- **v0.1.59 「我的维保」官方 H5 入口**：按线上 `htmlUrlStr` 的 `CarCalendar` 接入 `https://lptestdrive.leapmotor.com/service-order-list?APPFullScreen=true&isCloseWebview=true&active=0`，在「我的 → 车辆」分组新增入口（与「预约维保」下单入口并列，本项展示维保服务工单/记录），复用现有 `LeapOfficialPage` 官方壳桥接容器（与「我的预约」同一 SPA 与身份注入）。

- **v0.1.60 官方通知清单 + 统计页保养提示卡片**：
  - **消息通知**：按脱壳 IPA 还原的 `GET https://msgcenter.leapmotor.cn/msgcenter/v3/noticemsg/selectnoticemsg`（失败回退 v1）接入官方通知列表，客户端复用 `leapmotor-session` 官方账号态与旧版短 MD5 签名（`params + token` 字典序拼接取 MD5[8:24]），参数 `accountid/page/size/begintime/endtime/timespan/nonce/deviceID/signStr`，响应映射 `msgTitle/msgContent/msgStatus/messageID/url/imageUrl/notiType/sendType`；新增「我的 → 消息通知」页面（`/mine/notifications`，分页加载更多、未读标记、401 自动续期重试一次），条目链接可点击：零跑官方域名走 `LeapOfficialPage` 官方 H5 容器，其余 https 外链走系统浏览器（仅允许 http/https）。新增 `notificationsModel` 解析单测。
  - **保养提示卡片**：统计页新增两张小号卡片「下次保养还剩 xx 天」「下次保养还剩 xxkm」，按累计里程（`total_km` / 实时里程兜底）与累计天数（`delivery_days`）计算：首保 3000km 或 3 个月（按 90 天），之后每 10000km 或 1 年（365 天累计，从购车起）；卡片库 `energyCards` 注册 `nextServiceDays`/`nextServiceKm`，默认卡片与 v3→v4 卡片迁移自动补入，旧版用户升级后立即可见。新增 `maintenance` 周期计算单测。

- **v0.1.61 蓝牙钥匙健壮性与切后台恢复（9 项改进）**：
  - **分阶段定时器**：`IOSVehicleKeyConnection` 由单槽超时改为按阶段独立计时（permission/scan/choose/connect/discover/notify/auth/config/command/disable/retry/rescan），某阶段超时不再顶掉其它阶段；进入下一阶段、就绪或关闭时精确取消对应定时器。
  - **code17 与 code9 分开处理**：code17（加密芯片无应答）只按原 minor 延时 1.2 秒 / 2.4 秒重发，不翻转版本、不清重连凭证、不改写已保存钥匙；仅 code9（参数解析错误）切换协议版本，优先回退云端下发版本（新增 `cloudMinor` 持久化），其次 9↔8 翻转。
  - **锁事件全阶段接收**：订阅成功后无论 phase 都接收 `AA AC` 帧；认证/配置阶段提前到达的锁事件只记录缓存且不被认证应答里的旧锁状态覆盖，进入 ready 后再广播 `lockStateChanged`。
  - **更多 AA AC 回包上抛**：未知 messageType 不再静默丢弃，解码为 `statusEvent` 原样上抛并写诊断（车门/测距/BCM 字段级解码待真车样本补齐）；感应区事件与状态回包经 JS 监听并校验 vin/accountId 后在蓝牙卡片显示 12 秒提示。
  - **重连退避与周期扫描**：失败重连改为 1/2/4/8/16/30 秒指数退避（连上就绪、回前台、重新开启时清零）；后台恢复的长时间扫描每 20 秒重启一次，避免被系统降频或漏广播。
  - **广播 MD5 UUID 识别**：`VehicleKeyDiscovery` 按官方两种 UUID 模板（VIN/地址的 MD5 派生）匹配广播中的 service UUIDs 与 serviceData key，与原有名称/厂商数据/地址匹配互补。
  - **写序列跟踪**：发送帧带 tag/seq 记录，`didWriteValueFor` 只认当前未完成分片，继续保留 1.5 秒指令节流。
  - **诊断日志落盘**：最近 200 条诊断写入 Application Support `LeapMore/bluetooth-key-diagnostic.log`，无活动连接时 `getSession` / `getPassiveKey` 回退展示上次会话日志，进程被系统回收后仍可回溯。
  - 范围说明：不引入 CarKey / iBeacon，维持现有纯 BLE 方案。

- **v0.1.62 官方通知接口请求头对齐与错误诊断**：
  - 按官方 IPA 的 `DomainNameConfigFile_PublishEnv.plist`（`messageCenterServerHost=msgcenter.leapmotor.cn`）与 iOS 请求头构造修正：`APPPlatform` 改为 `iOS`（原小写 `ios`），补上 `XFX-CDN-VRS: v4`，`begintime` 时间窗对齐官方 `messageLimitDay=360` 天。
  - 通知接口增加业务 `code`/`result` 校验与登录态失效码识别（401/45/302002004/302010202/302010219 自动续期重试）；读取失败时页面提示附带 v3/v1 的 HTTP 或业务码，便于定位服务端拒绝原因。

- **v0.1.63 通知接口服务端 500 兼容重试**：
  - 服务端返回 `v3:http-500` 时按官方 iOS → 无 CDN 版本头 → H5 → Android 四组请求头依次重试，并在出现 5xx 时收窄时间窗（360 天 → 30 天）再试；成功一次后记住可用请求头，后续分页优先使用。
  - `requestJson` 保留非 JSON 响应体片段（`_rawBody`），通知失败提示附带 HTTP/业务码与响应摘要，便于继续定位。

- **v0.1.64 通知接口补齐 `accessToken` 请求头（修复 `result:-2 请求失败`）**：
  - 由 `result:-2 请求失败` 定位到签名本身无误，官方 iOS 请求头在写入 `XFX-CDN-CROSS-NODE` 的同时还会发送 `accessToken: <token>`；msgcenter 依赖该头识别登录态，缺失即判定请求失败。
  - 四组请求头变体（官方 iOS / 无 `XFX-CDN-VRS` / H5 / Android）统一补上 `accessToken`，保留既有重试与诊断逻辑。

- **v0.1.65 驻车记录精简行增加掉电幅度**：
  - 记录页「驻车」tab 的驻车记录卡片精简行（静置时长 / 哨兵占比 / 最低电池温之后）新增「掉电幅度 -x.x%」字段，数值以错误色强调，与展开后的掉电幅度口径一致；无需展开即可看到每段驻车的 SOC 降幅。

- **v0.1.66 一键备车预设支持空调内/外循环**：
  - 「编辑备车预设」与「预约备车 → 自定义」的空调区域新增「空气循环」内循环 / 外循环分段开关（对齐官方 App 的内外循环设置），手动模式、自动模式及极速降温 / 极速升温 / 快速除味 / 风挡除霜预设均可显式指定 `circle: in|out`。
  - 未显式选择时保持原有默认：极速降温 / 极速升温 / 风挡除霜为内循环，快速除味与自定义模式为外循环；预设摘要显示循环方式；旧预设与已保存预约仍可无损回读编辑。

- **v0.1.67 通知接口移除 JSON Content-Type，车辆页解锁/上锁拆分为双按钮**：
  - 通知接口：实测 msgcenter GET 请求携带 `Content-Type: application/json` 会直接返回 `result:-2 请求失败`，去掉或改为表单类型后可通过签名校验；iOS / Android 变体改用 `application/x-www-form-urlencoded; charset=UTF-8`，并新增不带 `Content-Type` 的 `ios-notype` 兜底变体，保留 `accessToken` 等官方头与重试顺序。
  - 车辆页快捷操作：主页「解锁」单按钮切换改为与官方 App 一致的「解锁」「上锁」两个独立按钮，各自动作明确（上锁不再需要先解锁再点一次），未锁状态仍高亮解锁按钮；控制面板内的紧凑「车门」按钮保持原有切换与状态显示。

- **v0.1.68 通知接口诊断增强与响应兼容解析；「每日签到」入口调整**：
  - 通知接口：v0.1.67 后真机各请求头变体均显示 `http-?`，原因是异常原文被旧诊断吞掉。现在失败明细会带 `err:…` 异常信息、非 200 / 非 JSON 响应原文摘要；HTTP 200 且业务成功但结构无法解析时直接给出 `parse-…` 与响应前 140 字并停止重复请求其他请求头。
  - 通知响应解析兼容 `noticeList / msgList / records` 等常见字段（忽略大小写、下划线差异）、嵌套 `data.data`、未知列表字段取首个对象数组，以及 `total:0` 的空列表响应。
  - 「我的」页：原「应用设置 → 实验功能」改名为「每日签到」，入口移到车辆区「车辆外观」下方，页面标题同步改为「每日签到」（路由 `/mine/experiments` 不变）。

- **v0.1.69 通知页补齐服务/车辆通知与点击已读；修复官方 H5 出现「下载App」提示与返回失效**：
  - 通知页新增「通知 / 服务 / 车辆」分段页签：服务通知走官方 `msgcenter/v3/noticemsg/select-service-notice-msg`（响应 `serviceNotice` 列表）；车辆通知走 `appgateway.leapmotor.com/carownerservice/v3/api/push/record/query`（`pageNum/pageSize`，与车控网关相同的 HMAC-SHA256 签名请求头，解析 `data[]` + `count`，`readFlag` 映射已读），凭证失效自动续期并带 VIN 重试一次。
  - 点击普通/服务通知立即置为已读（同步更新界面与查询缓存），并分别调用官方已读接口 `msgcenter/v3/shared/setmessagestatus`（`messageID/accountID/msg_type/message_type/readTime`）与 `msgcenter/v3/noticemsg/set-service-message-status`（`msgid/message_type`）；接口失败不影响打开链接。
  - 官方 H5 页面统一补齐 `sr=app` 参数（官方 App 打开社区/活动/动态详情等页面均带 `sr=app`，页面据此隐藏「下载App」底栏并改用 `LMGetID1` 读取登录账号），覆盖首次打开、`LMPushURL` 跳转与 `target=_blank` 新窗口。
  - `LeapOfficialPagePlugin` 注入身份补充 `LMImei`、`env:prod`（及可用时的手机号掩码）；左上角「返回」始终可点，有历史时回退上一页、无历史时关闭回到消息通知页，页面加载失败也可返回。
  - `reservation-bridge.js` 补齐 `LMShareURLtoChannel / LMSaveBase64Bitmap / LMJumpShortEssayEdit / LMCheckUserHadAgreePrivacy / LPCanVideoAutoPlay / LMGetStaticWebUrl / LMGetCarList / LPMDownloadFile / LMLoadtStaticWebFailed` 等桥接，`LMGetID2` 触发 `window.LMRtnStr` 身份回调，`LMPushToURL` 返回 JSON 字符串兼容官方 `LMPushToURLNew` 轮询。
  - 验证：typecheck、build 通过；单测新增服务列表、车辆列表、已读字段/北京时间用例 3 项，全量 198 项中 195 通过，剩余 3 项为既有的 `harmony-release-paths` Windows 环境失败。

- **v0.1.70 行程详情全屏地图 + 三档可拖拽数据浮层；充电管理新增预计剩余时间（对齐 LeapMore 0.2.3）**：
  - 行程详情（有里程与定位权限时）：改为全屏固定地图 + 顶部悬浮头部 + 地图上层悬浮回放条（播放/暂停、进度、当前时间与实时车速、倍速 ×5/×15/×30/×60）；底部滑块浮层三档吸附「把手 → 半展 65% → 全展 90%」，拖动实时跟手、按速度或就近吸附，点击把手循环切换；把手保留标题、上滑提示与单行摘要；浮层内承载四轨曲线（速度/功率/电量/电池温）、起终点、行程数据与行程分段；无定位权限或无记录时保持原滚动布局。
  - 地图 `AmapView.fitRoute` 新增 `fitInsets`（顶 96 / 底 198），全屏态自动把路线收进头部与浮层之间的可见区；回放条三档始终悬浮最上层，全展时落到浮层把手下沿并给内容留出避让高度；`.trip-sheet` 纳入侧滑返回保护，避免浮层内拖动误触发返回。
  - 充电管理：新增纯函数 `data/chargeEstimate.ts`（车辆上报 `1200` 信号映射的 `remainingChargeMinutes` 有效时优先，`0/0xffff/null` 视为无效回退功率估算；已达上限返回 0 分钟；`1177×1178` 已是电池侧功率不再叠加充电效率）；`context.tsx` 的 `current` 透传 `remainingChargeMinutes`；`ChargeDisplay` 在原有展示（SOC、续航、电池温；未充电时不显示该区块）基础上，仅充电中（`charging === 'charging'`）追加 `uc-estimate`：左侧「预计还需 X小时Y分钟 / 已达上限 / —」，右侧「充至 N%（当前充电上限）」与来源标注（车辆上报 / 按当前功率估算 / 等待车辆结束充电 / 等待车况更新 / 暂时无法估算），「车辆上报」用主题强调色胶囊高亮；`ChargingControls` 传入当前充电上限 `storedLimit`。
  - 验证：typecheck、build 通过；单测新增充电预估 6 项，全量 204 项中 201 通过，剩余 3 项为既有的 `harmony-release-paths` Windows 环境失败；浏览器端旧详情布局断言（占位高度、offset 对齐等）待真机/后续跑 browser 测试核对。

- **v0.1.71 行程详情回放控件改为地图右侧窄竖条，浮层精简为把手 / 65% 两档，行程数据默认全部展开**：
  - 回放竖条（`TripPlayback.tsx`、`detail.css`、`pages.tsx`）：`TripPlaybackOverlay` 移入 `.trip-map-stage` 与地图同层，固定在右侧（纵向落在 35% 以下、65% 浮层覆盖区内），不再随浮层档位移动或收缩；仅保留播放/暂停（图标缩至 14px）、竖向进度条（旋转 90°）、×15 / ×30 / ×60 三档倍速（每档按「×」在上、数字在下的两行竖排），去掉 ×5 与车速读数；浮层上滑后位于更高层级（z-index 10）完整盖住回放竖条区域。
  - 浮层两档（`pages.tsx`、`detail.css`）：去掉 90% 全展档，仅保留把手（露出 68px）↔ 65% 展开；`TripSheet` 浮层高度固定 65%，拖动跟手、松手按速度阈值（±0.35px/ms）或过半位置吸附，点击把手切换，提示文案为「上滑查看 / 下滑收起」。内容顺序改为曲线（四轨合并图）→ 行程数据 → 起终点；滚动容器 `touch-action: pan-y`、`overscroll-behavior: contain`、保留原生惯性，移除浮层常驻 `will-change: transform` 并减轻阴影，缓解展开后内容滑动卡顿与底部显示不全。
  - 行程数据默认全部展开（`DetailMetrics.tsx`）：`MoreTripMetrics` / `ExpandableMetrics` 新增 `showAll` 参数，沉浸式浮层下忽略旧折叠行数记忆，默认展示全部指标行（仍可手动拖动收起），不再压成 3×2 紧凑格。
  - 侧滑保护：`.trip-map-playback` 加入 `useSwipeBack` 的 protectedControls，避免拖动进度条或倍速时误触返回。
  - 验证：typecheck、build 通过；`pnpm test` 全量 204 项中 201 通过，剩余 3 项为既有的 `harmony-release-paths` Windows 环境失败（与 v0.1.70 一致，本轮未新增单测）。

- **v0.1.72 修复行程详情浮层内上下滑动带动整屏；取消行程数据折叠小挡板**：
  - 整屏滑动根因：`ui/usePageScroll.ts` 的页面下拉回弹监听挂在 `.view.app-view` 上，沉浸式详情外层是 `overflow:hidden` 的不可滚动容器，纯上下滑动会被判定为“到边界下拉”，给 `.app-scroll-content > .page` 写入 `--page-pull` 把地图与浮层整页向上/下平移；斜向或先横滑会先触发 `resetPull`，因此只有斜滑/先左右滑后上下滑才正常。
  - 修复：`usePageScroll` 的 `touchstart` / `touchmove` 排除 `.trip-detail-immersive`（沉浸式地图 + 浮层整个区域），不再对整页施加回弹位移；浮层内改由 `.trip-sheet-body` 自身原生滚动承载，`touch-action: pan-y`、`overscroll-behavior: contain` 保持。
  - 行程数据全部展开（`DetailMetrics.tsx`、`detail.css`）：`MoreTripMetrics` 在沉浸式浮层（`showAll`）下直接平铺全部指标行，不再渲染 `ExpandableMetrics` 的拖动显隐小挡板（`trip-metrics-handle`）与固定高度裁剪；同时去掉 `.record-stack` 的底部预留空隙并给数据卡片补 12px 底部内边距；非沉浸式标准详情页保持原有的折叠交互。
  - 验证：typecheck、build 通过；`pnpm test` 全量 204 项中 201 通过，3 项既有 `harmony-release-paths` Windows 环境失败。

- **v0.1.73 行程详情回放竖条细节修正：竖向进度改为从上往下、播放/暂停图标居中**：
  - 竖向进度条（`detail.css`）：旋转角度由 `rotate(-90deg)` 改为 `rotate(90deg)`，最小值在顶端、最大值在底端，回放进度与拖动方向都由上往下。
  - 播放/暂停图标（`TripPlayback.tsx`）：不再使用带描边、包围盒偏右的通用 `Icon`，改为内联纯填充 SVG（播放三角形水平包围盒居中于 12×12 视框、暂停双竖条对称），在 14px 尺寸下居中且更清晰。
  - 验证：typecheck、build 通过；`pnpm test` 全量 204 项中 201 通过，3 项既有 `harmony-release-paths` Windows 环境失败。

- **v0.1.74 轨迹长图保存到相册（iOS）；长图补齐起终点、全部行程数据与四轨曲线**：
  - 保存到相册（`native/ios/LeapPlugins.swift`、`scripts/ios-project.rb`、`platform/settings.ts`、`ExportTrack.tsx`）：`LeapSettings` 新增 `savePhoto`，复用缓存分块写入与 PNG 校验，`PHPhotoLibrary.requestAuthorization(for: .addOnly)` 仅申请「添加照片」权限后 `creationRequestForAssetFromImage(atFileURL:)` 写入系统相册，返回 `{ saved, reason?: 'denied' | 'failed' }`；`ios-project.rb` 注入 `NSPhotoLibraryAddUsageDescription`。导出弹窗选 PNG 时长图主按钮在 iOS 改为「保存到相册」（Android/网页保持原导出），去掉保存到文件备选；成功关闭弹窗提示「已保存到相册」；相册权限被拒时不关闭弹窗，显示「未允许添加照片」并主按钮切为「去设置」（`open({ target: 'settings' })`），返回后可再次保存；底图失败保留「导出不含底图的长图」回退。
  - 长图版式（`trackPoster.ts`、`trackExport.ts`、`data/ha/measurements.ts`）：地图卡去掉底部时间条（高度收紧为 674），速度色带图例补充「速度」标签；新增独立「起点 / 终点」卡（云地名优先，缺失回落坐标，显示时间/地点名，进行中显示「最新定位」）；新增「行程数据」卡（3 列关键指标：平均速度、耗电、百公里电耗、最高速度、SOC 消耗、静止等待；两列明细行：预估费用、采样比例、表显起止续航与达成率、CLTC 起止续航与达成率、车内最低/最高温、起点电量，缺失项自动省略）；轨迹曲线扩展为四轨「速度 → 功率 → 电量 → 电池温」，顺序与配色对齐 App 内曲线（速度 `#286bb5`、功率 `#228360`、电量 `#8b5cf6`、电池温 `#d98200`），功率轨读轨迹采样中的 `power`（`withTrackSamples`/`Trips` 新增 `powerSamples`，缺失时回退 `trip.telemetry`），无采样的轨自动隐藏并收缩长图高度；新增页脚（轨迹点数与生成时间）；画布高度按内容动态计算。
  - 验证：typecheck、build 通过；`pnpm test` 全量 204 项中 201 通过，3 项既有 `harmony-release-paths` Windows 环境失败（轨迹导出 7 项单测全部通过）；另用桩 Canvas 跑通 `trackImage` 全流程，核对行程数据卡片与四轨字段输出。Codemagic 需重新出包真机验证相册权限弹窗、保存成功/拒绝提示、长图各分区显示与四轨曲线。

- **v0.1.75 修复 iOS 保存到相册无权限弹窗/总是失败；回放竖条播放/暂停图标绝对居中**：
  - 保存相册失败根因（`native/ios/LeapPlugins.swift`）：JS 调用 `LeapSettings.saveTripPhoto`，但原生 `pluginMethods` 与 `@objc` 方法名写成了 `savePhoto`，Capacitor 按方法名精确匹配查找 selector 失败抛出 `No method found`，被 `platform/settings.ts` 的 `catch` 统一归为 `failed`，因此既没有弹出「添加照片」系统授权弹窗，也总提示「无法保存到相册，请重试。」。修复：原生方法与 `pluginMethods` 统一改名为 `saveTripPhoto`；`PHPhotoLibrary.requestAuthorization(for: .addOnly)` 改在主线程发起确保系统权限弹窗正常出现；`performChanges` 失败时在结果中附带 `detail` 便于后续排查。`ios-project.rb` 已注入 `NSPhotoLibraryAddUsageDescription`。
  - 回放竖条图标偏右（`app.css`、`detail.css`）：`<button>` 在 iOS WebKit 下默认外观/内边距会干扰 `display:grid; place-items:center` 对子 SVG 的居中，导致图标贴到圆圈右侧；改为按钮 `position:relative; padding:0; line-height:0; -webkit-appearance:none; appearance:none`，子 SVG 绝对定位 `left/top:50%; transform:translate(-50%,-50%); display:block`，竖条内 28px 圆与 14px 图标尺寸覆盖保持不变，播放三角与暂停双竖条均落在圆心。
  - 验证：typecheck、build 通过；`pnpm test` 全量 204 项中 201 通过，3 项既有 `harmony-release-paths` Windows 环境失败；无头浏览器渲染核对播放/暂停图标在圆内水平垂直居中。Swift 无法在 Windows 编译，待 Codemagic 出包真机验证首次保存弹出相册权限询问、允许后相册出现长图、拒绝后「去设置」流程。


- **v0.1.76 轨迹长图版式调整：地图加高一倍、去点数/页脚/Logo 卡、行程数据两列化并补齐电池温度曲线**：
  - 版式（`trackPoster.ts`）：去掉顶部 Logo 卡与「零控」文字，标题区只留「行程轨迹」、日期、行驶里程、行程耗时；地图卡 `mapTop 340 / mapHeight 1348`（原 674，约扩大一倍），墨卡托投影中心移到 `(540,1021)`，纵向约束由 444 放宽到 1118；地图内不再显示「xx 个轨迹点…」说明，速度色带图例贴到卡片底部；删除最底部「xx 个轨迹点 · 生成于… · 零控」页脚，画布高度收紧。
  - 行程数据（`detailPairs`）：两列 5 行——左列「预估费用 / 起始表显续航 / 结束表显续航 / 续航达成率 / 车内最低温」，右列「采样比例 / CLTC 起始表显续航 / CLTC 结束表显续航 / CLTC 续航达成率 / 车内最高温」，删除「起点电量」；缺失项单格留空、整行皆空才省略。
  - 曲线：四轨「速度 · 功率 · 电量 · 电池温」标题右侧统一标注最高/最低；功率为负时纵轴自动包含负刻度并保留负号（如 `最高 48 kW · 最低 -12 kW`），速度最低固定显示实际最小值；副标题随可用轨动态生成（缺电池温时自动省略）。
  - 电池温度（`trackExport.ts`）：`withTrackSamples` 合并 `trip.batteryTemperatures`、参数 `temperatures`、`trip.telemetry[].batteryTemp`、轨迹点 `batteryTemp` 四路来源按时间排序去重，不再因 `temperatures=[]` 丢失温度轨。
  - 验证：typecheck、build 通过；`pnpm test` 全量 204 项中 201 通过，3 项既有 `harmony-release-paths` Windows 环境失败（同步更新投影中心断言 y=1021）；无头浏览器渲染长图预览核对版式、功率负值刻度与电池温度轨。


- **v0.1.77 消息通知四项修复：服务页签总数/加载更多、车辆消息读取、已读状态持久化**：
  - 服务页签「共 126 条」与「加载更多」报错（`notificationsModel.ts`、`NotificationsPage.tsx`）：服务通知实际列表字段为 `msg`，第 2 页响应 `{"data":{"pagenum":2,"total":126,"msg":[],"pagesize":0,"pages":7}}` 因 `msg` 不在列表键中触发 `parse-invalid`。`LIST_KEYS` 增加 `msg/msgs`，成功响应 `data:null` 也按空页解析；分页改为「返回条数不足一页即无更多数据」，不再单看与实际条数不符的 `total`（服务页签实际只有 2 条时不再显示「共 126 条」与「加载更多」），列表底部只在还有下一页时显示「已加载 N 条」，否则显示「共 N 条，其中 M 条未读」；加载更多失败只提示分页错误，不再清掉已加载列表。
  - 车辆页签无法读取官方消息（`carNotifications.ts`）：请求按 IPA 的 `GET v3/api/push/record/query?pageNum&pageSize` 补齐当前车辆 VIN 与车型签名头（失败再退回不带 VIN 的账号级签名），兼容 `code:100 / 未找到数据` 及 `data:null` 为空列表，解析失败附带响应摘要；最终失败统一包装为 `unavailable:car:...` 并在页面显示具体错误（kind/HTTP 状态/业务码），不再只显示泛化提示。
  - 点击通知后重新进入仍显示未读（`NotificationsPage.tsx`、`notifications.ts`）：①点击行时先乐观更新并落盘本地已读记录（`leapcontrol:notifications-read:<scope>`，按页签保存最多 400 条），重新进入页面/应用仍保持已读；②带链接的通知先等待已读接口最多 2 秒再跳转，避免页面切换/进入后台中断请求；③未确认成功的已读写入待同步队列（`leapcontrol:notifications-pending:<scope>`），下次进入页面自动补报；④普通通知已读路径兼容 IPA 字面量 `v3/shared/setmessagestatus` 与 `msgcenter/v3/shared/setmessagestatus`，并要求 HTTP 200 且业务码成功才算已读上报成功（404/405 立即切换下一路径）。
  - 验证：typecheck、build 通过；`pnpm test` 全量 206 项中 203 通过（新增服务通知 `msg` 列表/空尾页与 `data:null` 空页解析测试 2 项），3 项既有 `harmony-release-paths` Windows 环境失败；待 Codemagic 出包真机验证服务页签条数与无多余加载更多、车辆页签显示落锁/充电等消息、点击通知后从「我的」重进仍为已读。

- **v0.1.78 车辆消息签名变体重试与每日签到抽奖页直开**：
  - 车辆页签仍报签名错误（`carNotifications.ts`、`LiveClient.ts`）：v0.1.77 真机报 `car:err:零跑云未通过车端签名校验:signature:http-200:code-302010205`，说明请求已到网关但签名/身份组合未被接受。现按官方 `LMVNetworkingTool + LMVServerEnvironmentManager` 实际做法扩展重试矩阵：依次尝试新网关 `app-gw-global-master` 与旧网关 `appgateway`、账号登录用户 ID 与车端用户 ID、带当前车辆 VIN/车型与不带 VIN，普通签名全被拒后再补 `nonce`（官方 HttpHeadString 字段）签名重试；仅签名错误（或 404/405 路由不存在）才换下一组合，401/凭证失效/限流立即交给外层续期，避免误报与刷接口。`signedHeaders` 新增可选 `extra` 参数用于追加 nonce 等签名字段，不影响既有车控请求。
  - 每日签到「提示正在打开页面但一直打不开」（`luckyDraw.ts`、`pages.tsx`）：截图显示连续签到 84 天、`check-lottery` 已返回有资格，但 `sign-homepage-info` 未解析出 `lotteryUrl`，原逻辑 `hasChance = eligible && !!lotteryUrl` 误判为「今日无抽签机会」，所以只显示文案、从未调用打开。现改为只要有抽奖资格（`eligible`）就打开：优先 `lotteryUrl`（扩展从 `rewardList[].luckyDraw`、`signInfo.luckyDrawDtoList[]`、`signReward`、`luckyDraw` 等字段提取），取不到则回退官方每日签到页 `signInURL`；两处均通过 `LeapOfficialPage` 打开并注入登录身份（`LMAccID`/`APPToken`/`LMImei` 等）且带 `autoDraw` 自动尝试点击抽奖，标题按目标页区分「幸运大抽奖」/「每日签到」，失败时仍给出明确状态提示。
  - 验证：typecheck、build 通过；`pnpm test` 全量 206 项中 203 通过，3 项既有 `harmony-release-paths` Windows 环境失败；待 Codemagic 出包真机验证车辆页签可读取落锁/充电等消息与每日签到有资格时直接弹开带登录态的官方抽奖/签到页。

- **v0.1.79 取消记录列表左滑导出/删除交互，导出保留在详情页**：
  - 记录列表（`RecordRow.tsx`、`ChargeBriefRow.tsx`、`pages.tsx`）：行程行与充电简洁行不再接收 `onExport`/`onDelete`，不再绑定左滑、长按、右键、Delete 键等动作，也不渲染 `.record-row-actions` 导出/删除按钮；列表行只负责点击进入行程/充电详情。
  - 新增 `RecordLink.tsx` 取代原 `SwipeRecord.tsx`（已删除），保留 `.record-swipe` 外层容器以维持列表分隔线与卡片阴影样式；`records.css` 清除左滑动作区、拖动位移与 `--record-drag`/`--action-width` 相关样式。
  - 导出入口仍在详情页：行程详情头部下载图标不变；充电详情头部新增「导出充电记录」图标（`ChargeDetail` 自管 `ExportRecords` 单条导出 Sheet），避免移除左滑后单次充电无法单独导出。列表行单条删除入口一并取消，`记录设置 → 清理本地记录` 仍可清理本车本地记录与离线缓存。
  - 验证：typecheck、build 通过；`pnpm test` 全量 206 项中 203 通过，3 项既有 `harmony-release-paths` Windows 环境失败；待 Codemagic 出包真机确认列表左滑不再出现导出/删除按钮、详情页导出正常。

- **v0.1.80 打开 App 距上次刷新超过 1 小时自动刷新车况，1 小时内保持缓存**：
  - `stateCache.ts` 新增 `CAR_STATE_AUTO_REFRESH_MS = 60 * 60_000` 与 `isCarStateRefreshDue(fetchedAt, now)`：从未刷新（无缓存/`fetchedAt` 无效）或距上次成功刷新超过 1 小时才需要刷新；正好 1 小时及以内不自动刷新。
  - `context.tsx` 在车况查询就绪后监听冷启动、`visibilitychange` 与原生 `appStateChange(isActive)`：触发时读取该车查询状态的 `dataUpdatedAt`（冷启动为缓存里的 `fetchedAt`），仅在到期且未在请求中时自动 `refetchQueries`（不弹 toast，刷新按钮正常显示 busy）；请求中/锁屏隐藏/切换车辆等不会重复触发。仍保留 `staleTime: Infinity`、`refetchOnMount/WindowFocus/Reconnect: false`，回到 App 未超 1 小时继续展示上次车况。首页刷新按钮提示文案同步更新。
  - 验证：typecheck、build 通过；`tests/state-cache.test.ts` 新增到期边界单测（无缓存、30 分钟、恰好 1 小时、超 1 小时 1 毫秒、未来时间）；`pnpm test` 全量 207 项中 204 通过，3 项既有 `harmony-release-paths` Windows 环境失败；待 Codemagic 出包真机确认：1 小时内重开 App 不请求车况、超过 1 小时后重开/回前台自动刷新一次。

- **v0.1.81 通知点击立即跳转并带登录态打开消息；App 行程车速色阶对齐魔搭**：
  - `NotificationsPage.tsx`：点击通知改为立即打开链接，已读上报不再 `await Promise.race([syncRead, 2s])` 阻塞跳转（改为后台静默上报，失败仍写入 pending 下次补报），并加 `openingRef` 防止连点重复打开；修复未读通知第一次点击只闪一下（未读标记消失）却不进消息、第二次点击才打开的问题。
  - 官方 H5 登录态/「下载App」提示：`notificationsModel.ts` 新增 `officialAppURL()`，对官方域名链接强制把 `sr` 改写为 `app`（覆盖已有的 `sr=h5` 等分享值），并同步写入 hash 路由查询参数（`#/path?id=1`）；`LeapOfficialPagePlugin.swift` 的 `appURL()` 做同样处理（官方页内 `LMPushURL`、`target=_blank` 跳转同样生效）。`reservation-bridge.js` 的 `LMGetID1()` 改为返回带 `then/catch/finally` 且 `toString()` 为身份 JSON 的混合对象，兼容新版 H5 `LMGetID1().then(...)` 与旧版同步读取两种调用方式，页面据此识别登录账号。
  - 车速色阶：新增 `features/vehicle/speedScale.ts`（`speedColor()`、`SPEED_COLORS`、`SPEED_BANDS`），与魔搭 `web_ui.py` 的 `speedColor()` 完全一致——按绝对车速 km/h 分 5 档：0~15 `#ef4444` 红、15~30 `#f59e0b` 琥珀、30~55 `#22c55e`、55~95 `#16a34a`、>95 `#15803d` 深绿（慢=红、快=绿）。`AmapView.tsx` 轨迹分段不再按行程相对速度归一化，改用同一函数；`trackPoster.ts` 长图轨迹同样改用绝对阈值（无速度点仍用灰色）；地图左下角图例改为红→绿渐变并标 `0` / `95+ km/h`（`app.css` 同步改色）。
  - 验证：typecheck、build 通过；新增 `tests/speed-scale.test.ts` 与 `officialAppURL` 单测；`pnpm test` 全量 210 项中 207 通过，3 项既有 `harmony-release-paths` Windows 环境失败；待 Codemagic 出包真机验证通知首次点击即进入消息正文且不出现「下载App」提示、行程轨迹/长图车速配色与魔搭一致。

- **v0.1.82 官方 UGC 详情页补齐「写评论」底栏并隐藏「下载App」底栏**：
  - 根因：官方 App 在资讯详情（apptec `lpv/community-detail.html`）与动态详情（`lpv/dynamic-details.html`）外层提供原生「写评论… + 评论/收藏/点赞」底栏（IPA 中 `写评论...`、`LPMCommentBarWithDefaultInteractive`、`issueCommentWithpId:infoId:...`），H5 自身只有评论列表与「下载App」底栏；我们的 WKWebView 壳没有原生底栏，因此只能看评论不能写评论。
  - 新增 `public/ugc-bridge.js`（`vite.config.ts` 构建白名单已加入，打包进 `dist/ugc-bridge.js`）：在官方 UGC 详情页隐藏带「下载App」的底栏，注入固定底栏 `#lp-ugc-bar`（「写评论...」输入框 + 评论气泡与评论数）与底部输入弹层 `#lp-ugc-mask`；提交调用 `POST /comment/save`（`pId/infoId/uIdReply/orgContent/source/businessSource/commentSource` 等表单字段，携带 `XFX-CDN-CROSS-NODE: APPToken` 与 `C-VERSIONS: H5`，401 时 `LPMRefreshToken` 后重试一次），成功后 toast「评论已发布」并刷新页面；启动时按 `businessSource`（动态 `userPost` GET / 资讯 `information` POST）请求 `/comment/list` 读取评论数，失败回退 `/comment/commentTotal`；含键盘避让（visualViewport）。
  - `native/ios/LeapOfficialPagePlugin.swift`：`officialPageOpen` 在原有桥接脚本之外对所有官方页面注入 `ugc-bridge.js`（`.atDocumentEnd`，主框架；脚本内部按域名与路径自行判断，页内导航后同样生效）。
  - `public/reservation-bridge.js`：① 补齐新版社区 H5（`community.leapmotor.cn`）`LeapJSBridge` 依赖的 `getLpAppVersionData()`（返回 `versionName: 1.22.77`、`versionCode: 122077` 等）、`canScroll`、`canVideoAutoplay`、`LPMGetThumbImg`、`LPMOpenNativeNewPhotoPicker`、`LPMPreviewImageAndVideo`、`LPMUploadImageOrVideoToOSS`；② 新增 `__lpHideDownloadBars()`（DOMContentLoaded + MutationObserver），只隐藏包含 `#downloadAppBtn` 或「下载App」文案的 `.foot-box` / `.bottom-ad`，不误伤预订、门店页同名的下单底栏。修复图1活动/资讯页底部仍出现「零跑汽车 购车·控车·聊车 + 下载App」的问题。
  - 测试：新增 `tests/official-ugc-bridge.test.ts`（校验桥接脚本、构建白名单、Swift 注入点与社区 H5 桥接成员），清理 `tests/notifications.test.ts` 中重复的 `officialAppURL` 用例；typecheck、build 通过；`pnpm test` 全量 211 项中 208 通过，3 项既有 `harmony-release-paths` Windows 环境失败。待真机验证：资讯/动态详情底部显示「写评论...」、能发布评论且评论数正确、原「下载App」底栏消失。

- **v0.1.83 修复官方 UGC 详情页写评论报「评论对象不存在，请刷新」**：
  - 根因一：资讯详情（apptec `community-detail.html`）的官方写评论入口受详情接口 `commentStatus` 控制（`1` 可评论，`0` 已关闭）；实测旧资讯 `id=1/2/100` 为 `1` 且 `/comment/list` 有数据，新资讯如 `15788724`、`1000`、`2000` 为 `0` 且评论列表 total=0。v0.1.82 无条件挂出「写评论...」底栏，在评论已关闭的年度活动资讯上提交被服务端拒绝，返回「评论对象不存在，请刷新」。
  - 根因二：v0.1.82 提交 `/comment/save` 的表单字段与官方 App 不一致。反汇编官方 IPA `LPMCommentTools` 确认官方只发 13 个字段：`deviceId, pid, infoId, uIdReply, orgContent, apiCommentId, source, businessSource, userIds, topRankId, topRankType, token, commentSource`；其中帖子/资讯顶层评论 `pid="-1"`（评论回复才是评论 ID）、`apiCommentId="0"`、`uIdReply="-1"`、`source="app"`，`delegationToken` 映射成字段 `token`（顶层为空）。旧实现误用 `pId`、`delegationToken`，且缺少 `deviceId`/`token` 并多传 `content`/`versionNumber`。
  - `public/ugc-bridge.js`：① 先请求详情（资讯 `/information/getInformationDetail {id, source:'app'}`、动态 `/infoUserPosted/get {id, uId:'', source:'h5'}`），`commentStatus` 非 `1` 或资讯详情不存在时只隐藏「下载App」底栏、不挂写评论底栏（与官方一致），可评论时用详情 `inputBoxTitle` 作占位文案；② 提交表单改为官方 13 字段（`pid:'-1'`、`uIdReply:'-1'`、`apiCommentId:'0'`、`deviceId` 取身份 `LMImei`、`topRankId=infoId`，去掉 `pId`/`content`/`delegationToken`/`versionNumber`/`commentSource:'app'`）。
  - 测试：`tests/official-ugc-bridge.test.ts` 增补断言（13 字段、评论开关判断、详情接口、旧字段不再出现）；typecheck、build 通过（`dist/ugc-bridge.js` 已含 `getInformationDetail`）；`pnpm test` 全量 211 项中 208 通过，3 项既有 `harmony-release-paths` Windows 环境失败。待真机验证：评论已关闭资讯不再显示写评论底栏；可评论的资讯/动态可正常发布评论并刷新评论数。

- **v0.1.84 修复「关闭蓝牙钥匙」一直卡在「正在关闭…」**：
  - 根因：iOS `native/ios/VehicleBluetoothPlugin.swift` 的 `disableKey` 在无就绪链路（界面「蓝牙未连接」）时会新建 pending 链路去连车端同步关闭配置，并把 `CAPPluginCall` 挂在 `link.disableCall` 上；期间只要 `close()` 被调用（`didFailToConnect` 连接失败、`didDisconnectPeripheral` 断链、切后台 `backgrounded`、旧 `.auth/.config` 超时等），`close()` 只 reject 了 `link.connecting` 与 `link.pending?.call`，从未结算 `disableCall`，且 `self.link` 被清空后 `.disable` 兜底定时器的 `self.link === pending` 守卫也失效 —— JS 侧 `disableKey()` Promise 永不返回，`busy` 恒为 true，按钮停在「正在关闭…」，弹窗 X 也因 `busy` 失效。
  - `app/native/ios/VehicleBluetoothPlugin.swift`：① `close()` 补 `if let call = link.disableCall` 结算——清 `disableCall/pendingDisable`、`VehicleKeyEnrollment.remove()` 停用本机钥匙并 `call.resolve(["enabled": false, "pendingDisable": true])`（等价「车端未确认关闭设置」兜底）；② `sendDisableConfiguration` 发送关闭配置帧前 `cancel(.auth)`、`cancel(.config)`，避免旧阶段超时提前打断关闭流程。
  - `app/src/features/vehicle/vehicleBluetooth.ts`：`disableKey()` 加 20 秒 `Promise.race` 超时保护，超时抛「关闭蓝牙钥匙超时，请靠近车辆后重试。」，界面不再无限转圈。
  - `app/src/features/vehicle/BluetoothKeyCard.tsx`：`close()` 改为 `if (busy && sheet !== 'disable') return;`，关闭进行中也能点 X 退出确认弹窗。
  - 测试：新增 `tests/bluetooth-disable.test.ts`（iOS close 结算 disableCall、发送前取消旧超时、20s 超时保护、弹窗守卫）；typecheck、build 通过；`pnpm test` 仅 3 项既有 harmony Windows 环境失败。待真机：蓝牙未连接时点「关闭蓝牙钥匙」10 秒内完成并提示「已停用本机蓝牙钥匙。车辆未确认关闭设置，请靠近车辆后重试。」，弹窗可随时关闭。

- **v0.1.85 首页车况刷新与充电管理刷新统一为同一个动作**：
  - 问题：首页刷新只刷车况，充电管理页的刷新按钮在车况之外另起一路并发 `refetch` 充电配置（上限/预约/健康充电）与预热预约；两处 loading 各自只跟踪车况 query、toast 文案只提车况，且首页（含打开 App/回前台满 1 小时的自动刷新）不会更新充电配置 —— 同一功能在两处表现不同步。
  - `app/src/features/context.tsx`：`refresh(notify)` 在云端模式下改为 `Promise.all([车况 refetch, refreshChargingConfig()])`；新增 `refreshChargingConfig` 同时刷新 `['cloud','charge-plan',cloudKey]`（充电上限/健康充电/预约充电）与 `preheatSchedulesKey(cloudKey)`（电池预热预约），以 `Promise.allSettled + cancelRefetch:false` 避免取消在途请求；打开 App/回前台且距上次刷新超过 1 小时的自动刷新同样带上充电配置。`useVehicleRefreshing()` 的 busy 判定改为车况 + 充电配置 + 预热预约三者 `useIsFetching` 之和，首页与充电管理两处按钮的转圈/禁用状态由同一来源驱动。
  - `app/src/features/vehicle/pages.tsx`：充电管理页刷新按钮去掉独立的 `chargingConfig.refetch()`，只调用 `model.refresh(true)`（与首页同一个动作），aria-label/title 与首页一致为「手动刷新车况与充电配置（距上次刷新超过 1 小时，重新打开 App 会自动刷新）」。
  - `app/src/features/vehicle/Home.tsx`：首页刷新按钮 title 补充「与充电配置」，与充电管理页文案一致。
  - 测试：typecheck 通过；`npm test` 仅 3 项既有的 `harmony-release-paths` Windows 环境失败（与本次改动无关）。待真机/验收：首页点刷新时充电管理页的充电上限、预约充电、健康充电、电池预热预约同时更新且按钮同步转圈；充电管理页点刷新后返回首页车况与时间戳已更新；距上次刷新超过 1 小时重开 App 自动刷新时两处数据一并更新。

### 版本与交付清单（v0.1.40～v0.1.85）

| 版本 | build | 关键改动 |
| --- | --- | --- |
| 0.1.40～0.1.42 | 63～65 | 充电详情补录字段、采样比率与预估费用对接准备 |
| 0.1.43 | 66 | 充电详情每公里成本、魔搭 6.0.39 口径对齐 |
| 0.1.44 | 67 | 采样比率/预估费用/静止等待云端同源，回放与充电合并单图 |
| 0.1.45 | 68 | 统计页仅呈现官方完整日、今天不呈现 |
| 0.1.46 | 69 | 预约维保原生桥接与官方 H5 身份注入 |
| 0.1.47 | 70 | 我的能量、签到后自动抽奖、Xcode 27.2 与 Vite 白名单修复 |
| 0.1.48 | 71 | 预约入口与签到/抽奖链路按官方实测修正 |
| 0.1.49 | 72 | 门店列表定位回调、能量明细求和兜底、官方充电记录卡片 |
| 0.1.50 | 73 | 自动签到后显示当前能量、能量页数值修正 |
| 0.1.51 | 74 | 我的预约入口、官方 H5 链接与返回导航增强 |
| 0.1.52 | 75 | 统计卡数据源切魔搭官方库并接入累计快照（魔搭 6.0.44） |
| 0.1.53 | 76 | 修复今日里程误显示昨日数据、统计卡片无法删除 |
| 0.1.54 | 77 | 官方统计与官方充电记录落盘离线缓存 |
| 0.1.55 | 78 | 行程详情同步 CLTC 起止续航与 CLTC 续航达成率（魔搭 6.0.53/54 口径） |
| 0.1.56 | 79 | 行程详情「结束电量」改为魔搭同口径「SOC 消耗」（含能量回收标记） |
| 0.1.57 | 80 | 行程起终点同步魔搭已翻译短地名，不再重复反查高德 |
| 0.1.58 | 81 | 「我的」页新增官方「我的权益」H5 入口 |
| 0.1.59 | 82 | 「我的」页新增官方「我的维保」H5 入口（CarCalendar） |
| 0.1.60 | 83 | 官方通知清单接入（我的 → 消息通知）＋统计页两张保养提示卡片 |
| 0.1.61 | 84 | 蓝牙钥匙 9 项改进：分阶段定时器、code17/code9 分离、锁事件全阶段接收、AA AC 回包上抛、重连退避、周期扫描、MD5 UUID 识别、写序列跟踪、诊断落盘 |
| **0.1.62** | **85** | **官方通知接口 iOS 请求头对齐（APPPlatform=iOS、XFX-CDN-VRS=v4）、360 天时间窗、业务错误码诊断** |
| 0.1.63 | 86 | 通知接口 500 兼容重试（多组请求头 + 时间窗收窄）与非 JSON 响应体诊断 |
| 0.1.64 | 87 | 通知接口补齐 `accessToken` 请求头（`result:-2 请求失败` 仍待进一步排查） |
| 0.1.65 | 88 | 驻车记录精简行新增「掉电幅度 -x.x%」字段 |
| 0.1.66 | 89 | 一键备车预设新增空调内/外循环设置 |
| **0.1.67** | **90** | **通知接口移除 JSON Content-Type 修复 result:-2；车辆页解锁/上锁拆分为两个按钮** |
| **0.1.68** | **91** | **通知失败诊断带异常原文与响应结构兼容解析；「我的」页实验功能改名每日签到并移到车辆外观下方** |
| **0.1.69** | **92** | **通知页新增服务/车辆通知与点击已读；官方 H5 补 sr=app、身份字段与桥接修复「下载App」提示及返回失效** |
| **0.1.70** | **93** | **行程详情全屏固定地图 + 回放倍速悬浮条 + 三档可拖拽曲线/明细浮层；充电管理充电中新增预计剩余时间（车辆上报优先、功率估算兜底）** |
| **0.1.71** | **94** | **行程详情回放控件改右侧窄竖条（与地图同层，浮层上滑盖住）；浮层精简为把手 / 65% 两档；行程数据全部指标行默认展开，优化浮层滚动流畅度** |
| **0.1.72** | **95** | **修复行程详情 65% 浮层上下滑动带动整屏；取消行程数据拖动显隐小挡板，直接平铺全部数据行** |
| **0.1.73** | **96** | **行程详情回放竖条细节修正：竖向进度改为从上往下；播放/暂停图标改为居中纯填充 SVG** |
| **0.1.74** | **97** | **轨迹长图 iOS 保存到相册（仅添加权限、拒绝可去设置）；长图新增起终点卡、全部行程数据卡、四轨曲线（含功率轨）与速度色带图例** |
| **0.1.75** | **98** | **修复保存相册方法名不匹配导致无权限弹窗且总是失败；回放竖条播放/暂停图标改为绝对定位居中** |
| **0.1.76** | **99** | **长图版式调整：地图加高一倍、去掉点数/页脚/Logo 卡、行程数据两列化（删起点电量）、速度/功率标题标最高最低（保留功率负号）、补齐电池温度曲线** |
| **0.1.77** | **100** | **消息通知修复：服务页签按实际条数显示且不再加载更多报错；车辆消息补齐 VIN 签名与错误明细；已读状态本地持久化、跳转前等待上报并自动补报** |
| **0.1.78** | **101** | **车辆消息签名多组合重试（新旧网关/账号与车端身份/VIN/nonce）；每日签到有抽奖资格即带登录态直开官方抽奖页或签到页并自动尝试抽奖** |
| **0.1.79** | **102** | **取消行程/充电记录列表左滑导出/删除交互（列表行仅点击进详情）；导出保留在详情页并补齐充电详情导出按钮** |
| **0.1.80** | **103** | **打开 App / 回到前台时距上次车况刷新超过 1 小时自动刷新，1 小时内保持缓存不自动刷新** |
| **0.1.81** | **104** | **通知点击立即进入消息并带登录态打开官方 H5（强制 sr=app/兼容 LMGetID1 Promise）；App 行程轨迹与长图车速色阶统一为魔搭红慢绿快 5 档** |
| **0.1.82** | **105** | **官方 UGC 资讯/动态详情页隐藏「下载App」底栏并补齐「写评论...」底栏与评论数；补社区 H5 LeapJSBridge 版本/媒体桥接** |
| **0.1.83** | **106** | **修复官方UGC详情页写评论报「评论对象不存在」：资讯按 commentStatus 控制写评论入口；/comment/save 表单对齐官方 13 字段（pid=-1/apiCommentId=0/deviceId/token）** |
| **0.1.84** | **107** | **修复「关闭蓝牙钥匙」一直卡在「正在关闭…」：iOS 关闭流程被断链/连接失败/切后台打断时兜底结算 disableCall 并停用本机钥匙；发送关闭配置前取消旧超时；JS 加 20 秒超时保护；关闭中可退出弹窗** |
| **0.1.85** | **108** | **首页车况刷新与充电管理刷新统一为同一个动作：刷新车况时一并刷新充电上限/健康充电/预约充电/电池预热预约；两处按钮共用 busy 状态与文案；满 1 小时自动刷新同样同步充电配置** |
| **0.1.90** | **113** | **修复 Codemagic 编译报错：`VehicleBluetoothPlugin` 无 `enrollment` 成员——座舱 `mobileControl` 证书的保存与内存刷新移至 `IOSVehicleKeyConnection.storeCallCarMaterial(_:call:)`，校验身份与证书后落盘并更新连接实例缓存，失败时保留本机旧证书；补强直进直出测试覆盖证书优先选择与保存路径** |
| **0.1.89** | **112** | **修复座舱直进直出 `AA AC type=0` 无法解密：对齐官方 1.22.78 反汇编，座舱 EEED 认证改用 `syncBluetoothKeys` 返回的 `mobileControl` 证书（`businessType=1`、keyType 强制为国密 `1`），不再复用普通无感钥匙 `bluetoothKey`；云端同步解析 `mobileControl` 并随证书下传，原生单独持久化且座舱认证优先使用（旧记录回退 `bluetoothKey`），进入直进直出前自动刷新最新座舱证书（离线回退已保存），诊断 trace 标注所用证书类型** |
| **0.1.88** | **111** | **修复直进直出两处真机问题：① 浮层菜单入口移除跳转前的 `close?.()`（其 `replace` 会改写历史记录导致来源页丢失，返回又跳完整控制页），返回可回到原浮层菜单；② 座舱 `AA AC` 回包不再以 `type=0` 直接判认证失败，改为解密 payload 后按五段状态串推进状态机，失败文案带出回包类型与十六进制前 24 字节，便于真车联调定位** |
| **0.1.87** | **110** | **修复直进直出「点击入口跳完整控制页」与「退出后跳第二个菜单」：`/control/:feature` 改挂 `ProximityPage`，两处入口用 `useOpenChildPage` 记录来源页，返回按钮 `returnToOrigin` 回到原浮层菜单或完整控制页；座舱认证失败保留诊断 trace（`lastTrace`）并在页面展示「连接诊断详情」，失败文案带车端回包类型，便于真车联调定位协议 1.3/1.5 与 CCC/UWB 兼容问题** |
| **0.1.86** | **109** | **零控 App 新增 iOS 真机「直进直出」：复用蓝牙钥匙证书与旧工程 EEED/EEE2 座舱协议（`AA AE` 认证、`AA AB` order 帧、`AA AC` 五段状态解析），长按前进/后退、松手/失焦/切后台/1s 回包超时立即急停、恢复不自动续发方向、退出 order 3→6 收尾；安全保底对齐官方 1.22.78：制动帧优先队列（写在途时补发 order 3 并等写入完成再发 order 6/断开）、单次长按 5 秒 / 本次累计 15 秒 App 侧兜底上限、后台任务保底收尾、指针捕获 + 无条件紧急停止 + 退出二次确认 + 连接前五项确认与安全须知；入口在「车辆控制」浮层菜单与完整控制页的「蓝牙钥匙」与「一键备车」之间，演示模式移除近场占位** |


## 增补：官方 App 注入改造（LeapInject）—— 完全用官方 App 提供凭据（2026-12-31）

> 新增目录 `official-inject/`，详见 [`official-inject/README.md`](official-inject/README.md)。`official-inject/` 独立于 App 主工程与魔搭服务端，不随 App 版本号变化。

- 目标：不再使用零控 App；官方零跑 App（`com.leapmotor.developer` 1.22.78）同时作为魔搭云端采集的登录凭据来源和记录/统计入口。
- 方案：往官方 IPA 注入 `Frameworks/LeapInject.dylib`（主程序增加 `LC_LOAD_DYLIB @executable_path/Frameworks/LeapInject.dylib`，ad-hoc 重签后重打包）。
- 功能：
  - 可拖动「零控」悬浮球 → 全屏面板（原生栏「关闭 / 零控 · 记录与统计 / 同步凭据」+ 内嵌 `home.html`，空白区域点击穿透到官方 App）；
  - 面板内填魔搭服务地址、管理密码（`X-Tracker-Secret`）、可选手机号 / VIN、自动同步开关，存 `NSUserDefaults`；
  - 「同步凭据到魔搭」：runtime 读取 `LMLoginToolsManager` / `LMLoginDataServiceManager` 旧 token，`LMVLocalLoginManager → LMVLocalLoginInfoManager.localLocalInfo → LMVLocalLoginModel` 新网关 accessToken / refreshToken / signR2 / signR3 / HKDFDeriveKey，以及 `LPMDeviceIDManager getDeviceID`；按与魔搭 `derive_sign_key` 相同口径（JWT 第三段 XOR r2 XOR r3）派生 signKey（失败回退 HKDFDeriveKey），拼 `raw_auth`（顶层 + 内嵌 `newAuth`）POST `{魔搭地址}/api/session/import`（头 `X-Tracker-Secret`）；
  - 「打开魔搭工作台」：WKWebView 打开魔搭页面，并用 `WKUserScript` 预先写入 `localStorage/sessionStorage` 的 `leapauto_tracker_secret_v1`，魔搭页面自动解锁；
  - 前台启动 / 回到前台与每 5 分钟自动同步（20 秒节流）；
  - 面板「同步诊断」展示 `oldSource / oldTokenLen / oldRefreshLen / account / newTokenLen / newRefreshLen / signKeyLen / signKeySource / device / phone / diag` 与云端响应详情，便于官方 App 升级后核对字段是否变化。
- 两条交付路线：
  - **TrollFools 注入（iOS 17.0 + 巨魔，推荐）**：只需编译 `LeapInject.dylib`（`official-inject/build_dylib.sh`，CI 见 `.github/workflows/official-dylib.yml` 与 `codemagic.yaml` 的 `official-dylib`），在设备上用 TrollFools 对官方零跑 App 选择该 dylib 注入，免卸载、免自签、不过期。**注意：必须注入到用 TrollStore 安装的砸壳版官方 App，不能注入 App Store 直接安装的加密版（会点开闪退）**；
  - **注入版 IPA（自签）**：`build_injected_ipa.sh` 产出已注入并 ad-hoc 重签的 IPA，用爱思助手 / Sideloadly / AltStore 重签安装。
- 工具：
  - `official-inject/LeapInject.m`；`home.html` → `gen_home_html.py` → `home_html.h`（C 字符串内嵌）；
  - `official-inject/inject_macho.py`：不移动已有数据，直接在 Mach-O 头部 padding 写入 `LC_LOAD_DYLIB`（本机实测：cmds_end 0x3ce0 → 0x3d28，ncmds 148 → 149，`__text` 字节不变，重复执行幂等）；
  - `official-inject/build_injected_ipa.sh`（仅 macOS：生成头文件 → `xcrun --sdk iphoneos clang` 编译 arm64 / iOS 15+ dylib → 解包 IPA → 注入 → 沿用原 entitlements ad-hoc 重签 → 重打包）；
  - CI：`.github/workflows/official-inject.yml`（Actions 手动填 `ipa_url` 下载官方原始 IPA，产物为 artifact `leapmotorCarOwner-injected`）；`codemagic.yaml` 新增 `official-inject` workflow（需在 Codemagic 环境变量设置 `OFFICIAL_IPA_URL`）。
- 验证状态：`inject_macho.py` / `gen_home_html.py` 本地运行通过；`home.html` 内联 JS `node --check` 通过；`home_html.h` 解码回读与原 HTML 字节一致；bash / Python / YAML 语法检查通过。**`LeapInject.dylib` 需在 macOS Xcode 工具链上编译**（本地 Windows 无法编译），首次构建后按面板「同步诊断」确认官方登录管理器字段是否命中（`diag` 全 N = 类名不符；diag 有 Y 但 Token 长度为 0 = 属性名不符）。
- 安装：TrollFools 路线在 iOS 17.0 + TrollStore 设备上把 `LeapInject.dylib` 直接注入已安装的官方 App（官方升级后需重新注入，关掉 App Store 自动更新）；自签 IPA 路线产物为 ad-hoc 重签，需用爱思助手 / Sideloadly / AltStore 等以个人证书重签后安装，与官方 App 同 bundle id 需先卸载官方 App。两条路线装好后都需重新登录一次官方账号。
- **2026-12-31 晚补充：TrollStore 安装 dump IPA 报「错误 180」**。180 在 TrollStore 源码里就是「主二进制仍带 `LC_ENCRYPTION_INFO(_64)` 且 `cryptid != 0`」。实测用户那份 dump 包（1.22.78，主程序 207,100,048 字节）：`cryptoff=0xbe1000 / cryptsize=4096 / cryptid=1`，该 4KB 页熵 7.96（仍为密文）且页内有 3 个函数入口（`0x100be15bc`、`0x100be19b4`、`0x100be1fb4`）并有一个函数从 `0x100be0fcc` 跨入 → 属**没砸完整的残次包**：清零标记能装上，但执行到那页仍会闪退，需重新砸壳（TrollDecrypt / TrollDecryptor 导出后验包）。新增 `official-inject/ipa_encryption.py`（`check` / `fix`，支持 IPA 与 .app，fat 与嵌套二进制，熵 ≥ 7.5 报残页警告）；`build_injected_ipa.sh` 注入后自动 `fix` 清零，注入版 IPA 不再 180。详见 `official-inject/README.md`「安装报错 180」。另新增 `official-inject/pack_injected_ipa.py`（纯 Python，Windows 可用）：给定官方 IPA + `LeapInject.dylib` 自动注入（LC_LOAD_DYLIB）、放 `Frameworks/`、清零 cryptid、删 `_CodeSignature`、重打包，供 TrollStore 直接安装（合成包实测通过）；输入仍须是无残页的完整包。
- **2026-12-31 23:39 补充：注入后启动跑到 UI 初始化就「voluntary exit(1)」的真正原因**。`exit hook` 已能改到全部 3 个 exit 槽（`patchedExit=2 patchedUnder=1 fail=0`）却没有任何 intercepted 日志，仍是 `wait4 status=256`：静态分析 `JGBSDK.framework` 发现它不调用 libc `exit/_exit`，而是 70 处内联 `mov x0,#1; mov w16,#1; svc #0x80`（arm64 Darwin x16=1=SYS_exit）直接进内核退出，绕过所有 GOT/interpose 改写；svc 后是编译器 noreturn 占位块 `mov x1,#0; mov sp,x1; mov x29,x1; mov x30,x1; ret`。`LPLoad` 新增 `LPInstallSvcExitPatch()`：扫包内各镜像 `__TEXT,__text`，按上下文把 svc 改成 `b <b.cond/前导 b 的目标>`（走正常路径）或 `ret`（独立 exit thunk / epilogue 尾调用），用 `vm_protect(VM_PROT_COPY)`+`sys_icache_invalidate` 写代码页。离线模拟 JGBSDK：`branch=31 ret=39 unresolved=0`；预期日志 `[LeapInject] svc-exit hook: hits=70 patched=70 (branch=31 ret=39) unresolved=0 writeFail=0 in 15 app images`。详见 `official-inject/README.md`。
- **2026-12-31 23:52 补充：运行时改代码页会 SIGBUS，svc-exit 补丁改离线**。05a2b64 版 dylib 注入后 exit hook 正常（patchedExit=2 patchedUnder=1），但 `LPInstallSvcExitPatch` 一写代码页就 `termination reported by launchd (2, 10, 10)`（SIGBUS，生成 `leapmotorCarOwner-2026-12-31-235207.ips`），App Store 签名 App 的 `__TEXT` 页运行时不可写。修复：`LPLoad` 不再调用 `LPInstallSvcExitPatch()`；改为 `pack_injected_ipa.py` 步骤 4/7 离线修补 `.app` 内 arm64 Mach-O（完整扫描 __TEXT,__text 到 __stubs 前），实测 `JGBSDK: hits=89 patched=89 (branch=37 ret=52) unresolved=0`、无残留。整包请用 **TrollStore 安装** 注入版 IPA（不能再靠 TrollFools 运行时打补丁），并移除桌面/锁屏零跑小组件。详见 `official-inject/README.md`。
- **2027-01-01 00:13 补充：悬浮球出现后官方页面无法触摸**。离线补丁注入版 IPA 已能启动进界面（悬浮球可见），但全屏 `UIWindow`（Alert+100）吞掉所有触摸：`UIView.hitTest` 未命中子视图时返回 window 自身。修复：`LPOverlayWindow : UIWindow` 覆写 `hitTest`，命中自身返回 nil 使空白区域穿透；面板打开时命中 panel/webView 正常交互。需重编译 dylib 并重打注入版 IPA。
- **2027-01-01 08:58 补充：注入版面板改为零控 App 口径的「记录 + 统计」页面（读魔搭真实数据）**。`official-inject/home.html` 重做为深色全屏单文件页面：底部仅「记录」（行程/充电/驻车/电池温度）与「统计」（本月每日里程、本周汇总与官方排名、近 6 周趋势、上周/上月周柱、累计、能耗构成环图）两页，移除车辆/我的页面与记录页右上角设置齿轮（连接配置/同步改由原生顶栏「同步凭据」打开页面内同步面板）；记录页右上角只留刷新与时间范围。数据全部来自魔搭 `/api/status|trips|tracks|charge-ledger|parked-drains|parked-drains/live|health-snapshots|official-stats`，由 `LeapInject.m` 新增的 `api` 消息用 `NSURLSession` 代理并带 `X-Tracker-Secret`（WKWebView 直连会被 CORS 拦截）；导出（行程轨迹 CSV、充电曲线/明细 CSV、记录 CSV、750×1840 行程长图与 750×1470 充电长图）新增 `saveFile` 消息：写 `tmp/leapmore-export/` 后弹系统分享面板，页面拿到 `{ok}/{cancelled}` 提示结果。原生顶栏与 WebView 背景改深色（`#13191f`、标题 `#edf3f8`、按钮 `#60a5fa`、底部分隔线）。`home_html.h` 已重新生成（269,590 字节 HTML / 177 段）；headless Chrome + mock 桥接跑通 72 项交互断言（含无 JS 错误、无 `#btnSettings`、无横向溢出）。`LeapInject.m` 需在 macOS / Codemagic 重新编译 dylib 并重打注入版 IPA。详见 `official-inject/README.md`「面板页面与桥接协议」。
- **2027-01-01 09:20 补充：魔搭 6.0.58 修正充电平均功率/最高功率口径 + 官方充电记录「待官方归档」**。12-31 夜充（22:00→01-01 04:34，43.78 kWh）平均功率 6.7 高于最高 6.2 的原因是 `avg_power_kw` 用「充入电量 ÷ 时长」而最高/最低取 5 分钟切片：`db.py` 改为有切片时按切片电量合计 ÷ 切片覆盖时长（本次 6.0 kW，与 5.8~6.2 自洽），无切片旧记录仍回退。官方统计缺这次充电经核实为零跑官方充电接口按日归档（当前近 90 天只返 9 条、最新 12-26 05:48 结束），今日 04:34 才结束的尚未入库，立即补采只重放官方 9 条；`service.py` `/api/official-charges` 新增 `pending/pending_count` 列出本地账本未匹配官方的充电，`web_ui.py` 官方充电记录页新增「待官方归档（本地账本）」明细与状态栏提示，官方归档后自动并入对账。已打包 `lp-tracker-ms-6.0.58(.zip)` 并同步 `modelscope/`，**现已上传魔搭创空间并生效**（线上 `/api/status` 为 `server_version=6.0.58`、`server_version_code=6000058`）；App 无改动。
- **2027-01-01 10:10 补充：注入版面板行程详情地图改为高德真实底图 + 车速五档着色 + 拖拽/缩放/点选轨迹；统计页改为截图 7 项并支持卡片配置；同步诊断长 JSON 换行防横向滚动**。`official-inject/home.html` 行程地图接入高德矢量瓦片（`webrd0{s}.is.autonavi.com`，GCJ02 Web Mercator，支持卫星/清浅切换），按零控 `speedScale.ts` 五档速度着色（0~15 红、15~30 琥珀、30~55 浅绿、55~95 绿、>95 深绿，图例 0 ~ 95+ km/h，白底线 + 缺口虚线），支持单指拖拽、双指捏合缩放、图层缩放、回到路线、点选轨迹显示时间/车速并驱动回放；长图导出轨迹同步改车速着色（底图仍示意以免跨域污染 canvas）。统计页默认显示 6 张小卡（今日里程、上次充电后里程、累计天数、累计里程、下次保养还剩 km/天）+「里程与能耗」柱状/折线卡（本周/上周/上月 × 里程/耗电/百公里能耗），右上角「编辑」支持长按排序、删除与卡片库添加（含原有 6 张统计卡），配置本地持久化；用线上真实数据核对与零控 App 截图一致（0.0 / 0.0 / 84 / 1,994 / 1,006 / 6 / 162.0 km、周二 45.0 km）。同步诊断 `#syncDiag code` 改为任意位置换行、容器禁止横向溢出。`home_html.h` 重生成（200 段，306,955 字节）；headless Chrome 75+7 项断言全部通过。
- **2027-01-01 10:45 补充（`971df5d`）：注入版行程导出长图改为零控 App 同版式**。对照 `app/src/features/records/trackPoster.ts` 重写 `05-export.js buildTripPoster`（async）：1080 宽动态高度，渐变背景 + 大号里程/耗时 + 高德真实矢量底图卡片（白底线 + 车速五档轨迹、起/终圆标、比例尺、指北针、速度色带）+ 起终点卡片 + 「行程数据」6 格主指标与 2 列明细 + 「轨迹曲线」速度/功率/电量/电池温四条独立泳道（面积渐变、Y 轴刻度、时间刻度）。高德瓦片返回 `Access-Control-Allow-Origin: *`，页面用 `fetch → blob → URL.createObjectURL → Image → drawImage` 绘制，canvas 不污染可直接 `toDataURL`，无需改动 `LeapInject.m` 或重编译原生层；瓦片失败降级渐变网格底图。实测 12-24 24.0 km 行程 9 块瓦片全成功，输出 1080×4428 PNG、0 JS 错误，75 项主回归 + 7 项地图交互 + 诊断换行全通过。`home_html.h` 重生成（209 段，322,778 字节 HTML）。桌面新编译的 `LeapInject.dylib`（476,160 字节，sha256 `ff4ed037…`）已重打注入版 IPA（189,467,751 字节，dylib 与桌面逐字节一致，内嵌 HTML 与 `home.html` 逐字节一致）。Codemagic 此后固定选 **`main`** 分支（远端 `main` 与 `master` 已同步至同一提交，避免版本不一致）。
- **2027-01-01 11:45 补充（`ae8e17d` / `29b8d6a`）：魔搭 6.0.59 新增「车型管理」并修正版本号**。此前零控 App 的「车辆管理 → 电池与充电」设置只存 App 本地，换到注入插件后无入口，线上 `/api/vehicle-profile` 为 `profile:null`，只能按车系粗估容量（A10 一律 53 kWh，不区分 403/505 续航版本），且魔搭电费按电池侧电量直接乘单价未折算充电损耗。因线上已是 6.0.58，本次升为 **6.0.59（6000059）**：`web_ui.py` 顶栏新增「车型管理」按钮与弹窗，移植零控 App `batteryPacks.ts` 全表（13 车系、纯电/增程、续航版本、标称/可用容量标签），支持版本点选或手动填写 10–200 kWh、交流/直流充电效率（默认 90%/92%，50–100%）、实时影响预览与可选「同时重算历史估算值」；`db.py` 扩展 `ac_charge_efficiency_pct` / `dc_charge_efficiency_pct`，新增 `get_charge_efficiency()` 与 `recalc_estimated_history()`，电费与行程预估费用统一改为 `电池侧电量 ÷ 效率 × 单价` 并输出 `grid_energy_kwh`，充电明细新增「电网取电量」；`app.py` / `service.py` 新增 `POST /api/vehicle-profile/recalc`；`README.md` 与 `tracker-version.json`、`CHANGELOG.md` 同步升版。后端 17/17、浏览器 15/15 断言通过。部署包 `lp-tracker-ms-6.0.59.zip`（216,502 字节，12 文件平铺），待上传魔搭创空间根目录并重启；纯服务端改动，无需重编译 dylib 或重打 IPA。App 版本仍为 **v0.1.85 / build 108**，无改动。

- **2027-01-01 13:10 补充：注入版面板新增 15 分钟持久化缓存与 WebView 复用**。`01-base.js` 将 `/api/status`、6 个列表接口与最多 14 条行程轨迹点按 `{baseUrl, secret, vin}` 分键存入 `localStorage`（`lp_dash_cache_v1:` 前缀，保存原始响应、读回时按当前映射函数重建），TTL 15 分钟内重复打开零请求秒显缓存；过期先显缓存再后台静默刷新；手动刷新 / 凭据同步成功 / 配置变更强制穿透；弱网或离线降级显示缓存并标注「缓存」，主动刷新失败仍显示错误与重试。`LeapInject.m` 的 `loadHome` baseURL 从 `about:blank` 改为固定同源 `https://leapmore.local/` 以持久化 `localStorage`，`openPanel` 增加 `homeLoaded` 判定复用已加载 WKWebView，不再每次开关重建 JS 上下文；仅从魔搭工作台返回后重新 `loadHome`。`home_html.h` 重生成（213 段，328,300 字节，逐字节一致）。`_work/check_cache.mjs` 16/16 + 主回归 75/75 + 地图 7/7 + 诊断换行 + 行程导出长图全通过，0 JS 错误。需 Codemagic 基于 `main` 重编 dylib 并重打注入 IPA。

- **2027-01-01 17:10～17:38 补充（`663bf88` / `b924756` / `7eb9594` / `f8443f5`）：自动签到与连续 7 日抽奖资格弹窗合入主插件，并连续修复编译、状态刷新与 token 来源三处问题**。按用户方案 B 取消独立 `LeapAutoCheckIn.dylib`（`daily-draw/` 与 `codemagic.yaml` 对应 workflow 已移除），能力统一合入 `LeapInject.m`（`LPCheckIn*` 前缀）：官方 App 启动 / 回前台 / 跨零点（UTC+8 00:00:05）/ 同步凭据成功后自动触发（延迟 3s、20s 节流、防重入，仅前台），`GET h5-info` 查 `signInState`，未签则用隐藏 WKWebView 打开官方签到页、注入 `LMGetID1` 身份桥点击「签到」，遇极验验证码转人工；签到后 `POST sign-homepage-info` + `check-lottery`，`code==200 && data===true` 时按北京日期每天最多弹一次官方抽奖页（全屏 WKWebView，`sr=app` + 身份桥 + 一次自动点击，展示时临时隐藏「零控」悬浮窗，关闭后恢复）。面板「同步凭据」新增「每日签到与抽奖」设置区（`fCheckIn` / `fDraw` 开关、最近状态、「立即检查」按钮），新增桥接 `checkInConfig` / `checkInNow`，`__lpInjectStatus.checkIn` 回传状态与网关详情，配置存官方 App `NSUserDefaults` 的 `lp_inject_checkin_*` 键，默认开启，无需手动点插件即自动执行。
  - `b924756`（编译修复）：`LPCheckInRun` 局部变量 `BOOL signed` 撞 C 类型关键字，改名 `didSign`（6 处）；同时核实 Codemagic 日志 `home_html.h` 210 段 / 325,972B 与本地 216 段 / 331,330B 的差异仅因为 `core.autocrlf=true`（本地 CRLF 多 5358 字节），用仓库 LF 版 `home.html` 现场重生成与日志逐项一致，解码回读功能等价，非旧代码。
  - `7eb9594`（状态刷新修复）：`LPCheckInRun` 在后台队列直接调用 `sendStatus`（WKWebView `evaluateJavaScript` 必须主线程）且 `kLPCheckInDay` 仅在签到成功时写，导致检查中/异常状态全被吞成「今日尚未检查」；手动点击延迟 3s 且 `LPCheckInInFlight` 时直接被丢弃。新增 `LPCheckInSetStatus` / `LPCheckInFlushStatus`（主线程强制刷新）/ `LPCheckInFinish`（手动排队重跑），每次检查写当天日期与状态、点击即时「正在检查签到」、手动延迟缩至 0.3s，`h5-info` 记录 HTTP/code/signInState 并经 `__lpInjectStatus.checkIn.detail` 显示在「同步诊断」。
  - `f8443f5`（误报「请在官方 App 重新登录」修复）：`LPExtractCredentials()` 返回 `{summary, rawAuth, phone}`，token / accountId 在 `rawAuth` JSON 内、无顶层 `token` 键，签到代码读 `cred[@"token"]` 恒空导致从未请求官方网关。新增 `LPCheckInCredAuth()` 解析 `rawAuth`（token 回退 `newAuth.accessToken`），`LPCheckInIdentity()` 对齐零控 `LeapCheckInPlugin.swift`（`LMAccID=accountId`、`APPToken=token`、`APPPlatform=ios`），`h5-info` GET 去掉多余 `Content-Type`，`LPCheckInSigned` 同时识别 HTTP 401 与 JSON `code=401`。
  - 验证与产物：`home_html.h` 216 段，解码回读与 `home.html`（331,901 字节）逐字节一致；75/75 主回归、7/7 地图交互、16/16 缓存、诊断换行、行程导出长图及签到菜单 4 项检查全通过，0 JS 错误。桌面 Codemagic 基于 `f8443f5` 编译的 `LeapInject.dylib`（519,248 字节，sha256 `65fdaaa6…`）已重打注入版 IPA（189,487,530 字节，4960 文件，`LC_LOAD_DYLIB` 已注入、JGBSDK 89 处 svc-exit 全修补 unresolved=0、cryptid 清零 1 处、主 App `_CodeSignature` 已删除、zip 校验通过；仅 Widget 扩展 `0x6d9000` 4096B 残页不影响主 App/插件）。变更明细见 `official-inject/README.md` 文末三节。

- **2027-01-01 23:45 魔搭 6.0.60（纯服务端）**：修复「刚点同步、几分钟后又提示需同步」与「车辆路由响应缺少 appRegion」，实现云端自动续签、手机无需重复点同步。`import_raw_auth` 不再清空云端仍有效的 `new_auth`，导入时保存内嵌 `newAuth` 为备用凭据，且路由验证失败不再让导入返回 400；`refresh_access_token_with_fallback` 扩展为四级回退（主 newAuth → 备用 newAuth → 旧 refreshToken + 手机号 → 旧 token 换票）；accessToken 到期前 10 分钟主动续签（无过期时间按 45 分钟保守周期），轮询等待截断到续签窗口，`getCarRoute` 缺 appRegion 时强制续签重试；`/api/status` 新增脱敏 `session.auto_renew`。`_work/check_auto_renew.py` 19 项与车型管理 17 项回归全通过。

- **2027-01-02 11:15 补充：插件行程刚结束时地图轨迹与曲线只显示起点一小段**。早晨 09:30–09:55 的 11.0 km 行程，插件详情汇总正确但地图/曲线挤在 09:30，而魔搭 `/api/tracks?trip_id=18` 实有 84 个完整点（09:30:36–09:55:57，99%→95.8%）。根因是 15 分钟持久化缓存把行程进行中/未定稿的部分轨迹按 `trip_id` 写入 `cache.tracks` 与内存 `TRACK_CACHE`，行程定稿后 `/api/trips` 汇总刷新但轨迹缓存无版本校验、`loadAll` 刷新时又无条件把旧 `cache.tracks` 带进新 payload。修复（`_work/h5/01-base.js`，纯 H5）：新增 `trackSigs`（`status|updated_at_ms|point_count|end_soc` 签名）校验、进行中/结束不足 30 分钟的轨迹不写持久化缓存、刷新时按最新 `trips` 清除签名不匹配或处于定稿窗口的旧轨迹、有活跃行程时 TTL 从 15 分钟缩到 1 分钟。`_work/check_cache.mjs` 新增 2 项回归共 18/18 通过，75/75 主回归与 7/7 地图全通过，`home_html.h` 218 段解码回读与 `home.html`（334,651 字节）逐字节一致。需 Codemagic 基于 `main` 重编 dylib 并重打注入版 IPA；零控 App 与魔搭服务端无需改动。

- **2027-01-02 11:20 补充：插件版补齐「手动结束当前行程」**。此前插件只有只读的行程列表/详情，没有零控 App 与魔搭工作台都有的结束行程入口；车进地库无信号导致车机状态冻结时只能在魔搭网页手动收尾。现 pure H5 补齐：有 `status === 'active'` 行程时，行程页来源条右侧与行程详情页顶部显示「结束行程」按钮，点击弹出确认 Sheet（地库冻结保护说明），确认后 `POST /api/trips/stop`（复用 `LeapInject.m` 现有 `handleApi` POST 能力，无需改原生层），成功即清 `lp_dash_cache_v1:` 缓存并强制穿透刷新，失败提示错误并恢复按钮。新增 `_work/check_stop_trip.mjs` 13/13 通过，主回归 75/75、缓存 18/18、地图 7/7、诊断与导出长图全通过，0 JS 错误；`home_html.h` 222 段解码回读与 `home.html`（339,443 字节）逐字节一致。需 Codemagic 基于 `main` 重编 dylib 并重打注入版 IPA；零控 App 与魔搭服务端无需改动。

## 当前三方同步状态（2027-01-02 12:50）

| 模块 | 最新版本 | 代码位置 | 当前状态 |
| --- | --- | --- | --- |
| 魔搭服务端 | **6.0.60**（6000060，已上线） | `modelscope/lp-tracker-ms-6.0.60/`（12 文件平铺）+ `modelscope/CHANGELOG.md` + `modelscope/魔搭云端采集部署步骤.md` | 线上 `/api/status` 已确认为 6.0.60，含 6.0.59「车型管理」与「云端会话多级自动续签」（备用 newAuth、重复同步不清空云端有效会话、提前 10 分钟主动续签、隐性鉴权自愈）；纯服务端改动，无需重编 dylib |
| 零控 App | **v0.1.90 / build 113** | `app/`（`app/package.json`） | 新增 iOS 真机「直进直出」及对齐官方 1.22.78 的安全保底；已修复 Codemagic/Xcode 编译报错、`/control/straight` 路由重定向、退出返回来源页、座舱认证诊断 trace、`AA AC` 回包 `type=0` 误判，以及座舱认证证书错误（改用官方 `mobileControl` 国密 SM 证书，云端解析/原生独立持久化/进入前自动刷新，旧记录回退 `bluetoothKey`）；真车联调仍待验证 `AA AC` 回包内容与协议 1.3/1.5、CCC/UWB 路由兼容性 |
| 官方 App 注入插件 | **`89eacdf`**（含 15 分钟持久化缓存 + 自动签到/抽奖资格弹窗 + 行程定稿轨迹缓存失效修复 + 手动结束当前行程） | `official-inject/`（`LeapInject.m`、`home.html`、`home_html.h`、`README.md`、编译/打包/注入脚本） | 已推送 `main`/`master`；需 Codemagic 基于 `main` 重编 dylib 并重打注入版 IPA |
| 变更记录 | — | 根 `README.md` 文末、`modelscope/CHANGELOG.md`、`official-inject/README.md` | 均已更新至最新 |

GitHub 远端 `https://github.com/paulzhaojoy/leapcontrol-ios-app.git` 的 `main` 与 `master` 已同步至包含本次修复的最新提交（含 App v0.1.90 座舱 `mobileControl` 证书修复与编译修复，插件 `89eacdf`，魔搭 6.0.60）；Codemagic 固定选 `main` 编译 `official-dylib`。
