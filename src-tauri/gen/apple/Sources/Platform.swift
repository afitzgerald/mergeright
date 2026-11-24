import BackgroundTasks
import UIKit
import UserNotifications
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

@_cdecl("mergeright_ios_system_symbols")
func renderSystemSymbols(
    _ namesJSON: UnsafePointer<UInt8>,
    _ length: Int,
    _ context: UnsafeMutableRawPointer,
    _ completion: @convention(c) (UnsafeMutableRawPointer, UnsafePointer<UInt8>, Int) -> Void
) {
    MainActor.assumeIsolated {
        let data = Data(bytes: namesJSON, count: length)
        guard let names = try? JSONDecoder().decode([String].self, from: data) else { return }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let weights: [Int: UIImage.SymbolWeight] = [100: .ultraLight, 200: .thin, 300: .light, 400: .regular,
                                                    500: .medium, 600: .semibold, 700: .bold, 800: .heavy, 900: .black]
        var symbols: [String: String] = [:]
        for key in names {
            // `name` or `name@side@weight`: drawn natively at the icon's on-screen pixel size and
            // font weight, rather than shrunk from 64px by CSS.
            let parts = key.split(separator: "@").map(String.init)
            let side = parts.count > 1 ? Int(parts[1]).flatMap { (4...256).contains($0) ? $0 : nil } ?? 64 : 64
            let weight = parts.count > 2 ? Int(parts[2]).flatMap { weights[$0] } ?? .regular : .regular
            let unit = CGFloat(side) / 64
            let configuration = UIImage.SymbolConfiguration(pointSize: 56 * unit, weight: weight)
            let canvas = CGSize(width: side, height: side)
            let renderer = UIGraphicsImageRenderer(size: canvas, format: format)
            guard let symbol = UIImage(systemName: parts[0], withConfiguration: configuration),
                  symbol.size.width > 0, symbol.size.height > 0 else { continue }
            let scale = min(1, 60 * unit / max(symbol.size.width, symbol.size.height))
            let width = symbol.size.width * scale
            let height = symbol.size.height * scale
            let frame = CGRect(x: (canvas.width - width) / 2, y: (canvas.height - height) / 2,
                               width: width, height: height)
            symbols[key] = renderer.pngData { _ in symbol.draw(in: frame) }.base64EncodedString()
        }
        guard let result = try? JSONEncoder().encode(symbols) else { return }
        result.withUnsafeBytes { bytes in
            guard let address = bytes.bindMemory(to: UInt8.self).baseAddress else { return }
            completion(context, address, bytes.count)
        }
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
private final class Platform: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Platform()
    nonisolated static let log = Logger(subsystem: "com.fitzgeraldweb.mergeright.tauri", category: "platform")
    private let taskID = "com.fitzgeraldweb.mergeright.tauri.refresh"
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
    private weak var mainView: UIView?
    private var flushTask: UIBackgroundTaskIdentifier = .invalid
    private var flushGeneration: UInt64 = 0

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
        sceneObserver = NotificationCenter.default.addObserver(
            forName: UIScene.didActivateNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { self.attachMainWindow() }
        }
    }

    func registerMainView(_ view: UIView) {
        mainView = view
        attachMainWindow()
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
