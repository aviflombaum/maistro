#if canImport(Sparkle)
import Sparkle
#endif
import Cocoa
import ServiceManagement
import WebKit

/// Transparent native drag handle placed in the top traffic-light inset strip
/// so dragging moves the frameless window and double-clicking zooms it.
private final class TitlebarDragView: NSView {
    override var mouseDownCanMoveWindow: Bool { true }

    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 {
            window?.zoom(nil)
            return
        }
        window?.performDrag(with: event)
    }
}

@main
final class MaistroAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var statusItem: NSStatusItem?
    private var statusMenu: NSMenu!
    private var statusSummaryMenuItem: NSMenuItem!
    private var launchAtLoginMenuItem: NSMenuItem?
    private var titleObservation: NSKeyValueObservation?
    private var pendingURL: URL?
    private var pendingOpenInBackground = false
    private var lastTargetURL: URL
    private var retryTimer: Timer?
    private var isShowingOfflinePage = false
    private var pendingCount: Int = 0

    private let baseURL: URL
    private let allowedHosts: Set<String>

    override init() {
        let env = ProcessInfo.processInfo.environment
        struct Config: Decodable { let port: Int? }
        let configURL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".config/maistro/config.json")
        let config = (try? Data(contentsOf: configURL)).flatMap { try? JSONDecoder().decode(Config.self, from: $0) }
        let port = [env["MAISTRO_PORT"].flatMap(Int.init), config?.port]
            .compactMap { $0 }.first { (1...65535).contains($0) } ?? 4747
        let rawBase = env["MAISTRO_URL"] ?? "http://127.0.0.1:\(port)/"
        let parsedBase = URL(string: rawBase) ?? URL(string: "http://127.0.0.1:4747/")!
        self.baseURL = parsedBase
        self.lastTargetURL = parsedBase

        var hosts: Set<String> = ["127.0.0.1", "localhost"]
        if let h = parsedBase.host {
            hosts.insert(h)
        }
        self.allowedHosts = hosts
        super.init()
    }

    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let delegate = MaistroAppDelegate()
        app.delegate = delegate
        // The delegate is weakly referenced while asynchronous setup runs.
        withExtendedLifetime(delegate) { app.run() }
    }

    // MARK: - App Lifecycle

    private func isLaunchedAsLoginItem() -> Bool {
        guard let event = NSAppleEventManager.shared().currentAppleEvent else { return false }
        guard event.eventID == kAEOpenApplication else { return false }
        return event.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
    }

    private var bundledCLI: URL {
        Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/maistro-cli")
    }
    private var setupInProgress = false
    private var quitAfterSetup = false
    private var focusAfterSetup = false

    #if canImport(Sparkle)
    private var updaterController: SPUStandardUpdaterController?
    private var pendingInstallation = false
    private var preparingUpdate = false
    private var serviceStopped = false
    #endif

    /// Drain output on a worker thread. Waiting for exit before reading can fill the pipe.
    private func runCLI(_ arguments: [String], completion: @escaping (String?) -> Void) {
        let cli = bundledCLI
        DispatchQueue.global(qos: .userInitiated).async {
            let process = Process()
            let output = Pipe()
            process.executableURL = cli
            process.arguments = arguments
            process.standardInput = FileHandle.nullDevice
            process.standardError = output
            process.standardOutput = output
            let failure: String?
            do {
                try process.run()
                let data = output.fileHandleForReading.readDataToEndOfFile()
                process.waitUntilExit()
                let details = String(String(decoding: data, as: UTF8.self).suffix(1800))
                failure = process.terminationStatus == 0 ? nil :
                    (details.isEmpty ? "maistro exited with status \(process.terminationStatus)." : details)
            } catch {
                failure = error.localizedDescription
            }
            RunLoop.main.perform(inModes: [.default, .modalPanel]) { completion(failure) }
        }
    }

    private let setupArguments = ["setup", "--omakase", "--no-open", "--no-starter-skills"]

    private func startPackagedApp(inBackground: Bool) {
        let files = FileManager.default
        let home = files.homeDirectoryForCurrentUser
        let app = Bundle.main.bundleURL.resolvingSymlinksInPath()
        let folder = app.deletingLastPathComponent().path
        guard ["/Applications", home.appendingPathComponent("Applications").path].contains(folder),
              files.isWritableFile(atPath: app.path) else {
            let alert = NSAlert()
            NSApp.activate(ignoringOtherApps: true)
            alert.messageText = "Move mAIstro to Applications"
            alert.informativeText = "Copy the app to Applications or ~/Applications, then open that writable copy to finish setup."
            alert.runModal()
            NSApp.terminate(nil)
            return
        }

        let agent = home.appendingPathComponent("Library/LaunchAgents/dev.maistro.daemon.plist")
        var arguments = setupArguments
        let installed = files.fileExists(atPath: agent.path)
        let plist = try? Data(contentsOf: agent)
        let job = plist.flatMap { try? PropertyListSerialization.propertyList(from: $0, format: nil) as? [String: Any] }
        let executable = (job?["ProgramArguments"] as? [String])?.first
        if executable != app.appendingPathComponent("Contents/MacOS/maistro-daemon").path {
            let alert = NSAlert()
            NSApp.activate(ignoringOtherApps: true)
            alert.messageText = installed ? "Switch to the bundled mAIstro service?" : "Set up mAIstro?"
            let service = installed
                ? "Replace the existing background service and keep your inbox and settings."
                : "Run the inbox service in the background when you sign in."
            alert.informativeText = service + "\n\nSetup also links the maistro command and adds the core skill to your agent folders. Include ~/.local/bin in your PATH unless Homebrew manages the command."
            alert.addButton(withTitle: installed ? "Switch Service" : "Set Up")
            alert.addButton(withTitle: "Cancel")
            guard alert.runModal() == .alertFirstButtonReturn else {
                NSApp.terminate(nil)
                return
            }
            if installed { arguments.append("--migrate") }
        }
        setupInProgress = true
        runCLI(arguments) { [weak self] failure in
            guard let self else { return }
            self.setupInProgress = false
            if self.quitAfterSetup {
                NSApp.reply(toApplicationShouldTerminate: true)
                return
            }
            if let failure {
                let alert = NSAlert()
                NSApp.activate(ignoringOtherApps: true)
                alert.messageText = "Couldn’t start the mAIstro service"
                alert.informativeText = failure
                alert.addButton(withTitle: "Retry")
                alert.addButton(withTitle: "Quit")
                if alert.runModal() == .alertFirstButtonReturn {
                    self.startPackagedApp(inBackground: inBackground)
                } else {
                    NSApp.terminate(nil)
                }
                return
            }
            #if canImport(Sparkle)
            self.updaterController = SPUStandardUpdaterController(
                startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil
            )
            #endif
            self.finishLaunching(inBackground: inBackground)
        }
    }

    private func addUpdateMenu(to menu: NSMenu) {
        #if canImport(Sparkle)
        guard let controller = updaterController else { return }
        menu.addItem(withTitle: "Check for Updates…",
                     action: #selector(SPUStandardUpdaterController.checkForUpdates(_:)),
                     keyEquivalent: "").target = controller
        #endif
    }

    // Sparkle can retry termination after a cancellation. Recheck the daemon
    // each time so a job that started during download also blocks installation.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if setupInProgress {
            quitAfterSetup = true
            return .terminateLater
        }
        #if canImport(Sparkle)
        if pendingInstallation {
            guard !preparingUpdate else { return .terminateLater }
            preparingUpdate = true
            runCLI(["prepare-update"]) { [weak self] failure in
                guard let self else { return }
                self.preparingUpdate = false
                self.serviceStopped = failure == nil
                if let failure {
                    let alert = NSAlert()
                    alert.messageText = "Update postponed"
                    alert.informativeText = failure + "\n\nQuit mAIstro to retry once work has finished."
                    alert.runModal()
                }
                sender.reply(toApplicationShouldTerminate: self.pendingInstallation && self.serviceStopped)
                if !self.pendingInstallation { self.restoreServiceIfNeeded() }
            }
            return .terminateLater
        }
        #endif
        return .terminateNow
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let startInBackground =
            CommandLine.arguments.contains("--background") ||
            isLaunchedAsLoginItem() ||
            pendingOpenInBackground

        // Support passing a URL directly via CLI args (e.g. `open -a mAIstro --args http://127.0.0.1:4747/w/foo`)
        for arg in CommandLine.arguments.dropFirst() where arg != "--background" {
            if let resolved = resolveIncomingURL(from: arg) {
                pendingURL = resolved
                break
            }
        }

        if FileManager.default.isExecutableFile(atPath: bundledCLI.path) {
            startPackagedApp(inBackground: startInBackground)
        } else {
            finishLaunching(inBackground: startInBackground)
        }
    }

    private func finishLaunching(inBackground: Bool) {
        buildMainMenu()
        buildStatusItem()
        buildWindow()
        let initialURL = pendingURL ?? baseURL
        pendingURL = nil
        pendingOpenInBackground = false
        navigate(to: initialURL)

        if !inBackground || focusAfterSetup {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showAndFocusWindow()
        return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard let first = urls.first else {
            showAndFocusWindow()
            return
        }
        let isBackground = isBackgroundDeepLink(first)
        guard let target = resolveIncomingURL(from: first) else {
            if !isBackground {
                showAndFocusWindow()
            }
            return
        }
        if webView != nil {
            navigate(to: target)
            if !isBackground {
                showAndFocusWindow()
            }
        } else {
            pendingURL = target
            pendingOpenInBackground = isBackground
            if !isBackground { focusAfterSetup = true }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        retryTimer?.invalidate()
        titleObservation?.invalidate()
    }

    // MARK: - Menu Bar Status Item

    private func buildStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem = item

        if let button = item.button {
            if let img = NSImage(systemSymbolName: "wand.and.stars", accessibilityDescription: "mAIstro") {
                img.isTemplate = true
                button.image = img
                button.imagePosition = .imageLeading
            } else {
                button.title = "mAIstro"
            }
            button.toolTip = "mAIstro — Click to toggle window, Right-click for menu"
            button.target = self
            button.action = #selector(statusItemClicked(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }

        let menu = NSMenu()
        let summaryItem = NSMenuItem(title: "mAIstro · Inbox Zero", action: nil, keyEquivalent: "")
        summaryItem.isEnabled = false
        statusSummaryMenuItem = summaryItem
        menu.addItem(summaryItem)
        menu.addItem(.separator())

        menu.addItem(withTitle: "Show / Focus mAIstro", action: #selector(menuShowWindow(_:)), keyEquivalent: "")
        menu.addItem(.separator())

        let inboxItem = menu.addItem(withTitle: "Inbox", action: #selector(menuJumpToPath(_:)), keyEquivalent: "")
        inboxItem.representedObject = "/inbox"
        let inProgressItem = menu.addItem(withTitle: "In Progress", action: #selector(menuJumpToPath(_:)), keyEquivalent: "")
        inProgressItem.representedObject = "/in-progress"
        let reviewItem = menu.addItem(withTitle: "To Review", action: #selector(menuJumpToPath(_:)), keyEquivalent: "")
        reviewItem.representedObject = "/review"
        let decisionsItem = menu.addItem(withTitle: "Decisions", action: #selector(menuJumpToPath(_:)), keyEquivalent: "")
        decisionsItem.representedObject = "/decisions"

        menu.addItem(.separator())
        menu.addItem(withTitle: "Settings…", action: #selector(openSettings(_:)), keyEquivalent: ",")
        menu.addItem(withTitle: "Reload UI", action: #selector(reloadPage(_:)), keyEquivalent: "r")
        menu.addItem(withTitle: "Open in Default Browser", action: #selector(openInBrowser(_:)), keyEquivalent: "")
        let loginItem = NSMenuItem(
            title: "Launch at Login (Menu Bar)",
            action: #selector(toggleLaunchAtLogin(_:)),
            keyEquivalent: ""
        )
        loginItem.target = self
        launchAtLoginMenuItem = loginItem
        menu.addItem(loginItem)
        addUpdateMenu(to: menu)
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit mAIstro", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        statusMenu = menu
        refreshLaunchAtLoginMenuState()
        updateStatusItemBadge()
    }

    private func refreshLaunchAtLoginMenuState() {
        let enabled = SMAppService.mainApp.status == .enabled
        launchAtLoginMenuItem?.state = enabled ? .on : .off
    }

    @objc private func toggleLaunchAtLogin(_ sender: NSMenuItem) {
        do {
            if SMAppService.mainApp.status == .enabled {
                try SMAppService.mainApp.unregister()
            } else {
                try SMAppService.mainApp.register()
            }
        } catch {
            let alert = NSAlert()
            alert.messageText = "Could not update Launch at Login"
            alert.informativeText = error.localizedDescription
            alert.alertStyle = .warning
            alert.runModal()
        }
        refreshLaunchAtLoginMenuState()
    }

    @objc private func statusItemClicked(_ sender: NSStatusBarButton) {
        let event = NSApp.currentEvent
        let isRightClick = event?.type == .rightMouseUp
            || (event?.modifierFlags.contains(.control) == true)
            || (event?.modifierFlags.contains(.option) == true)

        if isRightClick {
            refreshLaunchAtLoginMenuState()
            if let item = statusItem {
                item.menu = statusMenu
                item.button?.performClick(nil)
                item.menu = nil
            }
            return
        }

        // Left-click toggles the window: hide if currently frontmost, otherwise show & focus
        if window.isVisible && NSApp.isActive && window.isKeyWindow {
            window.orderOut(nil)
        } else {
            showAndFocusWindow()
        }
    }

    @objc private func menuShowWindow(_ sender: Any?) {
        showAndFocusWindow()
    }

    @objc private func menuJumpToPath(_ sender: NSMenuItem) {
        guard let path = sender.representedObject as? String else { return }
        var comps = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        comps?.path = path
        if let target = comps?.url {
            navigate(to: target)
        }
        showAndFocusWindow()
    }

    private func updateStatusItemBadge() {
        if let button = statusItem?.button {
            if pendingCount > 0 {
                button.title = " \(pendingCount)"
                button.font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .semibold)
            } else {
                button.title = ""
            }
        }
        statusSummaryMenuItem?.title = pendingCount > 0
            ? "mAIstro · \(pendingCount) pending in Inbox"
            : "mAIstro · Inbox Zero"
    }

    // MARK: - Window & WebView Setup

    private func buildWindow() {
        let initialRect = NSRect(x: 0, y: 0, width: 1360, height: 860)
        window = NSWindow(
            contentRect: initialRect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "mAIstro"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 820, height: 560)
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.fullScreenPrimary]
        window.tabbingMode = .disallowed
        window.backgroundColor = NSColor(calibratedRed: 0.06, green: 0.07, blue: 0.09, alpha: 1.0)

        if !window.setFrameUsingName("MaistroMainWindow") {
            window.center()
        }
        window.setFrameAutosaveName("MaistroMainWindow")

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        // Inject native shell marker + theme observer + top-bar drag support
        let bridgeScript = WKUserScript(
            source: """
            (() => {
              const root = document.documentElement;
              root.dataset.maistroNative = "1";

              const postTheme = () => {
                try {
                  const isDark = root.classList.contains("dark");
                  const bg = document.body ? getComputedStyle(document.body).backgroundColor : "";
                  window.webkit?.messageHandlers?.maistroTheme?.postMessage({ dark: isDark, bg });
                } catch {}
              };

              if (document.readyState === "loading") {
                document.addEventListener("DOMContentLoaded", postTheme, { once: true });
              } else {
                postTheme();
              }

              new MutationObserver(postTheme).observe(root, { attributes: true, attributeFilter: ["class"] });

              // Allow dragging the frameless window from empty top-strip space (top 36px, non-interactive targets)
              document.addEventListener("mousedown", (e) => {
                if (e.button !== 0 || e.clientY > 36) return;
                const el = e.target;
                if (!(el instanceof Element)) return;
                if (el.closest("a, button, input, textarea, select, [role='button'], [contenteditable='true']")) return;
                try {
                  window.webkit?.messageHandlers?.maistroDrag?.postMessage({ clicks: e.detail });
                } catch {}
              }, true);
            })();
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(bridgeScript)
        config.userContentController.add(self, name: "maistroTheme")
        config.userContentController.add(self, name: "maistroDrag")
        config.userContentController.add(self, name: "maistroNative")
        #if canImport(Sparkle)
        // The inbox shows its Check for Updates button only when this handler exists.
        if updaterController != nil {
            config.userContentController.add(self, name: "maistroUpdate")
        }
        #endif

        let container = NSView(frame: initialRect)
        container.autoresizingMask = [.width, .height]

        webView = WKWebView(frame: container.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.setValue(false, forKey: "drawsBackground")
        webView.isInspectable = true
        container.addSubview(webView)

        // Dedicated native drag strip across the sidebar's top traffic-light bar
        let dragBar = TitlebarDragView(frame: NSRect(x: 76, y: initialRect.height - 34, width: 156, height: 34))
        dragBar.autoresizingMask = [.minYMargin]
        container.addSubview(dragBar)

        // Mirror document.title to window title + native macOS Dock badge + menu bar count
        titleObservation = webView.observe(\.title, options: [.new]) { [weak self] view, _ in
            DispatchQueue.main.async {
                self?.syncTitleAndBadge(view.title)
            }
        }

        window.contentView = container
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        // Hide window instead of destroying WebView so WebSocket, Dock badge, and menu bar count stay live.
        sender.orderOut(nil)
        return false
    }

    private func showAndFocusWindow() {
        guard window != nil else { focusAfterSetup = true; return }
        if window.isMiniaturized {
            window.deminiaturize(nil)
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "maistroTheme", let body = message.body as? [String: Any] {
            let isDark = (body["dark"] as? Bool) ?? true
            window.appearance = NSAppearance(named: isDark ? .darkAqua : .aqua)
            if let bgStr = body["bg"] as? String, let parsed = parseCSSColor(bgStr) {
                window.backgroundColor = parsed
            } else {
                window.backgroundColor = isDark
                    ? NSColor(calibratedRed: 0.06, green: 0.07, blue: 0.09, alpha: 1.0)
                    : NSColor(calibratedRed: 0.98, green: 0.98, blue: 0.99, alpha: 1.0)
            }
            return
        }

        #if canImport(Sparkle)
        if message.name == "maistroUpdate" {
            if message.frameInfo.isMainFrame { updaterController?.checkForUpdates(nil) }
            return
        }
        #endif

        if message.name == "maistroNative", message.frameInfo.isMainFrame, let body = message.body as? [String: Any] {
            let action = body["action"] as? String
            if action == "setLaunchAtLogin", let enabled = body["enabled"] as? Bool {
                do {
                    if enabled {
                        if SMAppService.mainApp.status != .enabled {
                            try SMAppService.mainApp.register()
                        }
                    } else {
                        if SMAppService.mainApp.status == .enabled {
                            try SMAppService.mainApp.unregister()
                        }
                    }
                } catch {
                    // Best-effort; push actual state back below
                }
                refreshLaunchAtLoginMenuState()
            }
            pushNativeStateToWebView()
            return
        }

        if message.name == "maistroDrag" {
            if let body = message.body as? [String: Any], (body["clicks"] as? Int) == 2 {
                window.zoom(nil)
            } else if let event = NSApp.currentEvent {
                window.performDrag(with: event)
            }
        }
    }

    private func parseCSSColor(_ css: String) -> NSColor? {
        let trimmed = css.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("rgb") else { return nil }
        let nums = trimmed
            .components(separatedBy: CharacterSet(charactersIn: "rgba(), "))
            .compactMap { Double($0) }
        guard nums.count >= 3 else { return nil }
        let alpha = nums.count >= 4 ? nums[3] : 1.0
        return NSColor(
            srgbRed: CGFloat(nums[0] / 255.0),
            green: CGFloat(nums[1] / 255.0),
            blue: CGFloat(nums[2] / 255.0),
            alpha: CGFloat(alpha)
        )
    }

    // MARK: - Navigation & Deep Linking

    private func isBackgroundDeepLink(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "maistro",
              let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return false
        }
        return comps.queryItems?.contains(where: { $0.name == "bg" && ($0.value == "1" || $0.value == "true") }) == true
    }

    private func resolveIncomingURL(from raw: String) -> URL? {
        guard let url = URL(string: raw) else { return nil }
        return resolveIncomingURL(from: url)
    }

    private func matchesBaseOrigin(_ url: URL) -> Bool {
        guard let host = url.host, allowedHosts.contains(host) else { return false }
        let incomingPort = url.port ?? (url.scheme?.lowercased() == "https" ? 443 : 80)
        let expectedPort = baseURL.port ?? (baseURL.scheme?.lowercased() == "https" ? 443 : 80)
        return incomingPort == expectedPort
    }

    private func rewriteOntoBase(_ url: URL) -> URL {
        var target = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        target?.path = url.path.isEmpty ? "/" : url.path
        target?.query = url.query
        target?.fragment = url.fragment
        return target?.url ?? baseURL
    }

    private func resolveIncomingURL(from url: URL) -> URL? {
        guard let scheme = url.scheme?.lowercased() else { return nil }

        if scheme == "http" || scheme == "https" {
            guard let host = url.host, allowedHosts.contains(host) else { return nil }
            return matchesBaseOrigin(url) ? url : rewriteOntoBase(url)
        }

        if scheme == "maistro" {
            if let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
               let encoded = comps.queryItems?.first(where: { $0.name == "url" })?.value,
               let inner = URL(string: encoded),
               let innerHost = inner.host,
               allowedHosts.contains(innerHost) {
                // Ignore ephemeral test-daemon deep links targeting a different port so they never strand the live app
                if !matchesBaseOrigin(inner) {
                    return nil
                }
                return inner
            }

            var path = url.path
            if let host = url.host, !host.isEmpty, host != "open" {
                path = "/\(host)\(path)"
            }
            if path.isEmpty { path = "/" }
            var target = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
            target?.path = path
            target?.query = url.query
            target?.fragment = url.fragment
            return target?.url ?? baseURL
        }

        return nil
    }

    private func navigate(to url: URL) {
        retryTimer?.invalidate()
        retryTimer = nil

        if !isShowingOfflinePage,
           let current = webView?.url,
           matchesBaseOrigin(current),
           matchesBaseOrigin(url) {
            lastTargetURL = url
            var rel = url.path.isEmpty ? "/" : url.path
            if let q = url.query, !q.isEmpty { rel += "?\(q)" }
            if let f = url.fragment, !f.isEmpty { rel += "#\(f)" }
            if let encoded = try? JSONEncoder().encode(rel),
               let jsonLiteral = String(data: encoded, encoding: .utf8) {
                let js = "if (window.location.pathname + window.location.search + window.location.hash !== \(jsonLiteral)) { window.history.pushState({}, '', \(jsonLiteral)); window.dispatchEvent(new PopStateEvent('popstate')); }"
                webView.evaluateJavaScript(js, completionHandler: nil)
                return
            }
        }

        isShowingOfflinePage = false
        lastTargetURL = url
        webView.load(URLRequest(url: url))
    }

    private func isLocalURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        if scheme == "about" || scheme == "data" || scheme == "blob" {
            return true
        }
        if scheme == "http" || scheme == "https" {
            if let host = url.host, allowedHosts.contains(host) {
                return true
            }
        }
        return false
    }

    private func syncTitleAndBadge(_ rawTitle: String?) {
        let title = (rawTitle ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        window.title = title.isEmpty ? "mAIstro" : title

        // Parse leading "(N) " pending count set by ui/app.tsx
        if title.hasPrefix("("),
           let closeIdx = title.firstIndex(of: ")"),
           closeIdx > title.index(after: title.startIndex) {
            let countStr = String(title[title.index(after: title.startIndex)..<closeIdx])
            if let n = Int(countStr), n > 0 {
                pendingCount = n
                NSApp.dockTile.badgeLabel = countStr
                updateStatusItemBadge()
                return
            }
        }
        pendingCount = 0
        NSApp.dockTile.badgeLabel = nil
        updateStatusItemBadge()
    }

    // MARK: - WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }

        if url.scheme == "maistro-recovery" {
            decisionHandler(.cancel)
            guard isShowingOfflinePage, navigationAction.navigationType == .linkActivated else { return }
            if url.host == "doctor" {
                let port = baseURL.port ?? 4747
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString("MAISTRO_PORT=\(port) maistro doctor --strict", forType: .string)
            } else if url.host == "log" {
                let home = FileManager.default.homeDirectoryForCurrentUser
                let plist = home.appendingPathComponent("Library/LaunchAgents/dev.maistro.daemon.plist")
                let installedPath = NSDictionary(contentsOf: plist)?["StandardErrorPath"] as? String
                let state = ProcessInfo.processInfo.environment["MAISTRO_STATE_DIR"] ?? home.appendingPathComponent(".local/state/maistro").path
                let log = URL(fileURLWithPath: installedPath ?? "\(state)/daemon.log")
                if FileManager.default.fileExists(atPath: log.path) {
                    NSWorkspace.shared.activateFileViewerSelecting([log])
                } else {
                    let alert = NSAlert()
                    alert.messageText = "No daemon log found"
                    alert.informativeText = log.path
                    alert.beginSheetModal(for: window)
                }
            }
            return
        }
        if isLocalURL(url) {
            decisionHandler(.allow)
            return
        }

        if url.scheme == "http" || url.scheme == "https" || url.scheme == "mailto" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }

        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let url = webView.url, isLocalURL(url), url.scheme?.hasPrefix("http") == true {
            isShowingOfflinePage = false
            retryTimer?.invalidate()
            retryTimer = nil
            lastTargetURL = url
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let nsErr = error as NSError
        if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled {
            return
        }
        showOfflineScreenAndRetry()
    }

    private func showOfflineScreenAndRetry() {
        if !isShowingOfflinePage {
            isShowingOfflinePage = true
            let escapedURL = lastTargetURL.absoluteString
                .replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;")
                .replacingOccurrences(of: ">", with: "&gt;")
            let html = """
            <!doctype html>
            <html>
            <head>
              <meta charset="utf-8" />
              <style>
                :root { color-scheme: dark; }
                body {
                  margin: 0; height: 100vh; display: flex; align-items: center; justify-content: center;
                  background: #0f1117; color: #e2e8f0;
                  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
                }
                .card { text-align: center; max-width: 360px; padding: 28px; }
                h1 { font-size: 16px; font-weight: 600; margin: 0 0 8px; }
                p { font-size: 13px; color: #94a3b8; margin: 0; line-height: 1.5; }
                a { color: #a5b4fc; }
                code { font-size: 12px; color: #818cf8; }
              </style>
            </head>
            <body>
              <div class="card">
                <h1>Connecting to mAIstro daemon…</h1>
                <p>Waiting for <code>\(escapedURL)</code> to respond. Retrying automatically.</p>
                <p style="margin-top:16px"><a href="maistro-recovery://doctor">Copy diagnostic command</a> · <a href="maistro-recovery://log">Reveal daemon log</a></p>
              </div>
            </body>
            </html>
            """
            webView.loadHTMLString(html, baseURL: nil)
        }

        retryTimer?.invalidate()
        retryTimer = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in
            guard let self = self else { return }
            self.webView.load(URLRequest(url: self.lastTargetURL))
        }
    }

    // MARK: - WKUIDelegate

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            if isLocalURL(url) {
                webView.load(navigationAction.request)
            } else {
                NSWorkspace.shared.open(url)
            }
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "mAIstro"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.runModal()
        completionHandler()
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "mAIstro"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "mAIstro"
        alert.informativeText = prompt
        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        input.stringValue = defaultText ?? ""
        alert.accessoryView = input
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        if alert.runModal() == .alertFirstButtonReturn {
            completionHandler(input.stringValue)
        } else {
            completionHandler(nil)
        }
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    // MARK: - Menu Actions

    @objc private func reloadPage(_ sender: Any?) {
        if isShowingOfflinePage {
            navigate(to: lastTargetURL)
        } else {
            webView.reload()
        }
    }

    @objc private func hardReloadPage(_ sender: Any?) {
        webView.reloadFromOrigin()
    }

    @objc private func openInBrowser(_ sender: Any?) {
        let url = (webView.url != nil && isLocalURL(webView.url!) && webView.url?.scheme?.hasPrefix("http") == true)
            ? webView.url!
            : lastTargetURL
        NSWorkspace.shared.open(url)
    }

    @objc private func goBack(_ sender: Any?) {
        if webView.canGoBack { webView.goBack() }
    }

    @objc private func goForward(_ sender: Any?) {
        if webView.canGoForward { webView.goForward() }
    }

    @objc private func zoomIn(_ sender: Any?) {
        webView.pageZoom = min(webView.pageZoom + 0.1, 2.5)
    }

    @objc private func zoomOut(_ sender: Any?) {
        webView.pageZoom = max(webView.pageZoom - 0.1, 0.5)
    }

    private func pushNativeStateToWebView() {
        let enabled = SMAppService.mainApp.status == .enabled
        let js = "window.dispatchEvent(new CustomEvent('maistro:native-state', { detail: { launchAtLogin: \(enabled ? "true" : "false") } }));"
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    @objc private func openSettings(_ sender: Any?) {
        let target = baseURL.appendingPathComponent("settings")
        navigate(to: target)
        showAndFocusWindow()
    }

    @objc private func zoomReset(_ sender: Any?) {
        webView.pageZoom = 1.0
    }

    // MARK: - Native Menu Bar

    private func buildMainMenu() {
        let mainMenu = NSMenu()

        // App menu
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About mAIstro", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        addUpdateMenu(to: appMenu)
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Settings…", action: #selector(openSettings(_:)), keyEquivalent: ",")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide mAIstro", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit mAIstro", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        // File menu
        let fileMenuItem = NSMenuItem()
        let fileMenu = NSMenu(title: "File")
        let openBrowserItem = fileMenu.addItem(withTitle: "Open in Default Browser", action: #selector(openInBrowser(_:)), keyEquivalent: "b")
        openBrowserItem.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(.separator())
        fileMenu.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        fileMenuItem.submenu = fileMenu
        mainMenu.addItem(fileMenuItem)

        // Edit menu (required for Cmd+C / Cmd+V / Cmd+A inside WKWebView)
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        // View menu
        let viewMenuItem = NSMenuItem()
        let viewMenu = NSMenu(title: "View")
        viewMenu.addItem(withTitle: "Reload", action: #selector(reloadPage(_:)), keyEquivalent: "r")
        let hardReload = viewMenu.addItem(withTitle: "Hard Reload", action: #selector(hardReloadPage(_:)), keyEquivalent: "r")
        hardReload.keyEquivalentModifierMask = [.command, .shift]
        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "Back", action: #selector(goBack(_:)), keyEquivalent: "[")
        viewMenu.addItem(withTitle: "Forward", action: #selector(goForward(_:)), keyEquivalent: "]")
        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "Actual Size", action: #selector(zoomReset(_:)), keyEquivalent: "0")
        viewMenu.addItem(withTitle: "Zoom In", action: #selector(zoomIn(_:)), keyEquivalent: "+")
        viewMenu.addItem(withTitle: "Zoom Out", action: #selector(zoomOut(_:)), keyEquivalent: "-")
        viewMenu.addItem(.separator())
        let fullScreen = viewMenu.addItem(withTitle: "Toggle Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fullScreen.keyEquivalentModifierMask = [.command, .control]
        viewMenuItem.submenu = viewMenu
        mainMenu.addItem(viewMenuItem)

        // Window menu
        let windowMenuItem = NSMenuItem()
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windowMenu.addItem(.separator())
        windowMenu.addItem(withTitle: "Bring All to Front", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: "")
        windowMenuItem.submenu = windowMenu
        mainMenu.addItem(windowMenuItem)

        NSApp.mainMenu = mainMenu
        NSApp.windowsMenu = windowMenu
    }
}

#if canImport(Sparkle)
extension MaistroAppDelegate: SPUUpdaterDelegate {
    func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) {
        pendingInstallation = true
    }

    func updater(_ updater: SPUUpdater, didAbortWithError error: Error) {
        pendingInstallation = false
        restoreServiceIfNeeded()
    }

    private func restoreServiceIfNeeded() {
        guard serviceStopped else { return }
        serviceStopped = false
        runCLI(setupArguments) { failure in
            if let failure {
                let alert = NSAlert()
                alert.messageText = "Couldn’t restart the mAIstro service"
                alert.informativeText = failure + "\n\nReopen mAIstro to retry."
                alert.runModal()
            }
        }
    }
}
#endif
