# 零控改造说明

本目录基于 [LeapMore v0.1.13](https://github.com/MiRaToo/LeapMore)（GPL-3.0）改造，把**行程记录、充电记录**改为双向同步到自建的腾讯云 CloudBase，并重新打包为 iOS ipa。上游原版说明见 [README.md](README.md)。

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
