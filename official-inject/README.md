# 官方零跑 App 注入改造（LeapInject）

在官方零跑 App（`com.leapmotor.developer`，1.22.78）上注入一个轻量 dylib，让官方 App 同时充当
「魔搭云端采集的凭据来源」与「零控记录 / 统计页面入口」——**不再需要安装零控 App**。

> 仅个人设备自用，请勿分发。官方 App 为闭源商用软件，改造仅用于在本人设备上读取自己的登录态并展示自己的数据。

## 它做了什么

1. **悬浮球「零控」**：注入版官方 App 启动约 1.5 秒后，在右下角出现可拖动的绿色圆形悬浮球。
2. **面板（本地 H5）**：点悬浮球打开全屏面板（顶部原生栏：关闭 / 标题 / 同步凭据），页面为内嵌的
   `home.html`，可填写并保存魔搭服务地址、管理密码（`X-Tracker-Secret`）、可选手机号 / VIN、自动同步开关。
3. **同步凭据到魔搭**：点击后用 Objective-C runtime 读取本机官方 App 的登录态：
   - 旧账号凭据：`LMLoginToolsManager` / `LMLoginDataServiceManager`（`token`、`refreshtoken`、`accountID`、手机号）
   - 新网关凭据：`LMVLocalLoginManager` → `LMVLocalLoginInfoManager.localLocalInfo` → `LMVLocalLoginModel`
     （`accessToken`、`refreshToken`、`signR2`、`signR3`、`HKDFDeriveKey`）；按魔搭 `derive_sign_key` 同口径
     `signKey = base64(jwtSignature ^ r2 ^ r3)` 派生（失败时回退 `HKDFDeriveKey`）
   - 设备 ID：`LPMDeviceIDManager getDeviceID`
   
   拼成魔搭 `/api/session/import` 的 `raw_auth`（顶层 `accountId/token/refreshToken/deviceID/phone` +
   内嵌 `newAuth{accountId, accessToken, refreshToken, signKeyBase64, accessTokenExpiresAt}`），POST 到
   `{魔搭地址}/api/session/import`，请求头 `X-Tracker-Secret`。成功后魔搭云端自动开始 24 小时采集。
4. **打开魔搭工作台**：面板内直接打开魔搭服务页面；加载前通过 `WKUserScript` 把管理密码写入
   `localStorage` / `sessionStorage` 的 `leapauto_tracker_secret_v1`，魔搭页面免手动解锁。
5. **自动同步**：前台启动 / 回到前台（延迟 2 秒）以及每 5 分钟，若已配置且开启自动同步，则自动再推一次凭据
   （内部 20 秒节流）；App 升级/重新登录后无需手动点同步。

## 目录

| 文件 | 说明 |
| --- | --- |
| `LeapInject.m` | dylib 全部逻辑：悬浮球 + 面板 + WKWebView + 凭据提取 + 同步 |
| `home.html` | 面板 H5 源文件（配置表单 / 同步状态 / 诊断 / 打开工作台） |
| `home_html.h` | 由 `gen_home_html.py` 从 `home.html` 生成的 C 字符串头（供 `LeapInject.m` 内嵌） |
| `gen_home_html.py` | `home.html` → `home_html.h`（改动 `home.html` 后必须重新生成） |
| `inject_macho.py` | 向 64 位 Mach-O 注入 `LC_LOAD_DYLIB`（利用 header 与首个 section 之间约 14KB 的零填充，不移动已有数据） |
| `build_injected_ipa.sh` | macOS 一键脚本：生成头文件 → 编译 dylib → 解包 IPA → 注入 → ad-hoc 重签 → 重打包 |
| `build_dylib.sh` | macOS 脚本：只生成头文件并编译 `LeapInject.dylib`（arm64 / iOS 15+），供 TrollFools 注入 |
| `build/` | 构建中间目录与产物（已 gitignore） |

## 方式一：TrollFools 注入（推荐，iOS 17.0 + 巨魔 TrollStore）

TrollFools 直接在设备上把 dylib 注入到已安装的官方 App（`insert_dylib` + ChOma 重签），不需要改官方 IPA、也不需要电脑重签。

**前提**：设备已安装 TrollStore（支持 iOS 14.0 – 16.6.1、17.0；17.0.1 及以上不支持）并有 TrollFools。

> ⚠️ **重要：注入对象必须是「已砸壳的官方 App」，不能是 App Store 直接安装的那份**
> App Store 安装的官方 App 主程序是 FairPlay 加密的，TrollFools 改写主程序并重签后，启动时加密页无法解密 → **点开就闪退**，且往往来不及生成崩溃日志。TrollFools 官方也只支持「已解密的 App Store 应用（TrollStore 应用）」或「自带未加密动态库的加密应用」。
> 正确做法：先用 TrollStore 安装**砸壳版官方 IPA**（如那份 `com.leapmotor.developer_零跑_duplicated(1).ipa`），确认能正常打开并登录，再用 TrollFools 对**这个 TrollStore 里装的零跑** 注入。装完砸壳版后 TrollFools 列表里可能同时存在两个零跑，选 TrollStore 安装的那个（或先卸载 App Store 版）。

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
