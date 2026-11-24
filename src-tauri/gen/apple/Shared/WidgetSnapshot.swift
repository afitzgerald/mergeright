import Foundation
import WidgetKit

struct WidgetSnapshot: Codable, Equatable {
    struct Row: Codable, Equatable, Identifiable {
        let id: String
        let title: String
        let repo: String
        let number: Int
        let tier: Int

        var label: String {
            guard Self.labels.indices.contains(tier) else { return "Pull request" }
            return Self.labels[tier]
        }

        var symbol: String {
            guard Self.symbols.indices.contains(tier) else { return "ellipsis.circle" }
            return Self.symbols[tier]
        }

        private static let labels = [
            "Ready to merge", "Merge conflicts", "Checks failing", "Re-review requested",
            "Unresolved comments", "Needs a reviewer", "Review overdue", "Overdue",
            "Awaiting review", "Everything else",
        ]
        private static let symbols = [
            "arrow.triangle.merge", "exclamationmark.triangle.fill", "xmark.octagon.fill",
            "arrow.clockwise.circle.fill", "text.bubble.fill", "person.badge.plus",
            "clock.badge.exclamationmark.fill", "clock.fill", "eye.fill", "ellipsis.circle",
        ]
    }

    let waiting: Int
    var readyToMerge: Int = 0
    let rows: [Row]
    var updatedAt = Date.now

    var spokenAnswer: String {
        let reviews = waiting - readyToMerge
        switch (reviews, readyToMerge) {
        case (0, 0): return "Nothing is waiting on you."
        case _ where waiting == 1:
            let kind = reviews == 1 ? "needs your review" : "is ready to merge"
            return rows.first.map { "One pull request \(kind): \($0.title)" } ?? "One pull request \(kind)."
        case (_, 0): return "\(reviews) pull requests need your review."
        case (0, _): return "\(readyToMerge) of your pull requests are ready to merge."
        default:
            return "\(reviews) \(reviews == 1 ? "needs" : "need") your review, and "
                + "\(readyToMerge) of yours \(readyToMerge == 1 ? "is" : "are") ready to merge."
        }
    }

    func spokenDialog(now: Date = .now) -> String {
        guard AppGroup.isStale(self, now: now) else { return spokenAnswer }
        let age = RelativeDateTimeFormatter().localizedString(for: updatedAt, relativeTo: now)
        return "\(spokenAnswer) That was \(age)."
    }
}

extension WidgetSnapshot {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        waiting = try fields.decode(Int.self, forKey: .waiting)
        readyToMerge = try fields.decodeIfPresent(Int.self, forKey: .readyToMerge) ?? 0
        rows = try fields.decode([Row].self, forKey: .rows)
        updatedAt = try fields.decode(Date.self, forKey: .updatedAt)
    }
}

enum AppGroup {
    private static let identifier = "group.com.fitzgeraldweb.mergeright.tauri"
    private static var snapshotURL: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: identifier)?
            .appendingPathComponent("widget-inbox.json")
    }

    static func readWidgetSnapshot() -> WidgetSnapshot? {
        guard let snapshotURL, let data = try? Data(contentsOf: snapshotURL) else { return nil }
        return try? decode(data)
    }

    static func decode(_ data: Data) throws -> WidgetSnapshot? {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return try decoder.decode(WidgetSnapshot?.self, from: data)
    }

    static func publish(_ data: Data, snapshot: WidgetSnapshot?) throws {
        guard let snapshotURL else { return }
        let previous = readWidgetSnapshot()
        if snapshot != nil {
            try data.write(to: snapshotURL, options: .atomic)
        } else if FileManager.default.fileExists(atPath: snapshotURL.path) {
            try FileManager.default.removeItem(at: snapshotURL)
        }
        if contentChanged(from: previous, to: snapshot) {
            WidgetCenter.shared.reloadTimelines(ofKind: "MergeRightInbox")
        }
    }

    static func contentChanged(from old: WidgetSnapshot?, to new: WidgetSnapshot?) -> Bool {
        old?.waiting != new?.waiting || old?.readyToMerge != new?.readyToMerge || old?.rows != new?.rows
    }

    static func isStale(_ snapshot: WidgetSnapshot, now: Date = .now) -> Bool {
        now.timeIntervalSince(snapshot.updatedAt) >= 30 * 60
    }

    static func deepLink(prID: String) -> URL {
        var components = URLComponents()
        components.scheme = "mergeright-tauri"
        components.host = "pr"
        components.path = "/" + prID
        return components.url ?? URL(string: "mergeright-tauri://pr")!
    }
}
