# 官方零跑 App 注入改造（LeapInject）

在官方零跑 App（`com.leapmotor.developer`，1.22.78）上注入一个轻量 dylib，让官方 App 同时充当
「魔搭云端采集的凭据来源」与「零控记录 / 统计页面入口」——**不再需要安装零控 App**。

> 仅个人设备自用，请勿分发。官方 App 为闭源商用软件，改造仅用于在本人设备上读取自己的登录态并展示自己的数据。

## 它做了什么

1. **悬浮球「零控」**：注入版官方 App 启动约 1.5 秒后，在右下角出现可拖动的绿色圆形悬浮球。
2. **面板（本地 H5，深色全屏）**：点悬浮球打开全屏面板（顶部原生栏：关闭 / 零控 · 记录与统计 / 同步凭据），
   页面为内嵌的 `home.html`。底部只有「记录」「统计」两个 tab：
   - **记录**：行程 / 充电 / 驻车 / 电池温度 四个子页，右上角只有「刷新」与「时间范围（最近一次 / 本周 / 本月 / 全部）」；
     行程详情（全屏固定地图 + 回放 + 四轨曲线 + 数据卡）、充电详情（三轨曲线或空态提示 + 明细）、
     驻车实时观察与归档、电池温度日表；
   - **统计**：默认展示与零控 App 一致的 7 项卡片（今日里程、上次充电后里程、累计天数、累计里程、下次保养还剩 km / 天、
     「里程与能耗」柱状/折线图：本周/上周/上月 × 里程/耗电/百公里能耗）；右上角「编辑」可长按拖动排序、删除卡片、
     从卡片库添加（含原有的月日柱、本周汇总、近 6 周趋势、周柱、累计、能耗构成环图），配置本地持久化。
   - **行程详情地图**：高德公开矢量瓦片（GCJ02 Web Mercator，`webrd0{s}.is.autonavi.com`，支持切换卫星图与清浅配色），
     支持单指拖拽、双指捏合缩放、图层面板缩放、回到路线、点按/拖动轨迹选点驱动回放与读数；轨迹按车速 5 档着色
     （红慢绿快：0~15 / 15~30 / 30~55 / 55~95 / >95 km/h，图例 0 ~ 95+ km/h，白色底线 + 缺口虚线），
     与零控 `speedScale.ts`、魔搭 `speedColor()` 一致；行程导出长图与零控 App `trackPoster.ts` 同版式，
     含高德真实底图、车速五档轨迹、起终点卡片、行程数据卡与四轨独立曲线。
   - **同步凭据面板**：点顶栏「同步凭据」打开，展示同步状态、账号/登录态/车辆/魔搭服务/版本、连接配置表单
     （魔搭服务地址、管理密码 `X-Tracker-Secret`、可选手机号 / VIN、自动同步开关）与同步诊断。
   - 页面里的所有数据都来自魔搭 `/api/*`（`status / trips / tracks / charge-ledger / parked-drains / parked-drains/live /
     health-snapshots / official-stats`），由原生 `NSURLSession` 代理请求（WKWebView 直接 fetch 会被 CORS 预检拦截），
     未配置或接口失败时页面显示空态 / 错误横幅与重试，不会阻塞其它接口。
   - 导出（行程详情右上角 / 充电详情右上角 / 同步面板外的记录导出）：行程轨迹 CSV、充电逐点曲线 CSV（无曲线时为
     明细 CSV）、记录汇总 CSV、轨迹/充电长图 PNG；统一走原生 `saveFile` → 写入临时目录 → `UIActivityViewController`
     系统分享面板（可「存储到文件」、隔空投送等）。
3. **同步凭据到魔搭**：点击后用 Objective-C runtime 读取本机官方 App 的登录态：
   - 旧账号凭据：`LMLoginToolsManager` / `LMLoginDataServiceManager`（`token`、`refreshtoken`、`accountID`、手机号）
   - 新网关凭据：`LMVLocalLoginManager` → `LMVLocalLoginInfoManager.localLocalInfo` → `LMVLocalLoginModel`
     （`accessToken`、`refreshToken`、`signR2`、`signR3`、`HKDFDeriveKey`）；按魔搭 `derive_sign_key` 同口径
     `signKey = base64(jwtSignature ^ r2 ^ r3)` 派生（失败时回退 `HKDFDeriveKey`）
   - 设备 ID：`LPMDeviceIDManager getDeviceID`
   
   拼成魔搭 `/api/session/import` 的 `raw_auth`（顶层 `accountId/token/refreshToken/deviceID/phone` +
   内嵌 `newAuth{accountId, accessToken, refreshToken, signKeyBase64, accessTokenExpiresAt}`），POST 到
   `{魔搭地址}/api/session/import`，请求头 `X-Tracker-Secret`。成功后魔搭云端自动开始 24 小时采集。
4. **不再内嵌魔搭工作台 + 15 分钟持久化缓存**：面板不再用 WKWebView 打开魔搭页面，也不再往 `localStorage`
   预写管理密码（原生 `openTracker` 分支保留但页面不再调用）；数据读取改由 `/api/*` 代理直连。
   页面把 `/api/status`、6 个列表接口及已加载轨迹点按 `{baseUrl, secret, vin}` 分键存入 `localStorage`
   （TTL 15 分钟）：TTL 内重复打开零网络请求、秒显缓存；过期先显缓存再后台静默刷新；手动刷新与凭据同步成功强制穿透；
   弱网/离线时降级显示缓存数据。原生 `openPanel` 复用已加载的 WKWebView，不再每次开关都重建 JS 上下文。
5. **自动同步**：前台启动 / 回到前台（延迟 2 秒）以及每 5 分钟，若已配置且开启自动同步，则自动再推一次凭据
   （内部 20 秒节流）；App 升级/重新登录后无需手动点同步。

## 目录

| 文件 | 说明 |
| --- | --- |
| `LeapInject.m` | dylib 全部逻辑：悬浮球 + 面板 + WKWebView + 凭据提取 + 同步 |
| `home.html` | 面板 H5 源文件（单文件自包含：内联 CSS/JS/SVG，记录 + 统计 + 同步凭据 + 导出/长图） |
| `home_html.h` | 由 `gen_home_html.py` 从 `home.html` 生成的 C 字符串头（供 `LeapInject.m` 内嵌） |
| `gen_home_html.py` | `home.html` → `home_html.h`（改动 `home.html` 后必须重新生成） |
| `inject_macho.py` | 向 64 位 Mach-O 注入 `LC_LOAD_DYLIB`（利用 header 与首个 section 之间约 14KB 的零填充，不移动已有数据） |
| `ipa_encryption.py` | 检查 / 清零 IPA、`.app` 目录或单个 Mach-O 文件的 `LC_ENCRYPTION_INFO(_64)` 加密标记；报错 180 与残页诊断（见「安装报错 180」） |
| `pack_injected_ipa.py` | **不依赖 macOS**：给定官方 IPA + `LeapInject.dylib`，自动注入 + 放 Frameworks + 清零加密标记 + 删旧签名 + 重打包（TrollStore 直接装） |
| `build_injected_ipa.sh` | macOS 一键脚本：生成头文件 → 编译 dylib → 解包 IPA → 注入 → 清零加密标记 → ad-hoc 重签 → 重打包 |
| `build_dylib.sh` | macOS 脚本：只生成头文件并编译 `LeapInject.dylib`（arm64 / iOS 15+），供 TrollFools 注入 |
| `build/` | 构建中间目录与产物（已 gitignore） |

## 安装报错 180：dump 的 IPA 装不上（TrollStore 拒绝加密二进制）

TrollStore 安装时提示「错误 180 / Error 180」不是签名或证书问题，源码 `TSApplicationsManager.m` 对它写得
很明确：**待安装 App 的主二进制仍带 `LC_ENCRYPTION_INFO(_64)` 且 `cryptid != 0`**，TrollStore 2.0.9+ 会直接
拒绝（「The app you tried to install has an encrypted main binary...」）。用 `ipa_encryption.py` 可以自己验：

```bash
python3 official-inject/ipa_encryption.py check /path/to/dump.ipa
# 或对解包后的目录：
python3 official-inject/ipa_encryption.py check /path/to/Payload/leapmotorCarOwner.app
```

输出会列出每个 Mach-O 的 `cryptoff / cryptsize / cryptid`，并计算加密区间的信息熵：

- `cryptid=1` → TrollStore 必报 180；
- `熵 >= 7.5` → 该区间仍是密文（**残次砸壳包**）。即使把 `cryptid` 清零装上，程序执行到那一页也会闪退。

对 2026-12-31 拿到的 dump 包实测（`com.leapmotor.developer` 1.22.78，主程序 207,100,048 字节）：

```
LC_ENCRYPTION_INFO_64 @0x15e8: cryptoff=0xbe1000 cryptsize=4096 cryptid=1  <- cryptid!=0; 熵 7.96，仍为密文残页
页内函数入口：0x100be15bc / 0x100be19b4 / 0x100be1fb4，另有一个函数从 0x100be0fcc 跨入该页
```

即这个包是**没砸完整的残次包**：只有 1 页（4KB）没解开，但这一页里正好有 3 个函数入口 —— 清零标记能让
TrollStore 装上，但启动/使用过程中执行到这 3 个函数就会闪退。**根治办法是重新砸壳**：

1. 在已装 TrollStore 的 iOS 17.0 设备上装 **TrollDecrypt**（pixelomer/TrollDecrypt 的 `.tipa`；同类还有
   wh1te4ever/TrollDecryptor、mljxxx/TrollDecrypt2）；
2. 先打开一次官方零跑 App 并登录（让系统把加密页载入内存）；
3. 在砸壳工具里选中 `com.leapmotor.developer` 导出 IPA；
4. 把导出的 IPA 放进工作区（或本机）跑 `ipa_encryption.py check`，**exit 0（无 `cryptid!=0`、无残页）** 才算干净包；
5. 干净包才能走「方式一 TrollFools 注入」或「方式二 注入版 IPA」。

**临时应急（不推荐，只用于验证/救急）**：

```bash
python3 official-inject/ipa_encryption.py fix /path/to/dump.ipa /path/to/dump-fixed.ipa
```

把 `cryptid` 全部清零后重打包（不改任何密文数据）。`fix` 也接受 `.app` 目录（原地修改）和单个 Mach-O 文件。TrollStore 装 `dump-fixed.ipa` 不会再报 180；但若 check
结果为「残页 > 0」，运行到残页仍会闪退（脚本会再次打印警告）。**注意**：`fix` 不会把密文变明文，只是让
TrollStore 的安装检查放行，不能修复残次包。

`build_injected_ipa.sh`（方式二）已在注入后自动调用 `ipa_encryption.py fix <App.app>`，所以构建出的注入版
IPA 不会再触发 180；但如果输入本身是残次包，安装后仍会在运行到残页时闪退 —— 请先用 check 验输入包。

## 方式一：TrollFools 注入（推荐，iOS 17.0 + 巨魔 TrollStore）

TrollFools 直接在设备上把 dylib 注入到已安装的官方 App（`insert_dylib` + ChOma 重签），不需要改官方 IPA、也不需要电脑重签。

**前提**：设备已安装 TrollStore（支持 iOS 14.0 – 16.6.1、17.0；17.0.1 及以上不支持）并有 TrollFools。

> ⚠️ **重要：注入对象必须是「已砸壳的官方 App」，不能是 App Store 直接安装的那份**
> App Store 安装的官方 App 主程序是 FairPlay 加密的，TrollFools 改写主程序并重签后，启动时加密页无法解密 → **点开就闪退**，且往往来不及生成崩溃日志。TrollFools 官方也只支持「已解密的 App Store 应用（TrollStore 应用）」或「自带未加密动态库的加密应用」。
> 正确做法：先用 TrollStore 安装**已完整砸壳的官方 IPA**，确认能正常打开并登录，再用 TrollFools 对**这个 TrollStore 里装的零跑** 注入。装完砸壳版后 TrollFools 列表里可能同时存在两个零跑，选 TrollStore 安装的那个（或先卸载 App Store 版）。
> ⚠️ 2026-12-31 实测那份 `com.leapmotor.developer_零跑_duplicated(1).ipa` 是**没砸完整的残次包**（主程序 `cryptid=1` + 4KB 密文残页），TrollStore 会报「错误 180」、装不上；请先用 `ipa_encryption.py check` 验包，详见下面「安装报错 180」一节。

1. 构建 `LeapInject.dylib`（三选一）：
   - **GitHub Actions**：仓库 **Actions → Official App Inject Dylib (TrollFools) → Run workflow**，完成后下载 Artifact `LeapInject-dylib`（即 `LeapInject.dylib`）；
   - **Codemagic**：`official-dylib` workflow（见 `codemagic.yaml`），产物在 `official-inject/build/LeapInject.dylib`；
   - **本机 Mac**：`bash official-inject/build_dylib.sh` → `official-inject/build/LeapInject.dylib`。
2. 把 `LeapInject.dylib` 传到 iPhone（隔空投送 / 文件 App / iCloud 均可，存到「文件」任意目录）。
3. 若设备上还没有砸壳版官方 App：把砸壳 IPA（如 `com.leapmotor.developer_零跑_duplicated(1).ipa`）隔空投送 / 存到「文件」→ 分享给 **TrollStore** → Install；如提示与 App Store 版冲突则先卸载 App Store 版。打开一次确认能进入并登录官方账号。
4. 打开 TrollFools → 在应用列表里找到并选择 **零跑**（`com.leapmotor.developer`，TrollStore 安装的那个）→ 导入 / 注入 → 选择 `LeapInject.dylib` → 确认注入。
5. 从桌面重新打开官方零跑 App：约 1.5 秒后右下角出现绿色「零控」悬浮球；后续按「使用步骤」配置魔搭地址与管理密码并同步。
6. 关闭该 App 的 App Store 自动更新；官方 App 升级后需要重新用 TrollFools 注入一次（类名变化时同步诊断会体现）。

> 说明：注入后官方 App 被 TrollFools 以 TrollStore 平台签名重签，文档与设置一般保留，但登录态可能因签名身份变化需要重新登录一次官方账号（以实测为准）；若砸壳版本身带完整性自检导致启动闪退，请改用方式二（注入版 IPA，用 TrollStore 或自签工具安装）。

## 方式二：构建注入版 IPA（自签路线）

产物 = 官方原始 IPA + `Frameworks/LeapInject.dylib` + 主程序新增一条
`LC_LOAD_DYLIB @executable_path/Frameworks/LeapInject.dylib`，并做 ad-hoc 重签。需要一份官方原始 IPA
（`com.leapmotor.developer`，1.22.78；其他版本未验证，构建脚本会打印版本）。

### 方式 A：GitHub Actions（推荐）

1. 把官方原始 IPA 传到自己的 GitHub Release / 对象存储，得到 https 直链。
2. 仓库 **Actions → Official App Inject IPA → Run workflow**，粘贴 `ipa_url`。
3. 跑完后在本次 run 的 **Artifacts → `leapmotorCarOwner-injected`** 下载 `leapmotorCarOwner-injected.ipa`。

（workflow 在 `macos-15` runner 上用 Xcode 自带 `clang` 编译 arm64 设备 dylib、注入、重签、重打包。）

### 方式 B：Codemagic

1. 在 Codemagic 应用的环境变量中新增 `OFFICIAL_IPA_URL`（官方原始 IPA 的 https 直链）。
2. 选择 **Official Leapmotor App Inject IPA** workflow 启动构建。
3. 在构建产物的 `official-inject/build/leapmotorCarOwner-injected.ipa` 下载。

### 方式 C：本机 Mac

需要 Xcode Command Line Tools（`xcode-select --install`）：

```bash
bash official-inject/build_injected_ipa.sh /path/to/official.ipa \
     official-inject/build/leapmotorCarOwner-injected.ipa
```

脚本输出各步骤日志、主程序签名校验结果与 `otool -L` 注入检查。

### 方式 D：不依赖 macOS 的本地注入打包（Windows 也可，TrollStore 安装）

不经过 `codesign`，纯 Python 产出「注入 + 已清零加密标记」的 IPA，拿给 TrollStore 安装（安装时由 TrollStore 按平台签名）：

```bash
python3 official-inject/pack_injected_ipa.py <完整官方IPA> <LeapInject.dylib> [输出IPA]
```

流程：解压 IPA → 用 `inject_macho.py` 给主程序加 `LC_LOAD_DYLIB @executable_path/Frameworks/LeapInject.dylib` →
放入 `Frameworks/LeapInject.dylib` → `ipa_encryption.fix_app_dir` 清零加密标记（有残页会警告）→
删除 `_CodeSignature` → 重新打包（默认 `<输入名>-injected.ipa`）。
**输入 IPA 必须是可运行的完整包**（`ipa_encryption.py check` 无残页）；若输入本身有残页，产物装上后仍会闪退。
适用于无法用 TrollFools（注入闪退/想排除 TrollFools 因素）时做对照验证。

### 方式二安装（需自签重签）

构建产物只是 ad-hoc 重签，不能直接装到未越狱 iPhone。请用 Apple ID / 开发者证书的重签工具安装：

- 若设备有 TrollStore（iOS 17.0）：把注入版 IPA 隔空投送 / 存到「文件」→ 分享给 **TrollStore** → Install 即可，免证书、不过期；
- 否则用爱思助手 / Sideloadly / AltStore / ESign 等，选择自己的证书与描述文件；
- 若提示 bundle id 冲突，先卸载设备上的官方零跑 App（与官方 App 同 bundle id `com.leapmotor.developer`）；
  注意卸载会清掉官方 App 的本地登录态，安装注入版后需要重新登录一次；
- 若重签工具改写了 bundle id，App 内部分功能/扩展可能异常，建议保持原 bundle id；
- 注入版是「官方 App + dylib」，**官方 App 自身的登录态、蓝牙钥匙、远控等功能照常使用**。

## 使用步骤

1. 打开注入版官方 App，用手机号登录（与平时使用一致）。
2. 点右下角绿色「零控」悬浮球（可拖动）。
3. 填「魔搭服务地址」（如 `https://paulzhaojoy-lp-tracker.ms.show`）与「管理密码」，保存。
   - 手机号：留空时自动读取官方登录手机号；读不到会退回填写值。
   - VIN：留空时魔搭自动选择账号下第一辆车。
4. 点「同步凭据到魔搭」。状态卡显示「同步成功 / 已绑定车辆 …」即完成，魔搭开始采集。
5. 点「打开魔搭工作台」进入魔搭页面（已自动解锁，无需再输密码）。
6. 以后打开官方 App 会自动重新同步（可在面板底部关闭自动同步）。

## 面板页面与桥接协议（2027-01-01 起）

`home.html` 是单文件自包含页面（CSS / JS / SVG 全部内联，无外链资源），在 `WKWebView` 里以固定同源
`https://leapmore.local/` 为 baseURL 装载（`about:blank` 属不透明源，无法持久化 `localStorage`；
页面所有资源内联、API 经原生桥接代理，不会向该域名发请求）。
原生与页面只通过一个 `WKScriptMessageHandler`（名称 `leapInject`）和 4 个全局回调通信：

**页面 → 原生（`window.webkit.messageHandlers.leapInject.postMessage({action, ...})`）**

| action | 参数 | 原生行为 |
| --- | --- | --- |
| `ready` | — | 回 `__lpInjectStatus(payload)`（配置 + 同步状态 + 摘要） |
| `saveConfig` | `baseUrl, secret, phone, vin, autoSync` | 写 `NSUserDefaults`（`lp_inject_*`），回 `__lpInjectStatus` + 原生 toast「配置已保存」 |
| `sync` | — | `LPSyncNow` 推凭据，完成后回 `__lpInjectOnSync(result)` + `__lpInjectStatus` |
| `api` | `id, method, path, body` | `NSURLSession` 请求 `{baseUrl}{path}`（仅允许 `/api/` 开头，头 `X-Tracker-Secret`，超时 20s），回 `__lpApiResult(id, {ok,status,data,text?,error?})` |
| `saveFile` | `id, name, kind(png\|csv), mime, base64` | base64 解码 → 写 `tmp/leapmore-export/<安全文件名>` → 弹系统分享面板，回 `__lpSaveResult(id, {ok}\|{cancelled}\|{error})` |

**原生 → 页面**

| 回调 | 说明 |
| --- | --- |
| `__lpInjectStatus({config, sync{message,detail,when,busy,ok}, summary})` | 页面据此更新连接配置表单、同步状态卡、横幅与「未配置/已同步」提示；配置变化或未加载过时自动 `loadAll()` |
| `__lpInjectOnSync({ok, message, detail, when, summary})` | 单次同步结果；`ok` 时页面重新拉取 `/api/*` |
| `__lpApiResult(id, {ok, status, data, text, error})` | 页面 `api()` 的 Promise 回调（`ok && 2xx && data != null` 才算成功） |
| `__lpSaveResult(id, {ok}\|{cancelled}\|{error})` | 页面保存文件的 Promise 回调 |

原顶栏右侧「同步凭据」按钮现在先调用页面 `window.__lpOpenSync()` 打开同步凭据面板；只有页面未就绪时才退回直接
`LPSyncNow`。顶栏与 WebView 背景、状态栏底色统一为页面深色主题（`#13191f`，文字 `#edf3f8`，按钮 `#60a5fa`）。

**页面口径**（对齐零控 App）：行程/充电/驻车/电池温度的字段映射、费用标签（实付/预估/合计）、续航达成率与 CLTC 达成率、
SOC 消耗、充电三轨曲线（功率按 `energy_slices` 推算、温度/续航采样、无采样时的空态文案）、记录与轨迹 CSV 表头
（`type,source,date,distance_km,energy_kwh,coverage` 与 `timestamp_utc,timestamp_ms,latitude,longitude,coordinate_system,speed_kmh,soc_percent,battery_temperature_c,gps_distance_km,gap_before`）、
长图版式（行程 1080 宽动态高度、充电 750×1470）均按 App 现有文案与计算方式实现。

**与旧版的差异**：行程详情地图由示意 SVG 改为高德真实底图；行程导出长图由示意底图改为与 App 同版式的高德底图海报；
统计改为截图 7 项 + 卡片配置；同步诊断长 JSON 自动换行防横向滚动；
移除了「车辆」「我的」两个页面与记录页右上角的设置齿轮（连接配置/同步入口改为顶栏「同步凭据」→ 页面内面板）；
未配置时记录页显示空态并引导去配置，点右上角刷新也会直接打开连接配置。

## 同步诊断

面板状态卡下方「同步诊断」展示本次读取到的字段（均为摘要/掩码，不展示明文 token）：

| 字段 | 含义 |
| --- | --- |
| `oldSource` | 旧凭据来自哪个登录管理器（为空 = 未读到） |
| `oldTokenLen` / `oldRefreshLen` | 旧 token / refreshToken 长度（0 = 未读到） |
| `account` | 账号掩码 |
| `newTokenLen` / `newRefreshLen` | 新网关 accessToken / refreshToken 长度 |
| `signKeyLen` / `signKeySource` | 派生出的签名密钥长度 / 来源（`xor` 或 `hkdf`） |
| `device` | 设备 ID 掩码 |
| `phone` | 使用到的手机号（掩码）或「未读取」 |
| `diag` | 各登录管理器类是否命中（`Y`/`N`） |
| 同步详情（pre） | 魔搭响应原文（前 600 字） |

常见失败原因：

- **「未读取到官方登录信息」**：官方 App 尚未登录，或登录管理器的方法名被混淆导致 `shareLoginModel` 等取不到。
  先看 `diag`：全部为 `N` 时说明类名不对；为 `Y` 但 `oldTokenLen=0` 说明属性名不对。这两类情况需要按官方版本
  调整 `LeapInject.m` 的 `LPExtractCredentials`（或改为 hook 登录管理器方法）。
- **「管理密码不正确」（HTTP 401/403）**：面板里的密码与魔搭 `X-Tracker-Secret` 不一致。
- **「无法连接魔搭」**：魔搭创空间休眠或地址错误（先访问 `/health` 唤醒）。
- **「凭据同步失败」（HTTP 400 等）**：看同步详情原文，多为旧 token 过期且缺少可用 refreshToken / 手机号。

## 改动与重新构建

- 改面板页面：编辑 `home.html` → `python3 official-inject/gen_home_html.py` 重新生成 `home_html.h` → 重新构建。
  页面 JS 可用 `node --check` 校验（`home.html` 里 `<script>` 段）；交互可用无头 Chrome + mock `webkit.messageHandlers.leapInject` 离线验证。
- 改原生逻辑：编辑 `LeapInject.m` → 重新构建。
- 官方 App 升级后：类名/字段名可能变化，先看同步诊断的 `diag` 与长度字段再调整；
  `inject_macho.py` 依赖头部 padding，若新版不够会直接报错（不会破坏原文件）。
- 链接报错 `Undefined symbols: _CGPointZero / _CGRectZero`：`CGPointZero` / `CGRectZero` 是 CoreGraphics 的
  外部符号，已改用编译器内联的 `CGPointMake(0, 0)` / `CGRectMake(0, 0, 0, 0)`，并在两个构建脚本里补上
  `-framework CoreGraphics`。

## 验证记录（2026-12-31）

- 目标二进制：`Payload/leapmotorCarOwner.app/leapmotorCarOwner`（arm64，`MH_EXECUTE`，ncmds=148，
  sizeofcmds=15552，cmds 结束 0x3ce0，首个 section `__text` 0x7540，padding 14432 字节 ≥ 新命令 72 字节）。
- `inject_macho.py` 对本机副本实测：注入后 `ncmds=149`、`sizeofcmds+72`，新增 `LC_LOAD_DYLIB`
  `@executable_path/Frameworks/LeapInject.dylib`，`__text` 头部字节不变，重复执行返回「已包含」不再重复注入。
- `home_html.h` 经 Python 解码回读与 `home.html` 字节一致；内联 JS 通过 `node --check`。
- `LeapInject.m` 需要在 macOS Xcode 工具链编译（本地 Windows 无法编译）；首次真机构建后按同步诊断确认
  登录管理器字段是否命中。
- `ipa_encryption.py`：对 dump 包实测 `check` 输出 `LC_ENCRYPTION_INFO_64 @0x15e8 cryptoff=0xbe1000
  cryptsize=4096 cryptid=1`、熵 7.96、残页 1 处（exit 1）；`fix` 后 `cryptid=0`（仅改 4 字节，其余数据不变）、
  残页仍 1 处并打印警告；IPA 分支（zip 读写）与 `.app` 目录分支均验证通过。
- `pack_injected_ipa.py`：合成 IPA（主程序 + Info.plist，1.22.78）实测通过 —— 注入后
  `cmds_end 0x3ce0 -> 0x3d28`、`Frameworks/LeapInject.dylib` 139,952 字节、`cryptid=0`、删除 `_CodeSignature`、
  重打包 81.4MB；对产物 `check` 显示 `cryptid!=0 共 0 处`，并正确告警合成包自带的 1 处残页（`0xbe1000`）。
  桌面新 `LeapInject.dylib`（22:01 构建）检查：arm64 / MH_DYLIB / `LC_ID_DYLIB @executable_path/Frameworks/LeapInject.dylib` /
  minos 15.0 / 链接 Foundation、UIKit、WebKit、CoreGraphics、libobjc、libSystem、CoreFoundation。

## 注入后「点开就闪退且无 .ips」的定位（2026-12-31 晚）

用爱思助手「实时日志」抓官方 1.22.78 加载本 dylib 的启动过程，结论：

- `[LeapInject] loaded into official app 1.22.78` 正常打印，AMFI 显示 `LeapInject.dylib` 经 `App Store Fast Path` 通过
  —— 注入本身（TrollFools 或注入版 IPA）和 dylib 加载都没有问题；
- 随后 `runningboardd` 记录 `termination reported by launchd (0, 0, 256)`、
  `RBSProcessExitContext| voluntary`：进程是**自己调用 `exit(1)` 主动退出**，不是崩溃，所以没有 `.ips`；
- 官方包内的安全组件（如 `JGBSDK`，带越狱/Frida/`DYLD_INSERT_LIBRARIES` 检测）在检测到注入后会走这一步。

诊断手段（已加进 `LeapInject.m` 末尾）：用 `__DATA,__interpose` 拦截 `exit` / `_exit`，被调用时把
`backtrace`、`callStackSymbols`、已加载镜像列表写进系统日志（爱思实时日志过滤 `LeapInject` 可见），
然后只把调用线程挂起不真正退出——既能看到是谁调用的 `exit(1)`，若检测在后台线程执行，主线程还能继续启动 App。

2026-12-31 22:50 实测：仅加 `__DATA,__interpose` 时 dylib 仍正常加载，但日志里没有 `exit() intercepted`，进程依旧
`voluntary` 退出（`wait4 status=256`）—— dyld4 + 本 dylib 排在 `LC_LOAD_DYLIB` 末尾，interpose 没生效。
于是 `LPLoad` 里改为两条腿走路：
1. `LPInstallExitHook`：constructor 阶段扫描本 App 包内所有镜像（主程序 + Frameworks）的 `__DATA` / `__DATA_CONST` /
   `__AUTH_CONST` / `__DATA_DIRTY` 段指针槽，把值等于真实 `exit` / `_exit` 地址的 GOT 槽改写成 `LPExitSpy`
   （打印 `[LeapInject] exit hook: patched=N slots in M app images ...`）；
2. 注册 `atexit(LPAtExitLogger)`：只要走 `exit()`，即使 GOT 没改到也会在退出前打印调用栈（`atexit handler`）。
两条任一命中都会打印 `exit() intercepted` / `atexit handler` + backtrace + 已加载镜像列表。

2026-12-31 22:56 实测（提交 d66398b 的 dylib）：`[LeapInject] loaded into official app 1.22.78` 之后进程以
`SIGBUS` 退出（`report by launchd (2, 10, 10)`），发生在 `LPInstallExitHook` 内、`exit hook: patched=` 打印之前。
原因是 GOT 改写实现的两个缺陷：

1. `mprotect` 用了 4096 页对齐 —— iOS arm64 系统页是 16384，地址/长度都可能不满足对齐，mprotect 失败后写只读页直接 SIGBUS；
2. `dlsym(RTLD_NEXT)` 取不到真实 `exit` 时 `realExit = NULL`，槽比较 `v == NULL` 会命中海量 NULL 槽，乱写数据段。

已修复（`LPPatchImageExitSlots`）：页大小改用 `sysconf(_SC_PAGESIZE)`；跳过 NULL 槽；`mprotect != 0` 的槽只计数不写
（`mprotectFail`）；arm64e GOT 里带 PAC 的签名槽裸比较不等，按低 48 位计数但不写入（`signed=`）。
日志形如：

```
[LeapInject] exit hook: patched=0 signed=3 mprotectFail=0 slots in 12 app images (realExit=0x... real_exit=0x... page=16384) JGBSDK
```

- `signed>0, patched=0`：GOT 槽带 PAC，本轮不改写；等 `exit() intercepted` / `atexit handler` 捕获调用栈后再定策略；
- `patched>0`：无签名槽已改写，若检测走该槽会进入 `exit() intercepted ...` 并挂起该线程。

2026-12-31 23:09 实测（952cd3e 版，已不再崩）：

```
[LeapInject] loaded into official app 1.22.78
[LeapInject] exit hook: patched=0 signed=0 mprotectFail=0 slots in 16 app images (realExit=0x0 real_exit=0x0 page=16384) JGBSDK
```

随后又是 `voluntary` 退出、`wait4 status=256`，且 `atexit handler` 未触发。两条结论：

1. `dlsym(RTLD_DEFAULT, "exit")` / `dlsym(RTLD_NEXT, ...)` 拿到的是本 dylib 的 `__interpose` 替换函数（或 NULL），
   所以 `realExit/realUnderExit` 是 `0x0`，一个槽也没改到；`__interpose` 同样没有作用到已绑定镜像的调用点；
2. 退出走的是 `_exit(1)`（JGBSDK 的 `__la_symbol_ptr` 槽 vmaddr `0x40438` 绑定 `_exit`，主程序也导入 `_exit`），
   不经过 `exit()`，所以 `atexit` 不触发。

新版（本轮）：`LPScanBindOpcodesForExit` 解析 App 内各镜像的 `LC_DYLD_INFO(_ONLY)` bind opcode 表，找到绑定到
`exit` / `_exit` 的槽并读其当前值 → 得到真实函数地址（官方包为 arm64，非 arm64e，无 PAC，槽即裸指针），
再按 16K 页对齐 mprotect 把所有值等于真实 `exit`/`_exit` 的槽（含主程序 chained-fixups 里的同值槽）改写为
`LPExitSpy` / `LPExitSpyFast`；拦截函数在 `status == 0` 时直接调用真实函数放行，`status != 0` 时打印调用栈后挂起该线程。

日志形如：

```
[LeapInject] exit hook: patched=2 mprotectFail=0 in 16 app images (2 bind-parsed) (realExit=0x... real_exit=0x...) JGBSDK
```

预期下一步能看到 `[LeapInject] _exit() intercepted status=1 thread=main/bg` + 调用栈（定位 JGBSDK 哪个函数调用），
若在后台线程挂起后 App 能正常进入界面，则直接可用；若卡黑屏，则按栈里的函数名做针对性绕过（swizzle 该方法）。

2026-12-31 23:19 实测（545a142 版，`bind-parsed` 字段已打印）：

```
[LeapInject] exit hook: patched=0 mprotectFail=0 in 16 app images (0 bind-parsed) (realExit=0x0 real_exit=0x0 page=16384) JGBSDK
```

`0 bind-parsed` 的根因：`if (di && textVm)` 把 `textVm == 0` 当成「没找到 `__TEXT`」，但
**dylib/framework 的 `__TEXT` vmaddr 通常就是 0**（主程序才是 `0x100000000`，而主程序用的是 chained fixups 没有
`LC_DYLD_INFO`），于是 JGBSDK 等 framework 全部被跳过。槽地址公式 `mh + (segVm - textVm) + segOff` 在 textVm=0 时
同样成立（`mh + segVm + segOff`），因此只要去掉 `textVm` 非零的要求即可。

修复后预期日志：`exit hook: patched=2 mprotectFail=0 in 16 app images (1 bind-parsed) (realExit=0x... real_exit=0x...) JGBSDK`，
接着出现 `[LeapInject] _exit() intercepted status=1 thread=...` 与调用栈。

2026-12-31 23:29 实测（7c964f4 版，`bind-parsed` 已能解析）：

```
[LeapInject] exit hook: patched=0 mprotectFail=0 in 16 app images (13 bind-parsed) (realExit=0x0 real_exit=0x0 page=16384) JGBSDK
```

`realExit/real_exit` 仍为 0 的原因：
1. JGBSDK 的退出符号在 **lazy bind** 表里（Mach-O 符号名 `_exit`，即 C 的 `exit()`），constructor 阶段该槽
   还是 `__stub_helper` 地址（未 lazy bind），读槽拿不到真实函数地址；
2. 主程序 1.22.78 已改为 `LC_DYLD_CHAINED_FIXUPS`（且加载时槽已被 dyld 解析成真实指针），纯 bind opcode 扫不到；
3. `dlopen + dlsym` 拿到的又被本 dylib 的 `__interpose` 换成了自己的 spy。

新版改为**按符号名找槽、直接改写，不再依赖槽里的值**：
- classic `LC_DYLD_INFO`：走 bind + lazy bind，符号 `_exit`（C `exit`）→ `LPExitSpy`，`__exit`（C `_exit`）→ `LPExitSpyFast`；
- `LC_DYLD_CHAINED_FIXUPS`：用 `NSData` mmap 出来的**磁盘文件**走指针链拿槽偏移（主程序
  `__DATA_CONST` 里正好两个：`__exit` @ `0xb4e41c8`、`_exit` @ `0xb4e46c0`），按 `mh + 偏移` 改运行时槽；
- 跳过自身与 arm64e 镜像（本包 16 个二进制全是 arm64 subtype 0）。
- spy：`status == 0` 直接 `syscall(SYS_exit)` 放行；非 0 打印 backtrace 后只挂起调用线程。

日志形如：

```
[LeapInject] exit hook: patchedExit=1 patchedUnder=1 fail=0 in 15 app images (classic=13 chained=2 skippedFmt=0)
```

预期随后出现 `[LeapInject] _exit() intercepted status=1 thread=...` 或 `exit() intercepted`（附调用栈）。

2026-12-31 23:39 实测（43b42c0 版，注入后跑到 UI 初始化阶段才退）：

```
[LeapInject] exit hook: patchedExit=2 patchedUnder=1 fail=0 in 15 app images (classic=13 chained=2 skippedFmt=0)
...
runningboardd: termination reported by launchd (0, 0, 256)
```

三个 exit 槽都改成功了，但没有任何 `intercepted` 日志，仍是 `wait4 status=256`（退出码 1）。
**静态分析 JGBSDK.framework 找到真因**：它压根不调用 libc 的 `exit()`/`_exit()`，而是 70 处内联
`mov x0,#1; mov w16,#1; svc #0x80`（arm64 Darwin x16=1 = SYS_exit，x0=1），直接进内核退出，
GOT 改写 / `__interpose` 全被绕过；svc 后是编译器给 noreturn 生成的
`mov x1,#0; mov sp,x1; mov x29,x1; mov x30,x1; ret` 占位块（只把 svc 改成 nop 会掉进 `mov sp,#0` 崩溃）。

新版 `LPLoad` 在 `LPInstallExitHook()` 之后加 `LPInstallSvcExitPatch()`：扫描 App 包内每个镜像的 `__TEXT,__text`，
对每处 `mov w16,#1; svc #0x80` 按上下文把 svc 改写成跳过退出分支的跳转（`vm_protect(VM_PROT_COPY)` + `sys_icache_invalidate`）：

- 前面是 `b.cond` → 改 `b <b.cond 目标>`（走正常路径）
- 前面是 `b <__stubs/__stub_helper>`（epilogue 已恢复 x29/x30 的尾调用）→ 改 `ret`
- 前面是 `b <函数内>` → 改 `b <目标>`
- 前面是 `ret`（整个块是独立 exit(1) thunk）→ 改 `ret`

离线模拟（JGBSDK 70 处）：`branch=31 ret=39 unresolved=0`，补丁后无残留 svc-exit。

预期新日志：

```
[LeapInject] svc-exit hook: hits=70 patched=70 (branch=31 ret=39) unresolved=0 writeFail=0 in 15 app images
```

若 `writeFail>0`（代码页签名不允许运行时改），退到离线方案：在 `pack_injected_ipa.py` 里直接改 IPA 内 JGBSDK 二进制。

2026-12-31 23:52 实测（05a2b64 版 dylib，TrollFools 注入）：`exit hook` 照常打印
`patchedExit=2 patchedUnder=1 fail=0`，随后**没有任何 svc-exit 日志**，进程直接
`termination reported by launchd (2, 10, 10)`（SIGBUS）+ ReportCrash 生成
`leapmotorCarOwner-2026-12-31-235207.ips` —— 即 `LPInstallSvcExitPatch` 调
`vm_protect(VM_PROT_COPY)`/`mprotect` 改 App Store 签名代码页时直接总线错误（写入即崩，
不是返回失败）。结论：**签名 App 的 `__TEXT` 代码页无法在运行时改写**（iOS 代码页签名/TXM）。

改为离线方案（提交 `e6f...`）：

1. `LeapInject.m` 注释掉 `LPLoad` 里的 `LPInstallSvcExitPatch()` 调用（函数保留，不再运行时调用）；
2. `pack_injected_ipa.py` 新增离线补丁（步骤 4/7）：遍历 `.app` 下全部 arm64 Mach-O，
   扫完整 `__TEXT,__text`（addr 0x4000，size 0x2d7d0 一直到 __stubs 0x317d0，之前只扫到 0x2d7d0 漏了一半），
   对所有 `svc #0x80` 且前 1-2 条为 `mov w16/x16,#1` 的位置按同样规则改写为 `b <目标>` 或 `ret`。
   实测 JGBSDK：`hits=89 patched=89 (branch=37 ret=52) unresolved=0`（多出的 19 处在 0x2d7d0~0x317d0 区间），
   其它二进制无命中；无残留 svc-exit。若 `unresolved>0` 脚本直接拒绝打包。

使用流程：Codemagic 重编译 → `python pack_injected_ipa.py <官方IPA> LeapInject.dylib <输出IPA>`
→ TrollStore 安装该 IPA（不再用 TrollFools 注入；代码页补丁只能离线做）。

2027-01-01 00:13 实测（离线补丁注入版 IPA，8991491 + 23:58 dylib）：App 成功启动并出现右下角绿色「零控」悬浮球，
但官方 App 页面所有元素都无法触摸，只有悬浮球能点。

原因：悬浮窗是 `windowLevel = UIWindowLevelAlert + 100` 的全屏 `UIWindow`，`UIView.hitTest` 在
子视图都没命中时会返回 window 自身，UIKit 把触摸事件交给该 window 就不再往下层窗口传递
（根视图 `LPOverlayRootView` 的 hitTest 返回 nil 不够，window 本身仍会吞事件）。

修复：新增 `LPOverlayWindow : UIWindow`，覆写 `hitTest:withEvent:`，命中自身时返回 nil，
`gLPWindow` 改用该类。面板打开时子视图（panel/webView）命中非自身，交互正常；关闭时空白区域穿透到官方 App。

## 验证记录（2027-01-01，面板重做为「记录 + 统计」）

- `home.html` 改为零控 App 口径的记录/统计页面（内联 JS 161KB，`node --check` 通过），`home_html.h` 由
  `gen_home_html.py` 重新生成（177 段 C 字符串，html 269,590 字节）。
- 用 headless Chrome（CDP，390×844）注入 mock `window.webkit.messageHandlers.leapInject`（按 `mock_data.json`
  回放 `status/trips/tracks/charge-ledger/parked-drains/parked-drains/live/health-snapshots/official-stats`，并记录
  `api` / `saveFile` / `sync` / `saveConfig` 调用）跑通 72 项断言：底部 tab 仅「记录/统计」、记录页右上角仅刷新/时间范围、
  `#pageVehicle/#pageMine/#pageSettings/#btnSettings` 不存在、行程 6 段 + 缩略图真实轨迹、时间范围 4 项与空态、
  行程详情 15 项数据卡 + 采样比例行 + 多轨折线与回放、充电 5 条、充电 128 三轨曲线（68 切片/226 采样）、
  充电 127 空态文案、驻车 3 卡 + 展开实时观察、电池温度 5 行（胎压 `--`）、统计页 6 张卡与趋势/周/环图交互、
  同步面板状态/配置回填/保存配置/立即同步（busy → 已同步）、未配置横幅与引导、单接口失败不阻塞、整体失败显示错误 + 重试，
  导出：行程 CSV（`leapmore-track-YYYYMMDD-HHMMSS.csv` 8KB）、行程长图 PNG（1080 宽动态高度，~3MB base64）、充电曲线 CSV（20KB）、
  充电明细 CSV、记录 CSV（`leapmore-records-*.csv`）、长图保存与取消文案 —— 全部通过，无 JS 运行时错误、无横向溢出。
- `LeapInject.m`：新增 `api`（NSURLSession 代理 + 路径白名单 + 超时/断网/非 2xx 错误映射）、`saveFile`
  （临时目录 + `UIActivityViewController`，iPad popover 兜底，60s 后清理临时文件）、`__lpApiResult/__lpSaveResult`
  注入、深色顶栏/背景、顶栏「同步凭据」改为打开页面内面板。**Windows 无 iOS clang，需在 macOS / Codemagic 编译**。

## 验证记录（2027-01-01 10:10，高德底图 + 车速着色 + 统计卡片配置）

- 行程详情地图：替换为高德矢量瓦片实时渲染（256px 瓦片按 Web Mercator 投影、按视口复用 DOM，失败回退 OSM），
  实现拖拽平移、双指/按钮缩放、矢量/卫星/清浅切换、回到路线、点选轨迹显示时间与车速并驱动回放车标；
  `01-base.js mapTrackPoints` 为轨迹点补 `speed` 与 `gapBefore`；`speedColor()` 与 App `speedScale.ts` 同阈值，
  长图轨迹同步按车速分段着色（随后已整体替换为 App 同版式海报，见下节）。
- 统计页：默认 7 张卡（今日里程、上次充电后里程、累计天数、累计里程、下次保养还剩 km/天、里程与能耗），
  数值用线上真实 `/api/official-stats` 校验与零控 App 截图一致（0.0 / 0.0 / 84 / 1,994 / 1,006 / 6 / 162.0 km、
  周二 45.0 km）；支持编辑态、长按拖动排序、增删卡片、卡片库加回原有 6 张统计卡，`localStorage` 持久化。
- 同步诊断：`#syncDiag code` 设为 `overflow-wrap:anywhere; word-break:break-all`，容器 `overflow-x:hidden`，
  390px 视口下长 JSON 不再触发横向滚动（实测 screen/panelBody/sheet/diag 的 scrollWidth 均等于 clientWidth）。
- `home_html.h` 重新生成（200 段，解码回读与 `home.html` 逐字节一致，306,955 字节）；headless Chrome + mock 桥接
  75 项主回归 + 7 项地图交互 + 诊断换行检查全部通过，0 JS 错误。

## 验证记录（2027-01-01 10:45，行程导出长图对齐零控 App）

- `05-export.js buildTripPoster` 改为 async，按 `app/src/features/records/trackPoster.ts` 完整复刻 App 版式：
  1080 宽动态高度、渐变天空背景、大号里程/耗时、高德矢量底图卡片（白底线 + 车速五档轨迹、起/终圆标、
  比例尺、指北针、速度色带 `0 ~ 峰值 km/h`）、起终点卡片、「行程数据」6 格 + 2 列明细、
  「轨迹曲线」速度/功率/电量/电池温四条独立泳道（面积渐变 + Y 轴刻度 + 时间刻度）。
- 高德瓦片带 `Access-Control-Allow-Origin: *`，页面用 `fetch → blob → URL.createObjectURL → Image → drawImage`
  绘制到 canvas，规避跨域图片污染，导出 PNG 可直接 `toDataURL`；无需改动 `LeapInject.m` 或重新编译 dylib。
  瓦片失败时自动降级为渐变网格示意底图，不影响导出。
- 实测 12-24 24.0 km 行程（与 App 截图同趟）：9 块高德瓦片全部成功，输出 1080×4428 PNG，
  canvas 未污染，0 JS 错误；75 项主回归 + 7 项地图交互 + 诊断换行全部通过。
- `home_html.h` 重新生成（209 段，322,778 字节 HTML，解码回读逐字节一致）。

## 验证记录（2027-01-01 13:10，15 分钟持久化缓存与 WebView 复用）

- `01-base.js` 新增 `lp_dash_cache_v1:` 前缀的持久化缓存：按 `{baseUrl, secret, vin}` 双 FNV 哈希分键，
  保存原始 `/api/status`、行程/账本/驻车/实时驻车/电池温度/官方统计响应及最多 14 条行程轨迹点，
  读回时用当前 `mapTrip/mapCharge/mapTrackPoints` 重新映射，避免版本升级导致缓存结构不兼容；
  超配额自动丢弃轨迹重试，并只保留最近 2 个缓存键。
- `loadAll` 策略：TTL 15 分钟内命中缓存直接秒显且零请求；过期先用缓存渲染再后台静默刷新；
  手动刷新 / 同步成功 / 配置变更强制穿透；静默刷新失败保留缓存并给出警告，主动刷新失败显示错误与重试；
  界面时间标签在展示缓存数据时标注「缓存」。
- `LeapInject.m`：`loadHome` baseURL 改为固定 `https://leapmore.local/`，`openPanel` 增加 `homeLoaded` 判定，
  复用已加载 WKWebView 时只调 `sendStatus` 而不重建 JS 上下文；仅从魔搭工作台返回（`loadTracker`）后才会重新 `loadHome`。
- 验证：`_work/check_cache.mjs` 16/16 通过（首次写缓存、TTL 内零请求重开、复用推送状态零请求、手动刷新穿透、
  过期静默刷新、离线降级显示缓存、同步成功穿透、VIN 分键隔离、缓存轨迹复用、0 JS 错误）；
  75 项主回归 + 7 项地图交互 + 诊断换行 + 行程导出长图回归全部通过。
- `home_html.h` 重新生成（213 段，328,300 字节 HTML，解码回读逐字节一致）。需 Codemagic 重编 dylib 后重打注入 IPA。

## 验证记录（2027-01-01 17:10，自动签到与抽奖资格弹窗合入主插件）

- `LeapInject.m` 合入零控 App 的每日签到与连续 7 日抽奖资格能力（统一 `LPCheckIn*` 前缀，复用现有
  `LPExtractCredentials` 读官方登录态，不再单独出 dylib）：
  - 启动 / 回前台 / 跨零点（UTC+8）触发，延迟 3 秒、20 秒节流；同步凭据成功后追加一次检查。
  - `GET h5-info` 查 `signInState`；未签则用隐藏 WKWebView 加载官方签到页，注入 `LMGetID1` 身份桥并点击
    「签到」，遇极验验证码转人工，完成后回网关复核，日志前缀 `[LeapInject][checkin]`。
  - 签到后 `POST sign-homepage-info` + `check-lottery`，`code==200 && data===true` 时按北京日期每天最多弹一次
    官方抽奖页（全屏原生 WKWebView，带 `sr=app`、身份桥与一次自动点击；展示时临时隐藏悬浮窗，关闭后恢复）。
- 面板 `#syncLayer` 新增「每日签到与抽奖」设置区：`fCheckIn` / `fDraw` 开关、最近状态与「立即检查」按钮；
  新增桥接 `checkInConfig` / `checkInNow`，`__lpInjectStatus.checkIn` 回传开关与状态；配置存官方 App
  `NSUserDefaults` 的 `lp_inject_checkin_*` 键，默认均开启。
- 回归：75/75 主回归、7/7 地图交互、诊断换行、缓存 16/16、导出长图及新增签到菜单 4 项检查全部通过，0 JS 错误；
  `home_html.h` 216 段，解码回读与 `home.html`（331,330 字节）逐字节一致。
- 编译修复（2027-01-01 17:12）：`LPCheckInRun` 内局部变量 `signed` 与 C 类型关键字冲突，重命名为 `didSign`（6 处），静态校验通过。

## 修复（2027-01-01 17:25，签到检查状态不刷新）

- 根因 1：`LPCheckInRun` 在后台队列直接调用 `sendStatus`（WKWebView `evaluateJavaScript` 必须在主线程），且 `kLPCheckInDay` 仅在签到成功时写入，而 H5 用 `day === 今日` 决定是否显示状态，导致失败/进行中/网络异常状态全被吞成「今日尚未检查」。
- 根因 2：`LPCheckInSchedule` 延迟 3 秒才执行，若 `LPCheckInInFlight` 为真则手动点击直接被丢弃，且没有「正在检查」反馈。
- 修复：新增 `LPCheckInSetStatus` / `LPCheckInFlushStatus`（强制主线程刷新） / `LPCheckInFinish`（支持手动检查排队重跑），每次检查都写当天日期与状态；手动检查延迟缩至 0.3 秒并立即显示「正在检查签到」；`h5-info` 记录 HTTP/code/signInState 详情，通过 `__lpInjectStatus.checkIn.detail` 回传，H5 在「同步诊断」追加签到检查行。
- 回归：75/75 主回归、7/7 地图、16/16 缓存、诊断换行、导出长图及签到菜单 4 项全通过，0 JS 错误；`home_html.h` 216 段，解码回读与 `home.html`（331,901 字节）逐字节一致。

## 修复（2027-01-01 17:35，签到误报「请在官方 App 重新登录」）

- 根因：`LPExtractCredentials()` 返回 `{summary, rawAuth, phone}`，token/accountId 在 `rawAuth` JSON 内，并无顶层 `token` 键；签到代码直接读 `cred[@"token"]` 恒为空，导致每次都走 `login` 分支，从未真正请求官方网关。
- 修复：新增 `LPCheckInCredAuth()` 解析 `rawAuth`，`LPCheckInRun` 从 `token`（回退 `newAuth.accessToken`）取鉴权 token；`LPCheckInIdentity()` 与零控 `LeapCheckInPlugin.swift` 对齐为 `LMAccID=accountId`、`APPToken=token`、`APPPlatform=ios`；`h5-info` GET 去掉多余 `Content-Type`（原版只带 `XFX-CDN-CROSS-NODE`、`C-VERSIONS`）；`LPCheckInSigned` 同时识别 HTTP 401 与 JSON `code=401`。

## 修复（2027-01-02，行程刚结束时地图轨迹与曲线只显示起点一小段）

- 现象：早晨 09:30–09:55 的 11.0 km 行程，插件详情顶部里程/耗时/采样比例正确，但地图轨迹与四条曲线都挤在 09:30 起点附近；零控 App 与魔搭数据正常（该行程 `/api/tracks?trip_id=18` 实有 84 个完整轨迹点，09:30:36–09:55:57，99%→95.8%）。
- 根因：15 分钟持久化缓存把行程进行中/刚结束未定稿时的**部分轨迹**按 `trip_id` 写进 `cache.tracks` 与内存 `TRACK_CACHE`；行程定稿后 `/api/trips` 汇总刷新了，但轨迹缓存无版本校验、也不会随 `status`/`updated_at_ms`/`point_count` 变化失效，且 `loadAll` 刷新时无条件把 `cache.tracks` 带进新 payload，导致地图与曲线继续画半截旧轨迹（时间轴按完整行程归一化，因此曲线全挤在左侧）。
- 修复（`_work/h5/01-base.js`，纯 H5，无需改原生层）：
  - 缓存新增 `trackSigs`（按 `status|updated_at_ms|point_count|end_soc` 计算行程签名），载入轨迹前校验签名，不一致即作废；
  - 进行中或结束/更新不足 30 分钟的行程，只将轨迹留在内存、不写入持久化缓存；
  - `loadAll` 云端刷新时按最新 `trips` 清除签名不匹配或处于定稿窗口的旧轨迹缓存；
  - 缓存中存在进行中/刚结束行程时，TTL 从 15 分钟缩到 1 分钟，尽快取到定稿数据。
- 回归：`_work/check_cache.mjs` 新增「部分轨迹缓存 → 行程定稿 → 自动作废重拉全轨迹 + 曲线覆盖完整时间轴」两项断言，18/18 通过；75/75 主回归、7/7 地图、诊断换行与导出长图全通过，0 JS 错误。`home_html.h` 218 段，解码回读与 `home.html`（334,651 字节）逐字节一致。需 Codemagic 基于 `main` 重编 dylib 并重打注入版 IPA。

## 新增（2027-01-02，手动结束当前行程）

- 对齐零控 App 与魔搭网页工作台：存在 `status === 'active'` 的进行中行程时，行程页「魔搭云端记录」来源条右侧和该行程详情页顶部各出现一个「结束行程」按钮（无进行中行程时隐藏）。
- 点击弹出确认 Sheet（说明地库无信号冻结保护与按最后已知轨迹点收尾），确认后调用原生桥接 `api('/api/trips/stop', { method: 'POST', body: { vin } })`；复用现有 `LeapInject.m` 的 `handleApi` POST 能力，无需改原生层。
- 成功后关闭弹窗与详情页，清除 `lp_dash_cache_v1:` 本地缓存并 `loadAll({ force: true })` 强制穿透刷新，提示「行程已手动结束（HH:MM 收尾）」；失败时提示 `describeApiError` 并恢复按钮，不误清缓存。
- 回归：新增 `_work/check_stop_trip.mjs` 13/13 通过（含入口显隐、取消、详情页入口、POST 调用、清缓存刷新、失败恢复），75/75 主回归、18/18 缓存、7/7 地图、诊断与导出长图全通过，0 JS 错误。`home_html.h` 222 段，解码回读与 `home.html`（339,443 字节）逐字节一致。
