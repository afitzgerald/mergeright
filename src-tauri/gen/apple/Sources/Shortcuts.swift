import AppIntents

/// "Hey Siri, how many pull requests need my review?"
///
/// Reads the same App Group snapshot the widget does rather than syncing: an intent that hits
/// the network answers in seconds instead of immediately, and the honest answer to "how many"
/// is the number the app last saw — which is what the badge and the widget are already showing.
/// That number includes your own ready to merge (D28); `spokenAnswer` says which part is which.
struct WaitingCountIntent: AppIntent {
    static let title: LocalizedStringResource = "Pull requests waiting on me"
    static let description = IntentDescription("How many pull requests are waiting on your review or your merge.")
    /// No UI: the whole point is an answer without unlocking.
    static let openAppWhenRun = false

    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let snapshot = AppGroup.readWidgetSnapshot() else {
            return .result(dialog: "Open MergeRight and sign in first.")
        }
        // The number is only as fresh as the last sync, which background refresh can leave
        // hours behind. Said flatly, an old count reads as now.
        return .result(dialog: "\(snapshot.spokenDialog())")
    }
}

struct MergeRightShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: WaitingCountIntent(),
            phrases: [
                "How many pull requests need my review in \(.applicationName)",
                "What's waiting on me in \(.applicationName)",
                "\(.applicationName) review queue"
            ],
            shortTitle: "Waiting on me",
            systemImageName: "eye"
        )
    }
}
