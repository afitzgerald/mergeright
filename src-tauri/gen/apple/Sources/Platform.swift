import BackgroundTasks
import UIKit
import UserNotifications
import WebKit
import os

@_cdecl("mergeright_ios_start")
func startPlatform() {
    MainActor.assumeIsolated { Platform.shared.start() }
}

@_cdecl("mergeright_ios_register_main_view")
func registerMainView(_ pointer: UnsafeMutableRawPointer) {
    MainActor.assumeIsolated {
        Platform.shared.registerMainView(Unmanaged<UIView>.fromOpaque(pointer).takeUnretainedValue())
    }
}

@_cdecl("mergeright_ios_write_widget")
func writeWidget(_ json: UnsafePointer<CChar>) {
    let data = Data(String(cString: json).utf8)
    Task { @MainActor in
        do {
            let snapshot = try AppGroup.decode(data)
            try AppGroup.publish(data, snapshot: snapshot)
            try? await UNUserNotificationCenter.current().setBadgeCount(snapshot?.waiting ?? 0)
        } catch {
            Platform.log.error("Could not save widget snapshot: \(error.localizedDescription, privacy: .public)")
        }
    }
}

@_cdecl("mergeright_ios_configure_background_refresh")
func configureBackgroundRefresh(_ configured: Bool) {
    Task { @MainActor in Platform.shared.configureRefresh(configured) }
}

private final class RenewalTask: @unchecked Sendable { var id = UIBackgroundTaskIdentifier.invalid }

// Rust calls this before it spends a single-use GitHub refresh token, so iOS keeps the app
// running until the new token pair is saved.
@_cdecl("mergeright_ios_begin_credential_renewal")
func beginCredentialRenewal() -> UInt {
    DispatchQueue.main.sync {
        let task = RenewalTask()
        task.id = UIApplication.shared.beginBackgroundTask(withName: "Renew GitHub access") {
            UIApplication.shared.endBackgroundTask(task.id)
        }
        return UInt(bitPattern: task.id.rawValue)
    }
}

@_cdecl("mergeright_ios_end_credential_renewal")
func endCredentialRenewal(_ task: UInt) {
    DispatchQueue.main.async {
        UIApplication.shared.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: Int(bitPattern: task)))
    }
}

@_cdecl("mergeright_ios_open_url")
func openPlatformURL(_ rawURL: UnsafePointer<CChar>) {
    guard let url = URL(string: String(cString: rawURL)) else { return }
    Task { @MainActor in UIApplication.shared.open(url) }
}

@_cdecl("mergeright_ios_copy_text")
func copyPlatformText(_ text: UnsafePointer<CChar>) {
    let value = String(cString: text)
    Task { @MainActor in UIPasteboard.general.string = value }
}

@_cdecl("mergeright_ios_paste_token")
func pasteSettingsToken(_ request: UInt64, _ completion: @escaping @convention(c) (UInt64, UnsafePointer<CChar>?) -> Void) {
    Task { @MainActor in
        guard let token = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines),
              !token.isEmpty else {
            completion(request, nil)
            return
        }
        token.withCString { completion(request, $0) }
    }
}

@_cdecl("mergeright_ios_open_settings")
func openPlatformSettings() {
    Task { @MainActor in
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }
}

@_cdecl("mergeright_ios_notify")
func notifyPlatform(_ json: UnsafePointer<CChar>) {
    let data = Data(String(cString: json).utf8)
    guard let request = localNotificationRequest(data) else { return }
    UNUserNotificationCenter.current().add(request) { error in
        guard let error else { return }
        let native = error as NSError
        Platform.log.error("Notification submission failed (\(native.domain, privacy: .public) \(native.code))")
    }
}

func localNotificationRequest(_ data: Data) -> UNNotificationRequest? {
    struct Notice: Decodable {
        let id: String?
        let key: String
        let thread: String
        let since: Double?
        let title: String
        let body: String
    }
    guard let notice = try? JSONDecoder().decode(Notice.self, from: data) else { return nil }
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.body
    content.threadIdentifier = notice.thread
    content.sound = .default
    if let id = notice.id {
        content.userInfo = ["pr": id]
    }
    if let since = notice.since {
        let time = Date(timeIntervalSince1970: since).formatted(date: .omitted, time: .shortened)
        content.subtitle = "Happened after \(time)"
    }
    return UNNotificationRequest(identifier: notice.key, content: content, trigger: nil)
}

@_cdecl("mergeright_ios_notification_status")
func platformNotificationStatus(
    _ request: UInt64,
    _ authorize: Bool,
    _ completion: @escaping @convention(c) (UInt64, Int32) -> Void
) {
    Task { @MainActor in
        let center = UNUserNotificationCenter.current()
        var status = await center.notificationSettings().authorizationStatus
        if authorize, status == .notDetermined, UIApplication.shared.applicationState == .active {
            _ = try? await center.requestAuthorization(options: [.alert, .badge, .sound])
            status = await center.notificationSettings().authorizationStatus
        }
        switch status {
        case .notDetermined: completion(request, 0)
        case .denied: completion(request, 1)
        case .authorized, .provisional, .ephemeral: completion(request, 2)
        @unknown default: completion(request, -1)
        }
    }
}

@_cdecl("mergeright_ios_review_feedback")
func reviewFeedback() {
    Task { @MainActor in
        guard UIApplication.shared.applicationState == .active else { return }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }
}

private func completeRefresh(_ generation: UInt64, _ success: Bool) {
    Task { @MainActor in Platform.shared.finish(generation: generation, success: success) }
}

private func completeFlush(_ generation: UInt64, _ success: Bool) {
    Task { @MainActor in Platform.shared.finishFlush(generation: generation) }
}

@MainActor
private final class Platform: NSObject, UNUserNotificationCenterDelegate, UIScrollViewDelegate {
    static let shared = Platform()
    nonisolated static let log = Logger(subsystem: "com.fitzgeraldweb.mergeright", category: "platform")
    private let taskID = "com.fitzgeraldweb.mergeright.refresh"
    private var generation: UInt64 = 0
    private var activeTask: BGAppRefreshTask?
    private var refreshStarted = false
    private var configuredForRefresh: Bool?
    private var backgrounded = false
    private var backgroundObserver: NSObjectProtocol?
    private var foregroundObserver: NSObjectProtocol?
    private var activeObserver: NSObjectProtocol?
    private var inactiveObserver: NSObjectProtocol?
    private var sceneObserver: NSObjectProtocol?
    private var powerObserver: NSObjectProtocol?
    private weak var mainView: UIView?
    private var flushTask: UIBackgroundTaskIdentifier = .invalid
    private var flushGeneration: UInt64 = 0
    private var tabBar: UITabBar?
    private var tabIDs: [String] = []

    func start() {
        UNUserNotificationCenter.current().delegate = self
        BGTaskScheduler.shared.register(forTaskWithIdentifier: taskID, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else {
                task.setTaskCompleted(success: false)
                return
            }
            Task { @MainActor in self.refresh(task) }
        }
        backgroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { _ in
            mergeright_ios_set_suspended(true)
            MainActor.assumeIsolated {
                self.backgrounded = true
                if self.configuredForRefresh == true { self.schedule() }
                self.flush()
            }
        }
        foregroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { self.backgrounded = false }
            mergeright_ios_set_suspended(false)
        }
        activeObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { self.attachMainWindow() }
            mergeright_ios_set_suspended(false)
            mergeright_ios_became_active()
        }
        inactiveObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
        ) { _ in
            mergeright_ios_resigned_active()
        }
        mergeright_ios_set_low_power(ProcessInfo.processInfo.isLowPowerModeEnabled)
        powerObserver = NotificationCenter.default.addObserver(
            forName: .NSProcessInfoPowerStateDidChange, object: nil, queue: .main
        ) { _ in
            mergeright_ios_set_low_power(ProcessInfo.processInfo.isLowPowerModeEnabled)
        }
        sceneObserver = NotificationCenter.default.addObserver(
            forName: UIScene.didActivateNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { self.attachMainWindow() }
        }
    }

    func registerMainView(_ view: UIView) {
        mainView = view
        // The page never scrolls, only its panes do, so UIKit has no scroll view to send the
        // status bar tap to. This hidden one over the webview takes the tap and hands it to the page.
        if let webView = view as? WKWebView, let parent = webView.superview {
            webView.scrollView.scrollsToTop = false
            let statusTap = StatusTapView(frame: webView.frame)
            statusTap.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            statusTap.accessibilityElementsHidden = true
            // UIKit skips a scroll view that is already at the top.
            statusTap.contentSize = CGSize(width: 1, height: 100_000)
            statusTap.contentOffset.y = 1
            statusTap.delegate = self
            parent.insertSubview(statusTap, aboveSubview: webView)
            if ProcessInfo.processInfo.arguments.contains("--native-tabs") { installTabBar(webView, in: parent) }
        }
        attachMainWindow()
    }

    // Pilot: `--native-tabs` swaps the page's tab bar for a system UITabBar. The page posts
    // { selected, items: [{ id, title, symbol, badge }] } to the `mergeright_tabs` handler whenever it changes.
    // A tap clicks the page's own hidden tab button, so the page keeps one code path for selection.
    private func installTabBar(_ webView: WKWebView, in parent: UIView) {
        webView.configuration.userContentController.add(self, name: "mergeright_tabs")
        let bar = UITabBar()
        bar.delegate = self
        bar.translatesAutoresizingMaskIntoConstraints = false
        parent.addSubview(bar)
        NSLayoutConstraint.activate([
            bar.leadingAnchor.constraint(equalTo: parent.safeAreaLayoutGuide.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: parent.safeAreaLayoutGuide.trailingAnchor),
            bar.bottomAnchor.constraint(equalTo: parent.safeAreaLayoutGuide.bottomAnchor),
        ])
        bar.isHidden = true
        tabBar = bar
        // The page may have loaded before the handler existed; ask it to post again.
        webView.evaluateJavaScript("dispatchEvent(new Event('nativetabs'))")
    }

    fileprivate func updateTabs(_ body: [String: Any]) {
        guard let bar = tabBar, let webView = mainView as? WKWebView, let parent = webView.superview,
              let items = body["items"] as? [[String: Any]] else { return }
        let ids = items.compactMap { $0["id"] as? String }
        if ids != tabIDs {
            tabIDs = ids
            bar.items = items.enumerated().map { index, item in
                UITabBarItem(title: item["title"] as? String, image: UIImage(systemName: item["symbol"] as? String ?? ""), tag: index)
            }
        }
        for (item, source) in zip(bar.items ?? [], items) {
            let count = source["badge"] as? Int ?? 0
            item.badgeValue = count > 0 ? String(count) : nil
        }
        if let selected = body["selected"] as? String, let index = ids.firstIndex(of: selected) {
            bar.selectedItem = bar.items?[index]
        }
        bar.isHidden = false
        // Reserve the bar's height in the page, which sizes its bottom padding from --tab-footprint.
        parent.layoutIfNeeded()
        webView.evaluateJavaScript("document.documentElement.style.setProperty('--tab-footprint', '\(parent.bounds.height - bar.frame.minY)px')")
    }

    fileprivate func selectTab(_ item: UITabBarItem) {
        guard tabIDs.indices.contains(item.tag) else { return }
        let id = tabIDs[item.tag]
        (mainView as? WKWebView)?.evaluateJavaScript(
            "document.querySelector('.bottom-tabs [data-bucket=\"\(id)\"], .bottom-tabs [data-action=\"\(id)\"]')?.click(); dispatchEvent(new Event('nativetabs'))")
    }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        (mainView as? WKWebView)?.evaluateJavaScript("dispatchEvent(new Event('statusbartap'))")
        return false
    }

    private func attachMainWindow() {
        // An update over the previous version can restore its scene without connecting Tao's window.
        guard let window = mainView?.window, window.windowScene == nil else { return }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.filter {
            $0.session.role == .windowApplication && $0.activationState == .foregroundActive
        }
        guard scenes.count == 1, let scene = scenes.first, scene.keyWindow == nil else { return }
        mergeright_ios_adopt_scene(Unmanaged.passUnretained(scene).toOpaque())
        window.windowScene = scene
        window.makeKeyAndVisible()
        Self.log.debug("Attached the main window to the restored scene")
    }

    func configureRefresh(_ configured: Bool) {
        let scheduleAfterBackgrounding = configured && configuredForRefresh != true
            && backgrounded && activeTask == nil
        configuredForRefresh = configured
        if !configured {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskID)
        } else if scheduleAfterBackgrounding {
            schedule()
        }
        startPendingRefresh()
    }

    private func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: taskID)
        request.earliestBeginDate = .now.addingTimeInterval(15 * 60)
        do {
            try BGTaskScheduler.shared.submit(request)
            Self.log.debug("Background refresh request submitted")
        } catch {
            Self.log.debug("Could not schedule refresh: \(error.localizedDescription, privacy: .public)")
        }
    }

    private func refresh(_ task: BGAppRefreshTask) {
        guard activeTask == nil else {
            task.setTaskCompleted(success: false)
            return
        }
        generation &+= 1
        let currentGeneration = generation
        activeTask = task
        Self.log.debug("Background refresh delivered (\(currentGeneration))")
        task.expirationHandler = {
            Task { @MainActor in Platform.shared.expireRefresh(generation: currentGeneration) }
        }
        // iOS can deliver a task during launch, before Rust has loaded the account store.
        startPendingRefresh()
    }

    private func startPendingRefresh() {
        guard activeTask != nil, !refreshStarted, let configuredForRefresh else { return }
        guard configuredForRefresh else {
            finish(generation: generation, success: false)
            return
        }
        refreshStarted = true
        schedule()
        Self.log.debug("Background refresh starting fetch (\(self.generation))")
        mergeright_ios_refresh(generation, completeRefresh)
    }

    func finish(generation: UInt64, success: Bool) {
        guard self.generation == generation, let task = activeTask else { return }
        activeTask = nil
        refreshStarted = false
        Self.log.debug("Background refresh completing (\(generation), success: \(success))")
        task.setTaskCompleted(success: success)
    }

    private func expireRefresh(generation: UInt64) {
        guard self.generation == generation, activeTask != nil else { return }
        Self.log.debug("Background refresh expired (\(generation))")
        mergeright_ios_expire_refresh(generation)
        finish(generation: generation, success: false)
    }

    private func flush() {
        guard flushTask == .invalid else { return }
        flushGeneration &+= 1
        let currentGeneration = flushGeneration
        flushTask = UIApplication.shared.beginBackgroundTask(withName: "Send pending approvals") {
            completeFlush(currentGeneration, false)
        }
        mergeright_ios_flush(currentGeneration, completeFlush)
    }

    func finishFlush(generation: UInt64) {
        guard generation == flushGeneration, flushTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(flushTask)
        flushTask = .invalid
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        let id = response.actionIdentifier == UNNotificationDefaultActionIdentifier
            ? response.notification.request.content.userInfo["pr"] as? String : nil
        // UIKit can restore the window from the completion callback during a cold launch.
        DispatchQueue.main.async {
            if let id {
                AppGroup.deepLink(prID: id).absoluteString.withCString { mergeright_ios_link($0) }
            }
            completionHandler()
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }
}

extension Platform: UITabBarDelegate, WKScriptMessageHandler {
    func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) { selectTab(item) }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let body = message.body as? [String: Any] { updateTabs(body) }
    }
}

/// Passes every touch through to the webview. UIKit still offers it status bar taps.
private final class StatusTapView: UIScrollView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }
}
