# Windows Bridge 内测安装与更新

[流程预演](ios-beta-preview.html) · [Apple 设备 Wi-Fi 同步](https://support.apple.com/zh-cn/guide/devices-windows/mchl388b22c3/windows) · [Apple 开发者账户](https://developer.apple.com/help/account/basics/about-your-developer-account)

## 首次安装

1. 登录 Windows Bridge，打开「远程连接 → iOS 内测」，通过 USB 连接一台 iPhone。解锁并点「信任」。Bridge 检测 USB 设备，读取机型、系统版本和设备标识。遇到识别问题时，点「检测 USB 与驱动」检查 Apple 设备应用、USB 驱动和连接服务。
2. 点「申请安装」，保持 USB 连接和 Bridge 运行。Cloud 按账号和设备创建申请。配置了 `IOS_BETA_TEAM_ID` 时，Cloud 自动将新申请分给该团队。未配置时由管理员分配。
3. 管理员在 Mac 为目标设备准备描述文件，通过 `beta.py sign --publish` 签名并上传 IPA。Bridge 每 30 秒检查待首装申请，匹配到签名包并检测到目标手机的 USB 连接后自动下载、校验和安装。中途拔线或重启 Bridge 后，重新登录并插线即可继续。
4. 仍插着 USB 时，在「Apple 设备 → iPhone → 通用」勾选「接入 Wi-Fi 时显示此 iPhone」并应用。Apple 设备应用管理系统信任关系。拔线后保持同一 Wi-Fi，Bridge 读取到应用列表后显示「Wi-Fi」。在手机打开 Bridge，按系统提示处理开发者信任和开发者模式，再授权电脑项目。

## 更新与续签

- 「立即更新」自动选择连接方式。目标手机插线时走 USB，拔线后尝试通过 Apple 设备服务发现并连接同一 Wi-Fi 的已配对手机。无线不可用时，插入 USB 后点同一个按钮。
- Bridge 登录后自动查询授权和最新版本。开启「自动更新及续签」后，每 15 分钟检查，可安装较新构建。签名剩余 48 小时以内且同构建签名有效期更长时，也会安装续签包。Mac 发布有效签名包后客户端才能续签。
- 手机卡片显示当前版本、最新版本和签名有效期。更换手机时重新通过 USB 申请。移动设备重启后，按需解锁一次再连接 Wi-Fi。

## 后台与发布

在部署 API 前运行 `pnpm --filter @bridge/db migrate`。可在 API 环境配置 `IOS_BETA_TEAM_ID` 分配新申请，旧申请和已有绑定继续由管理员管理。Windows 从相邻 copilot-bridge-app 运行 `npm run package:installer`，打包脚本下载并校验 go-ios v1.3.2。开发时可单独运行 `node scripts/prepare-ios.mjs`。

管理员可在「iOS 内测」按邮箱或设备尾号筛选申请，分配团队、撤销授权或查看追踪日志。事件记录设备检测、申请、下载、校验及安装结果。日志只包含结构化事件与错误码。完整 UDID 供签名管理员通过申请列表查询，配对记录由 Apple 设备服务管理。

在 Mac 设置 `BRIDGE_API` 为 Cloud HTTPS 源站，`BRIDGE_ADMIN_TOKEN` 为管理员短期访问令牌。用已有描述文件和钥匙串签名身份执行以下命令。

```sh
python3 ios/beta.py list
python3 ios/beta.py decide "$APPLICATION_ID" "$TEAM_ID"
bash ios/package-ios.sh device
python3 ios/beta.py sign "$PROFILE_A" "$PROFILE_B" --publish
```

`list` 供管理员本机查看完整 UDID。签名命令可传一个或多个 `.mobileprovision` 文件。首次设备注册和描述文件生成由管理员通过 Apple 的工具完成，自动化仍待按签名团队类型验证。Personal Team 的设备和描述文件在 Xcode 管理，面向注册设备分发时使用具备 Ad Hoc 权限的团队。 [Apple 开发者账户](https://developer.apple.com/help/account/basics/about-your-developer-account) · [Ad Hoc 描述文件](https://developer.apple.com/help/account/provisioning-profiles/create-an-ad-hoc-provisioning-profile/)

每次新版递增 `ios/project.yml` 的 `CURRENT_PROJECT_VERSION`，续签可复用原构建。覆盖安装需要保留签名团队和 Bundle ID。Cloud 按团队、设备、build 和有效期选择产物，同 build 优先使用到期较晚的包。

## 真机验收

| 验收项 | 判断标准 |
| --- | --- |
| Windows USB 首装及覆盖更新 | 使用刚信任的手机完成申请、签名包下载、IPA 安装及首次启动。同一台设备插线安装新版，核对 App 版本。 |
| Windows Wi-Fi 发现 | 在 Apple 设备中开启 Wi-Fi 同步后拔线，`ios.exe list --details` 返回目标手机且连接类型为 `Network`。 |
| Windows 无线读取应用 | `ios.exe apps --list --udid=目标设备` 返回 Bridge 的 Bundle ID 和版本。 |
| Windows 无线安装与回退 | 拔线安装同签名团队的新 build 或续签 IPA，核对版本和启动。再断开 Wi-Fi，验证提示插线并可通过同一按钮更新。覆盖 iOS 27 及更早的受支持版本、锁屏以及重启。 |
| Mac 签名自动化 | 使用未注册的测试 UDID，确认指定团队可注册设备、生成覆盖该设备的有效描述文件，并将已签 IPA 发布到 Cloud。 |

Apple 的 Windows 文档覆盖 Wi-Fi 同步。go-ios 在 Windows 的无线应用读取和安装需通过上述真机步骤。Wi-Fi 同步开关目前使用 Apple 设备的界面。
