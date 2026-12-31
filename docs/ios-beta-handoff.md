# Windows Bridge 内测安装与更新

[流程预演](ios-beta-preview.html) · [RoamRun 要求](https://github.com/mh-mobile/RoamRun/blob/main/Rust/roamrunctl/README.md) · [Apple 免费账号规则](https://developer.apple.com/support/compare-memberships/)

## 操作流程

1. 在 Windows x64 安装 Apple Devices，连接一台 iOS 17+ iPhone，解锁并信任。登录 Bridge，打开「远程连接 → iOS 内测 → 申请并安装」。Windows 提交 UDID 并在本地保存申请 ID。
2. 管理员按账号和设备审核，为每台手机指定一个固定 Team ID。在 Mac 的 Xcode 和钥匙串准备对应的有效设备描述文件及签名身份。免费 Personal Team 用于个人设备开发测试，每个团队最多登记 3 台，描述文件 7 天到期。不同账号独立管理。面向其他用户的注册设备分发使用具备 Ad Hoc 权限的团队。
3. 从提交起保持 USB 连接和 Bridge 运行，客户端每 30 秒检查一次，最多等待 30 分钟。等待结束或更换设备后，可手动点「USB 安装」。按 iOS 提示信任开发者、打开开发者模式并重启。打开 App，扫码授权电脑项目。
4. 无线更新需 iOS 27+、开发者模式、两端已登录 Tailscale、同 Wi-Fi IPv4 直连完成首次无线配对。选择正确的手机节点，手机在开发者模式中选择这台电脑并输入配对码。USB 信任和无线配对各做一次。原版 CLI 未回传无线 UDID，首次需要人工核对节点。配对密钥由 roamrunctl 保存在本机。
5. 点「无线更新」，或勾选自动更新。Bridge 运行并登录时每 15 分钟检查，旧签名剩余 48 小时内可安装同 build 且有效期更长的包。离线时下次重试。手机重启后需解锁一次并连 Wi-Fi。桌面展示上次安装命令结果。签名过期也能从电脑发起重新安装。仅撤销下载权限无法远程删除已安装应用。

## 后台绑定和排查

登录管理员页面，进入「iOS 内测」，搜索完整邮箱或设备尾号，核对两者后点「绑定」。已有有效签名包时会列出覆盖该设备的团队。确认后登录用户可获取匹配包。撤销会阻止后续下载。

点击「查日志」按账号筛选，按设备尾号和追踪号判断是哪次操作。Windows 开始、工具执行、申请、版本匹配、下载、校验、安装结果等事件会入队，登录原账号时自动补传，服务端按事件 ID 去重。错误码 USB_TRUST、LOCKED、NETWORK_DIRECT、SIGNATURE、CHECKSUM 分别对应设备信任、锁屏、直连、签名和摘要校验。手机端实际打开情况需另行核实。管理员审批和发布在服务器记录，Mac 的 sign --publish 尝试回传签名开始、完成或错误类型。配对码、私钥、密码和原始命令输出不进入事件表。

## 构建和发布

Cloud 从本仓库运行 `pnpm --filter @bridge/db migrate` 后发布 API。Windows 从相邻 copilot-bridge-app 运行 `npm run package:installer`，prepare:runtime 下载并核验 go-ios v1.3.2、roamrunctl v0.15.0。开发环境可单独运行 `node scripts/prepare-ios.mjs`。

在 Mac 上设置 BRIDGE_API 为 Cloud HTTPS 源站、BRIDGE_ADMIN_TOKEN 为管理员的短期访问令牌。下列命令从 Cloud 仓库根目录运行，申请 ID 和团队 ID 使用实际值。list 仅供管理员本机查看，含完整 UDID。

```sh
python3 ios/beta.py list
python3 ios/beta.py decide "$APPLICATION_ID" "$TEAM_ID"
bash ios/package-ios.sh device
python3 ios/beta.py sign "$PROFILE_A" "$PROFILE_B" --publish
```

PROFILE_A、PROFILE_B 是各团队的 .mobileprovision 文件路径，可传一份或多份。省略 --publish 时仅写入 ios/build/beta。撤销使用 `python3 ios/beta.py decide "$APPLICATION_ID" revoke`。Apple 登录、设备注册和获取新描述文件仍由管理员在 Xcode 完成。更换签名团队或 Bundle ID 可能影响覆盖安装，桌面端会阻止跨身份更新。每次新版递增 ios/project.yml 的 CURRENT_PROJECT_VERSION，签名刷新可复用原构建。Bundle ID 支持 com.copilotbridge.remote 或其下一级团队专用后缀。

管理员脚本验证签名并上传。同一版本可有多个产物，Cloud 信任管理员上报的描述文件元数据，按团队、UDID、有效期和 build 筛选。首版随鉴权 API 传输，数据库保存 Base64 包，单包上限约 18 MiB。需要另行管理历史产物保留期。公开网站的原有 IPA 与更新源不参与此流程。

## 验收

已在本机完成 iOS 构建、单团队签名、codesign 验证、独立 PostgreSQL 迁移与鉴权下载测试。Windows 桌面端通过编译与模拟工具测试。验收时仍需用 Windows 真机覆盖以下场景。

- 首次未信任的手机，确认 Apple Devices 驱动与 go-ios USB 安装是否要求额外开发组件。验证 App 能打开、项目授权正常。
- 两个团队分别签同一 build，核实两台手机拿到的文件摘要、签名团队与描述文件。交叉撤销一台，确认另一台仍可更新。
- 配对后拔线，覆盖更新并验证会话。测试离线、重新连接、锁屏、重启、重签、满七天失效和恢复安装。确认选择错误的节点时阻止安装或改用 USB 核对。
