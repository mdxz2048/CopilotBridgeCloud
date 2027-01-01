import SwiftUI
import PhotosUI
import VisionKit
import AVFoundation
import UniformTypeIdentifiers

@main
struct BridgeApp: App {
    var body: some Scene { WindowGroup { WorkspaceView() } }
}

struct SessionRow: Identifiable {
    let target: Target
    let thread: ThreadSummary
    var id: String { target.terminal.id + ":" + thread.id }
}

struct WorkspaceView: View {
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @AppStorage("pinnedSessions") private var pins = ""
    @AppStorage("preferredProject") private var preferredProject = ""
    @AppStorage("historyDevice") private var historyDevice = ""
    @State private var terminals: [Terminal] = []
    @State private var sessions: [SessionRow] = []
    @State private var target: Target?
    @State private var selectedThread: ThreadSummary?
    @State private var conversation: Conversation?
    @State private var models: [RemoteModel] = []
    @State private var model = ""
    @State private var effort = ""
    @State private var expandedProjects: Set<String> = []
    @State private var query = ""
    @State private var draft = ""
    @State private var pairingLink = ""
    @State private var verification: String?
    @State private var error = ""
    @State private var attachment: URL?
    @State private var photo: PhotosPickerItem?
    @State private var choosingPhoto = false
    @State private var loadingPhoto = false
    @State private var conversationError = ""
    @State private var cameraImage: UIImage?
    @State private var displayedImage: UIImage?
    @State private var progress: Double?
    @State private var busy = false
    @State private var transferring: Task<Void, Never>?
    @State private var sheet: Panel?
    @State private var importing = false
    @State private var sharedFile: ShareFile?
    @State private var count = 0
    @State private var update = ""
    @State private var connected = false
    @State private var loading = true
    @State private var checkingUpdate = false

    @State private var voice = AVSpeechSynthesizer()
    private let remote = Remote.live
    private enum Panel: String, Identifiable { case pair, scanner, projects, files, settings, camera, models
        var id: String { rawValue }
    }
    private struct ShareFile: Identifiable { let url: URL; var id: URL { url } }
    private let recentSessionLimit = 4
    private var historyTerminal: Terminal? {
        terminals.first { $0.id == historyDevice } ?? terminals.first(where: \.ready) ?? terminals.first
    }
    private var historyTargets: [Target] {
        guard let terminal = historyTerminal, terminal.ready else { return [] }
        return terminal.projects.map { Target(terminal: terminal, project: $0) }
    }
    private var historyTaskKey: String? {
        guard phase == .active, target == nil, let terminal = historyTerminal, terminal.ready else { return nil }
        return terminal.id
    }
    private var subtitle: String? {
        guard let target else { return nil }
        return "\(target.terminal.device) / \(target.project.name)"
    }
    private var threadKey: String { (target?.id ?? "") + ":" + (selectedThread?.id ?? "") }
    private var currentTerminal: Terminal? { terminals.first { $0.id == target?.terminal.id } }

    var body: some View {
        NavigationStack {
            Group {
                if let target { chat(target) }
                else if loading { ProgressView("正在连接") }
                else if connected { history }
                else { landing }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(uiColor: .systemBackground))
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if target != nil {
                        Button("会话", systemImage: "chevron.left") { select(nil) }.disabled(busy)
                    } else {
                        Button("配对", systemImage: "qrcode.viewfinder") { sheet = .pair }
                    }
                }
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 2) {
                        Text(target == nil ? "Bridge" : selectedThread?.title ?? "新会话")
                            .font(.headline).lineLimit(1)
                        if let subtitle { Text(subtitle)
                            .font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if let target, target.terminal.files == true {
                            Button("项目文件", systemImage: "folder") { sheet = .files }
                        }
                        if let selectedThread, let target {
                            let id: String = "\(target.terminal.id):\(selectedThread.id)"
                            Button(isPinned(id) ? "取消置顶" : "置顶", systemImage: "pin") { togglePin(id) }
                        }
                        Button("连接与更新", systemImage: "gearshape") { sheet = .settings }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .disabled(busy)
                }
            }
        }
        .tint(Color(uiColor: .label))
        .sheet(item: $sheet) { panel in
            panelView(panel)
        }
        .sheet(item: $sharedFile, onDismiss: { removeDownloadedFile() }) { file in
            ShareSheet(url: file.url)
        }
        .sheet(isPresented: Binding(get: { displayedImage != nil }, set: { if !$0 { displayedImage = nil } })) {
            if let displayedImage {
                NavigationStack {
                    Image(uiImage: displayedImage).resizable().scaledToFit().padding()
                        .toolbar { Button("完成") { self.displayedImage = nil } }
                }
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item]) { result in
            do {
                let url = try result.get()
                clearAttachment()
                attachment = url
            }
            catch { show(error) }
        }
        .photosPicker(isPresented: $choosingPhoto, selection: $photo,
                      matching: target?.terminal.files == true ? .any(of: [.images, .videos]) : .images,
                      preferredItemEncoding: .compatible)
        .onChange(of: photo) { _, item in
            loadPhoto(item)
        }
        .task(id: phase) {
            await pollWorkspace()
        }
        .task(id: historyTaskKey) {
            guard let device = historyTaskKey else { return }
            while !Task.isCancelled {
                await refreshHistory(for: device)
                try? await Task.sleep(for: .seconds(12))
            }
        }
        .task(id: threadKey + ":" + String(count) + ":" + String(phase == .active)) {
            await pollConversation()
        }
        .alert("Bridge", isPresented: Binding(get: { !error.isEmpty }, set: { if !$0 { error = "" } })) {
            Button("好") { error = "" }
        } message: { Text(error) }
    }

    @ViewBuilder
    private func panelView(_ panel: Panel) -> some View {
        switch panel {
        case .pair: pairingPanel
        case .scanner:
            if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                Scanner { value in sheet = nil; Task { await pair(value) } }
                    .ignoresSafeArea().overlay(alignment: .top) {
                        Text("对准电脑上的配对二维码").padding(12).background(.regularMaterial, in: Capsule()).padding(.top, 48)
                    }
            } else {
                ContentUnavailableView("相机不可用", systemImage: "qrcode.viewfinder",
                                       description: Text("回到配对页面粘贴二维码链接。"))
            }
        case .projects: projectsPanel
        case .files:
            if let target { ProjectBrowser(target: target) { path in
                sheet = nil
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(350))
                    startDownload(path, target)
                }
            } }
        case .settings: settingsPanel
        case .models: modelsPanel
        case .camera:
            Camera { image in
                if let image { clearAttachment(); cameraImage = image }
                sheet = nil
            }.ignoresSafeArea()
        }
    }

    private func loadPhoto(_ item: PhotosPickerItem?) {
        guard let item else { return }
        loadingPhoto = true
        Task {
            defer { if photo == item { photo = nil; loadingPhoto = false } }
            do {
                guard let data = try await item.loadTransferable(type: Data.self), photo == item else { return }
                if let image = UIImage(data: data) {
                    removeTemporaryAttachment()
                    attachment = nil
                    cameraImage = image
                } else {
                    guard (1...Remote.maxFileSize).contains(data.count) else {
                        throw RemoteFailure(code: 0, message: "请选择 100 MB 以内的非空视频。")
                    }
                    let ext = item.supportedContentTypes.first?.preferredFilenameExtension ?? "mov"
                    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + ext)
                    try data.write(to: url, options: .completeFileProtection)
                    removeTemporaryAttachment()
                    attachment = url
                    cameraImage = nil
                }
            } catch {
                if photo == item { show(error) }
            }
        }
    }

    private func pollWorkspace() async {
        guard phase == .active else { return }
        while !Task.isCancelled {
            await refreshWorkspace()
            try? await Task.sleep(for: .seconds(verification == nil ? 5 : 2))
        }
    }

    private func pollConversation() async {
        guard let target, phase == .active else { return }
        if target.terminal.composer == true && models.isEmpty {
            do {
                let choices: [RemoteModel] = try await remote.command(target, ["kind": "models"])
                try Task.checkCancellation()
                models = choices
            } catch { if !Task.isCancelled { show(error) } }
        }
        guard let thread = selectedThread else { return }
        while !Task.isCancelled {
            if currentTerminal?.ready == true {
                do {
                    let value: Conversation = try await remote.command(target, ["kind": "read", "threadId": thread.id])
                    try Task.checkCancellation()
                    conversation = value
                    conversationError = ""
                } catch {
                    if !Task.isCancelled { conversationError = error.localizedDescription }
                }
            }
            try? await Task.sleep(for: .milliseconds(conversation?.running == true ? 950 : 5000))
        }
    }

    private var landing: some View {
        VStack(alignment: .leading, spacing: 18) {
            Spacer()
            Group {
                if let url = Bundle.main.url(forResource: "bridge-mark", withExtension: "png"),
                   let mark = UIImage(contentsOfFile: url.path) {
                    Image(uiImage: mark).resizable().scaledToFit()
                }
            }.frame(width: 64, height: 64)
                .frame(width: 84, height: 84)
                .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 24))
                .accessibilityHidden(true)
            Text("连接你的电脑").font(.largeTitle.bold())
            Text("在电脑上打开 Copilot Bridge 的远程功能。扫码后核对确认码，就能在 iPhone 上继续项目会话。")
                .foregroundStyle(.secondary)
            if let verification {
                Text(verification).font(.system(.title, design: .monospaced).bold()).textSelection(.enabled)
                Label("等待电脑端确认", systemImage: "clock")
            }
            Button("开始配对", systemImage: "qrcode.viewfinder") { sheet = .pair }
                .buttonStyle(.borderedProminent).controlSize(.large)
            Spacer()
        }.frame(maxWidth: 480, alignment: .leading).padding(28)
    }

    private var history: some View {
        VStack(spacing: 8) {
            ScrollView(.horizontal) {
                HStack {
                    ForEach(terminals) { terminal in
                        chip(terminal.device, icon: terminal.online ? "desktopcomputer" : "moon",
                             selected: historyTerminal?.id == terminal.id) { historyDevice = terminal.id }
                    }
                }.padding(.horizontal, 16)
            }.scrollIndicators(.hidden)
            List {
                if let terminal = historyTerminal, !terminal.ready {
                    Section {
                        VStack(alignment: .leading, spacing: 7) {
                            Label(terminal.device, systemImage: "desktopcomputer")
                            Text(!terminal.online ? "电脑离线" : terminal.launch == "starting" ? "正在启动 Codex" : "等待 Codex 连接")
                                .font(.caption).foregroundStyle(.secondary)
                            if terminal.online, let launch = terminal.launch, launch != "starting" {
                                Button("启动 ChatGPT") { Task { await launchDesktop(terminal) } }
                            }
                        }
                    }
                }
                let groups = historyGroups
                ForEach(groups) { group in
                    projectHistory(group)
                }
                if groups.isEmpty, historyTerminal?.ready == true {
                    Text(query.isEmpty ? "这台电脑还没有已授权项目。" : "没有符合条件的会话。")
                        .foregroundStyle(.secondary)
                }
            }
            .id(historyTerminal?.id)
            .searchable(text: $query, prompt: "搜索会话")
            .refreshable {
                await refreshWorkspace()
                if let device = historyTaskKey { await refreshHistory(for: device) }
            }
            .safeAreaInset(edge: .bottom) {
                Button {
                    let projects = historyTargets
                    if projects.count == 1 { select(projects[0]) } else { sheet = .projects }
                } label: {
                    Label("新建会话", systemImage: "square.and.pencil")
                        .foregroundStyle(Color(uiColor: .systemBackground))
                        .frame(maxWidth: .infinity)
                }
                    .buttonStyle(.borderedProminent).controlSize(.large).disabled(historyTargets.isEmpty)
                    .padding(.horizontal, 20).padding(.vertical, 8).background(.regularMaterial)
            }
        }
    }

    private func projectHistory(_ group: ProjectHistory) -> some View {
        let expanded = expandedProjects.contains(group.id)
        let visibleCount = query.isEmpty && !expanded ? recentSessionLimit : group.sessions.count
        return Section {
            if group.sessions.isEmpty {
                Text("暂无会话").foregroundStyle(.secondary)
            }
            ForEach(group.sessions.prefix(visibleCount)) { row in
                Button { select(row.target, row.thread) } label: {
                    HStack(spacing: 12) {
                        Image(systemName: row.thread.running == true ? "waveform" : "bubble.left")
                            .foregroundStyle(.secondary)
                            .frame(width: 22)
                        Text(row.thread.title.isEmpty ? "未命名会话" : row.thread.title)
                            .foregroundStyle(.primary).lineLimit(1)
                        if isPinned(row.id) {
                            Spacer(minLength: 0)
                            Image(systemName: "pin.fill").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .padding(.leading, 10)
                    .padding(.vertical, 4)
                }.contextMenu {
                    Button(isPinned(row.id) ? "取消置顶" : "置顶", systemImage: "pin") { togglePin(row.id) }
                }
            }
            if query.isEmpty, group.sessions.count > recentSessionLimit {
                Button {
                    if expanded { expandedProjects.remove(group.id) } else { expandedProjects.insert(group.id) }
                } label: {
                    Label(expanded ? "收起" : "展开其他 \(group.sessions.count - recentSessionLimit) 个会话",
                          systemImage: expanded ? "chevron.up" : "chevron.down")
                        .font(.subheadline)
                        .padding(.leading, 10)
                }
            }
        } header: {
            Label(group.project.name, systemImage: "folder")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .textCase(nil)
        }
    }

    private func chat(_ target: Target) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 20) {
                    if selectedThread == nil {
                        VStack(alignment: .leading, spacing: 8) {
                            Label(target.project.name, systemImage: "folder").font(.title.bold())
                            Text("向电脑上的 Codex 发送任务").foregroundStyle(.secondary)
                        }.padding(.vertical, 32)
                    }
                    ForEach(conversation?.messages ?? []) { message in
                        messageView(message, target)
                    }
                    if !conversationError.isEmpty {
                        Label(conversationError, systemImage: "exclamationmark.circle")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    if conversation?.running == true { ProgressView("Codex 正在处理").font(.caption) }
                    Color.clear.frame(height: 1).id("end")
                }.padding(18)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: selectedThread?.id) { _, _ in proxy.scrollTo("end", anchor: .bottom) }
        }
        .safeAreaInset(edge: .bottom) { composer(target) }
    }

    private func messageView(_ message: Conversation.Message, _ target: Target) -> some View {
        let user = message.role == "user"
        return VStack(alignment: .leading, spacing: 10) {
            Text(user ? "你" : "Codex").font(.caption.bold()).foregroundStyle(.secondary)
            Text((try? AttributedString(markdown: message.text,
                options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(message.text))
                .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
            if let image = message.image, let payload = image.split(separator: ",", maxSplits: 1).last,
               let data = Data(base64Encoded: String(payload)), let preview = UIImage(data: data) {
                Button {
                    displayedImage = preview
                } label: {
                    Image(uiImage: preview).resizable().scaledToFit()
                        .frame(maxWidth: 132, maxHeight: 104)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                }.buttonStyle(.plain).accessibilityLabel("查看图片")

            }
            ForEach(message.files ?? [], id: \.self) { path in
                Button(URL(fileURLWithPath: path).lastPathComponent, systemImage: "arrow.down.circle") {
                    startDownload(path, target)
                }.disabled(busy)
            }
            if !user, !message.text.isEmpty {
                HStack {
                    Button("复制", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text }
                    Button("朗读", systemImage: "speaker.wave.2") {
                        if voice.isSpeaking { voice.stopSpeaking(at: .immediate) }
                        else { let phrase = AVSpeechUtterance(string: message.text); voice.speak(phrase) }
                    }
                }.labelStyle(.iconOnly).font(.callout).foregroundStyle(.secondary)
            }
        }
        .padding(user ? 14 : 0)
        .background(user ? Color(uiColor: .secondarySystemBackground) : .clear, in: RoundedRectangle(cornerRadius: 16))
    }

    private func composer(_ target: Target) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            if let progress {
                HStack {
                    ProgressView(value: progress)
                    Button("取消") { transferring?.cancel() }
                }
            }
            if loadingPhoto { ProgressView("正在读取相册…").font(.caption) }
            if attachment != nil || cameraImage != nil {
                HStack {
                    if let cameraImage {
                        Image(uiImage: cameraImage).resizable().scaledToFill()
                            .frame(width: 54, height: 54)
                            .clipShape(RoundedRectangle(cornerRadius: 9))
                            .accessibilityLabel("待发送图片预览")
                    }
                    Label(attachment?.lastPathComponent ?? "图片", systemImage: "paperclip").lineLimit(1)
                    Spacer()
                    Button("移除", systemImage: "xmark.circle") { clearAttachment() }.labelStyle(.iconOnly)
                }.font(.caption)
            }
            TextField("给 Codex 发消息", text: $draft, axis: .vertical).lineLimit(1...6)
                .accessibilityIdentifier("composer")
            HStack(spacing: 14) {
                if target.terminal.files == true || target.terminal.composer == true {
                    Menu {
                        if UIImagePickerController.isSourceTypeAvailable(.camera) {
                            Button("拍照", systemImage: "camera") { sheet = .camera }
                        }
                        Button("照片图库", systemImage: "photo") { choosingPhoto = true }
                        if target.terminal.files == true {
                            Button("从文件选取", systemImage: "doc") { importing = true }
                        }
                    } label: { Image(systemName: "paperclip").frame(minWidth: 32, minHeight: 35) }
                    .accessibilityLabel("添加附件").disabled(busy)
                }
                if target.terminal.composer == true {
                    Button {
                        sheet = .models
                    } label: {
                        Label(models.first { $0.id == model }?.name ?? "模型", systemImage: "slider.horizontal.3")
                            .font(.footnote.weight(.medium)).lineLimit(1)
                    }.disabled(busy)
                }
                Spacer()
                if conversation?.running == true {
                    Button("停止", systemImage: "stop.fill") { Task { await stop(target) } }
                        .buttonStyle(.bordered).disabled(busy)
                } else {
                    Button("发送", systemImage: "arrow.up") { startSend(target) }
                        .labelStyle(.iconOnly).buttonStyle(.borderedProminent).buttonBorderShape(.circle)
                        .disabled(busy || loadingPhoto || currentTerminal?.ready != true ||
                                  (draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && attachment == nil && cameraImage == nil))
                }
            }
        }
        .padding(14).background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 18))
        .padding(.horizontal, 14).padding(.bottom, 8).background(.regularMaterial)
    }

    private var pairingPanel: some View {
        NavigationStack {
            Form {
                if let verification {
                    Section("在电脑上核对确认码") {
                        Text(verification).font(.system(.title, design: .monospaced).bold())
                        Text("等待电脑授权项目").foregroundStyle(.secondary)
                    }
                }
                Section {
                    Button("扫描二维码", systemImage: "qrcode.viewfinder") {
                        Task {
                            if DataScannerViewController.isSupported,
                               await AVCaptureDevice.requestAccess(for: .video) {
                                sheet = .scanner
                            } else {
                                error = "相机不可用，可以粘贴配对链接。"
                            }
                        }
                    }
                    TextField("或粘贴配对链接", text: $pairingLink)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("连接") { let value = pairingLink; sheet = nil; Task { await pair(value) } }
                        .disabled(pairingLink.isEmpty)
                } footer: {
                    Text("打开电脑上 Copilot Bridge 的远程功能。扫码后在电脑上确认，并选择允许访问的项目。")
                }
            }.navigationTitle("配对电脑").toolbar { Button("完成") { sheet = nil } }
        }
        .presentationDetents([.medium, .large])
    }

    private var projectsPanel: some View {
        NavigationStack {
            List {
                if let terminal = historyTerminal {
                    Section(terminal.device) {
                        ForEach(historyTargets) { item in
                            Button {
                                sheet = nil
                                select(item)
                            } label: {
                                HStack {
                                    Label(item.project.name, systemImage: "folder")
                                    Spacer()
                                    if item.id == preferredProject { Image(systemName: "checkmark") }
                                }
                            }
                        }
                    }
                }
            }.navigationTitle("选择项目").toolbar { Button("取消") { sheet = nil } }
        }.presentationDetents([.medium, .large])
    }

    private var modelsPanel: some View {
        NavigationStack {
            Form {
                Picker("模型", selection: $model) {
                    Text("沿用电脑设置").tag("")
                    ForEach(models) { Text($0.name).tag($0.id) }
                }.onChange(of: model) { _, value in effort = models.first { $0.id == value }?.defaultEffort ?? "" }
                if let selected = models.first(where: { $0.id == model }), !selected.efforts.isEmpty {
                    Picker("思考深度", selection: $effort) {
                        ForEach(selected.efforts, id: \.self) { value in
                            Text(["none":"关闭", "minimal":"极低", "low":"低", "medium":"中", "high":"高", "xhigh":"极高"][value] ?? value).tag(value)
                        }
                    }.pickerStyle(.inline)
                }
            }.navigationTitle("模型与思考深度").toolbar { Button("完成") { sheet = nil } }
        }.presentationDetents([.medium, .large])
    }

    private var settingsPanel: some View {
        NavigationStack {
            Form {
                Section("配对电脑") {
                    ForEach(terminals) { terminal in
                        LabeledContent(terminal.device, value: terminal.ready ? "已就绪" : terminal.online ? "等待 Codex" : "离线")
                    }
                    Button("配对另一台电脑", systemImage: "qrcode.viewfinder") { sheet = .pair }
                }
                Section("应用更新") {
                    LabeledContent("当前版本", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")
                    if Bundle.main.object(forInfoDictionaryKey: "BridgeWindowsBeta") as? Bool == true {
                        Text("在 Windows Bridge 的「远程连接 → iOS 内测」中检查更新。首次通过 USB 安装。后续可在同一 Wi-Fi 下尝试更新，或插入 USB。")
                            .foregroundStyle(.secondary)
                    } else {
                        Button("检查更新", systemImage: "arrow.trianglehead.clockwise") { Task { await checkUpdate() } }
                            .disabled(checkingUpdate)
                        if !update.isEmpty { Text(update).foregroundStyle(.secondary) }
                        Button("在 SideStore 添加更新源", systemImage: "arrow.up.right.square") {
                            var link = URLComponents()
                            link.scheme = "sidestore"
                            link.host = "source"
                            link.queryItems = [.init(name: "url", value: Remote.updates.absoluteString)]
                            if let url = link.url {
                                openURL(url) { accepted in
                                    if !accepted { update = "请在 SideStore 的来源页添加更新源。"; UIPasteboard.general.url = Remote.updates }
                                }
                            }
                        }
                    }
                }
            }.navigationTitle("连接与更新").toolbar { Button("完成") { sheet = nil } }
        }
    }

    private func checkUpdate() async {
        struct Source: Decodable {
            struct App: Decodable {
                struct Version: Decodable { let version: String }
                let bundleIdentifier: String
                let versions: [Version]
            }
            let apps: [App]
        }
        checkingUpdate = true
        defer { checkingUpdate = false }
        do {
            let (data, response) = try await URLSession.shared.data(for: URLRequest(url: Remote.updates, cachePolicy: .reloadIgnoringLocalCacheData))
            guard (response as? HTTPURLResponse)?.statusCode == 200,
                  let newest = try JSONDecoder().decode(Source.self, from: data).apps.first(where: {
                      $0.bundleIdentifier == "com.copilotbridge.remote"
                  })?.versions.first?.version else { update = "暂时无法读取更新源。"; return }
            let installed = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
            update = newest.compare(installed, options: .numeric) == .orderedDescending
                ? "发现 \(newest)，请在 SideStore 中更新。" : "已是最新版本。"
        } catch { update = "更新检查失败，请稍后重试。" }
    }

    private func chip(_ label: String, icon: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(label, systemImage: icon).font(.subheadline.weight(.medium))
                .padding(.horizontal, 13).padding(.vertical, 9)
                .background(Color(uiColor: selected ? .tertiarySystemFill : .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 11))
                .foregroundStyle(selected ? .primary : .secondary)
        }.buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private struct ProjectHistory: Identifiable {
        let id: String
        let project: RemoteProject
        let sessions: [SessionRow]
    }

    private var historyGroups: [ProjectHistory] {
        guard let terminal = historyTerminal else { return [] }
        let deviceSessions = sessions.filter { $0.target.terminal.id == terminal.id }
        let byProject = Dictionary(grouping: deviceSessions, by: { $0.target.project.id })
        var projects = terminal.projects
        if !terminal.online {
            let knownIDs = Set(projects.map(\.id))
            projects += byProject.values.compactMap { $0.first?.target.project }.filter { !knownIDs.contains($0.id) }
        }

        return projects.compactMap { project -> ProjectHistory? in
            let rows = (byProject[project.id] ?? []).filter {
                query.isEmpty || project.name.localizedCaseInsensitiveContains(query)
                    || $0.thread.title.localizedCaseInsensitiveContains(query)
            }.sorted {
                let left = $0.thread.updatedAt ?? 0
                let right = $1.thread.updatedAt ?? 0
                return left == right ? $0.id < $1.id : left > right
            }
            guard query.isEmpty || !rows.isEmpty else { return nil }
            return ProjectHistory(id: Target(terminal: terminal, project: project).id, project: project, sessions: rows)
        }.sorted {
            let left = $0.sessions.first?.thread.updatedAt ?? 0
            let right = $1.sessions.first?.thread.updatedAt ?? 0
            return left == right ? $0.project.name.localizedStandardCompare($1.project.name) == .orderedAscending : left > right
        }
    }
    private func isPinned(_ id: String) -> Bool { pins.split(separator: ",").contains(Substring(id)) }
    private func togglePin(_ id: String) {
        var ids = pins.split(separator: ",").map(String.init)
        if let index = ids.firstIndex(of: id) { ids.remove(at: index) } else { ids.append(id) }
        pins = ids.suffix(300).joined(separator: ",")
    }
    private func pair(_ input: String) async {
        do {
            let code = try Remote.pairingCode(input)
            let reply: Pair = try await remote.request("/pair/claim", ["code": code])
            pairingLink = ""
            verification = reply.comparison
            if connected { sheet = .pair }
        } catch { show(error) }
    }
    private func refreshWorkspace() async {
        defer { if !Task.isCancelled { loading = false } }
        do {
            if verification != nil || !connected {
                let pairing: Pair = try await remote.request("/pair/status", [:])
                try Task.checkCancellation()
                if pairing.state == "WAITING" { verification = pairing.comparison }
                else {
                    if verification != nil, pairing.state == "EXPIRED" { error = "配对码已过期，请重新扫码。" }
                    verification = nil
                    if pairing.state == "DENIED" { error = "电脑拒绝了这次配对。" }
                }
            }
            let workspace: Workspace = try await remote.request("/workspace")
            try Task.checkCancellation()
            connected = true
            terminals = workspace.terminals
            sessions = sessions.filter { row in
                terminals.contains { $0.id == row.target.terminal.id && (!$0.online || $0.projects.contains(row.target.project)) }
            }
            if let target,
               !terminals.contains(where: { $0.id == target.terminal.id && (!$0.online || $0.projects.contains(target.project)) }) {
                transferring?.cancel()
                select(nil)
                error = "当前项目权限已变化。"
            }
        } catch let failure as RemoteFailure where failure.code == 401 {
            if connected { transferring?.cancel(); select(nil); sessions = []; terminals = []; connected = false }
        } catch {
            if !Task.isCancelled, loading { show(error) }
        }
    }
    private func refreshHistory(for device: String) async {
        for item in historyTargets where item.terminal.id == device {
            guard !Task.isCancelled, historyTaskKey == device else { return }
            do {
                let threads: [ThreadSummary] = try await remote.command(item, ["kind": "threads"])
                guard !Task.isCancelled, historyTaskKey == device,
                      historyTargets.contains(where: { $0.project == item.project }) else { continue }
                sessions.removeAll { $0.target.id == item.id }
                sessions += threads.map { SessionRow(target: item, thread: $0) }
            } catch {
                if (error as? RemoteFailure)?.code == 401 { await refreshWorkspace(); return }
            }
        }
    }
    private func select(_ item: Target?, _ thread: ThreadSummary? = nil) {
        voice.stopSpeaking(at: .immediate)
        target = item
        selectedThread = thread
        conversation = nil
        conversationError = ""
        draft = ""
        models = []
        model = ""
        effort = ""
        clearAttachment()
        if let item { preferredProject = item.id }
    }
    private func removeTemporaryAttachment() {
        if let attachment, attachment.deletingLastPathComponent() == FileManager.default.temporaryDirectory,
           UUID(uuidString: attachment.deletingPathExtension().lastPathComponent) != nil {
            try? FileManager.default.removeItem(at: attachment)
        }
    }
    private func clearAttachment() {
        removeTemporaryAttachment()
        attachment = nil
        photo = nil
        loadingPhoto = false
        cameraImage = nil
    }
    private func show(_ failure: Error) {
        if !(failure is CancellationError) && (failure as? URLError)?.code != .cancelled {
            error = failure.localizedDescription
        }
    }
    private func launchDesktop(_ terminal: Terminal) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let _: Remote.Acknowledgement = try await remote.command(terminal, nil, ["kind": "launch"])
            await refreshWorkspace()
        } catch { show(error) }
    }
    private func stop(_ target: Target) async {
        guard !busy, let thread = selectedThread else { return }
        busy = true
        defer { busy = false }
        do {
            let _: Remote.Acknowledgement = try await remote.command(target, ["kind": "stop", "threadId": thread.id])
            count += 1
        } catch { show(error) }
    }
    private func startSend(_ target: Target) {
        guard !busy else { return }
        busy = true
        transferring = Task {
            defer { busy = false; progress = nil; transferring = nil }
            do {
                var text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                if text.isEmpty { text = attachment.map { "请查看附件 " + $0.lastPathComponent } ?? "请查看图片。" }
                guard text.utf16.count <= 16000 else { throw RemoteFailure(code: 0, message: "消息不能超过 16,000 字符。") }
                var payload: [String: Any] = ["kind": "send", "text": text]
                if let id = selectedThread?.id { payload["threadId"] = id }
                if !model.isEmpty { payload["model"] = model }
                if !effort.isEmpty { payload["effort"] = effort }
                if let attachment {
                    progress = 0
                    payload["attachment"] = try await remote.upload(attachment, to: target) { progress = $0 }
                } else if let cameraImage {
                    let jpeg = try compatibleJPEG(cameraImage)
                    if target.terminal.composer == true {
                        payload["image"] = "data:image/jpeg;base64," + jpeg.base64EncodedString()
                    } else if target.terminal.files == true {
                        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".jpg")
                        try jpeg.write(to: url, options: .completeFileProtection)
                        defer { try? FileManager.default.removeItem(at: url) }
                        progress = 0
                        payload["attachment"] = try await remote.upload(url, to: target) { progress = $0 }
                    }
                }
                progress = nil
                try Task.checkCancellation()
                let result: ThreadSummary = try await remote.command(target, payload)
                try Task.checkCancellation()
                selectedThread = result
                let pending = Conversation.Message(id: UUID().uuidString, role: "user", text: text,
                    files: (payload["attachment"] as? String).map { [$0] }, image: payload["image"] as? String)
                conversation = Conversation(messages: (conversation?.messages ?? []) + [pending], running: true)
                draft = ""
                clearAttachment()
                count += 1
            } catch { show(error) }
        }
    }

    private func compatibleJPEG(_ image: UIImage) throws -> Data {
        for side in [1400.0, 1050.0, 760.0, 500.0] {
            let ratio = min(1, side / max(image.size.width, image.size.height))
            let size = CGSize(width: max(1, image.size.width * ratio), height: max(1, image.size.height * ratio))
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let resized = UIGraphicsImageRenderer(size: size, format: format).image { _ in
                image.draw(in: CGRect(origin: .zero, size: size))
            }
            if let data = resized.jpegData(compressionQuality: 0.72), data.count <= 350_000 { return data }
        }
        throw RemoteFailure(code: 0, message: "无法处理这张图片。")
    }

    @State private var downloadedDirectory: URL?
    private func startDownload(_ path: String, _ target: Target) {
        guard !busy else { return }
        busy = true
        progress = 0
        transferring = Task {
            defer { busy = false; progress = nil; transferring = nil }
            do {
                let url = try await remote.download(path, from: target) { progress = $0 }
                downloadedDirectory = url.deletingLastPathComponent()
                sharedFile = ShareFile(url: url)
            } catch { show(error) }
        }
    }
    private func removeDownloadedFile() {
        if let downloadedDirectory { try? FileManager.default.removeItem(at: downloadedDirectory) }
        downloadedDirectory = nil
    }
}
