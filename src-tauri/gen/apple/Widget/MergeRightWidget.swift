import WidgetKit
import SwiftUI

struct InboxEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot
    /// No account, or the app has never synced — worth saying so rather than showing a zero
    /// that looks like an empty inbox.
    let isUnconfigured: Bool

    var waiting: Int { snapshot.waiting }
    var rows: [WidgetSnapshot.Row] { snapshot.rows }
    /// The count's age, once it is old enough to matter. Background refresh can leave the
    /// snapshot hours behind, and an unlabelled number reads as now.
    var staleSince: Date? {
        !isUnconfigured && AppGroup.isStale(snapshot, now: date) ? snapshot.updatedAt : nil
    }
}

struct InboxProvider: TimelineProvider {
    func placeholder(in context: Context) -> InboxEntry {
        InboxEntry(date: .now, snapshot: WidgetSnapshot(waiting: 3, rows: []),
                   isUnconfigured: false)
    }

    func getSnapshot(in context: Context, completion: @escaping (InboxEntry) -> Void) {
        completion(load())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<InboxEntry>) -> Void) {
        // One entry, refreshed on a cadence: there is nothing to interpolate between now and
        // later, because the content only changes when the app next syncs. WidgetKit treats
        // the date as a request, not a guarantee, the same way BGAppRefreshTask does.
        let entry = load()
        completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(15 * 60))))
    }

    private func load() -> InboxEntry {
        guard let snapshot = AppGroup.readWidgetSnapshot() else {
            return InboxEntry(date: .now, snapshot: WidgetSnapshot(waiting: 0, rows: []),
                              isUnconfigured: true)
        }
        return InboxEntry(date: .now, snapshot: snapshot, isUnconfigured: false)
    }
}

struct InboxWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: InboxEntry

    var body: some View {
        switch family {
        case .accessoryCircular:
            // A count, not a gauge: a ring filling towards 9 read as progress towards
            // something, and pegged at 9 it hid everything past it.
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Image(systemName: "eye").font(.caption2)
                    Text("\(entry.waiting)").font(.title3.weight(.semibold)).minimumScaleFactor(0.6)
                }
            }
            .widgetURL(entry.rows.first.map { AppGroup.deepLink(prID: $0.id) })
        case .accessoryRectangular:
            VStack(alignment: .leading) {
                Label("\(entry.waiting) waiting", systemImage: "eye")
                    .font(.headline)
                if let since = entry.staleSince {
                    Text("as of \(since.formatted(date: .omitted, time: .shortened))")
                        .font(.caption2)
                }
                if let top = entry.rows.first {
                    Text(top.title).font(.caption).lineLimit(2)
                }
            }
            // A lock screen widget cannot hold per-row links, so the whole thing opens the top
            // one — which is the only row it shows.
            .widgetURL(entry.rows.first.map { AppGroup.deepLink(prID: $0.id) })
        default:
            medium
        }
    }

    private var medium: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label("\(entry.waiting)", systemImage: "eye")
                    .font(.headline)
                Text("waiting on you")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                if let since = entry.staleSince {
                    Text("as of \(since.formatted(date: .omitted, time: .shortened))")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }

            if entry.isUnconfigured {
                Text("Open MergeRight to sign in.")
                    .font(.caption).foregroundStyle(.secondary)
            } else if entry.rows.isEmpty {
                Text("Nothing is blocked on you.")
                    .font(.caption).foregroundStyle(.secondary)
            } else {
                ForEach(entry.rows) { row in
                    // The whole row is a link to that pull request. A widget tap used to open
                    // the app on whatever tab was last showing, which made the rows a picture
                    // of the queue rather than a way into it.
                    Link(destination: AppGroup.deepLink(prID: row.id)) {
                        HStack(spacing: 5) {
                            Image(systemName: row.symbol)
                                .font(.system(size: 9.6, weight: .semibold))
                                .foregroundStyle(tierColor(row.tier))
                                .frame(width: 12, height: 12)
                                .accessibilityLabel(row.label)
                            Text(row.title)
                                .font(.caption2)
                                .lineLimit(1)
                            Spacer(minLength: 0)
                            Text("\(row.repo)#\(row.number)")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
            Spacer(minLength: 0)
        }
    }

    private func tierColor(_ tier: Int) -> Color {
        switch tier {
        case 0: .green
        case 1, 2, 4, 5: .red
        case 3, 6, 8: .blue
        default: .secondary
        }
    }
}

struct InboxWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "MergeRightInbox", provider: InboxProvider()) { entry in
            InboxWidgetView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Waiting on you")
        .description("What is waiting on your review or your merge, ranked.")
        .supportedFamilies([.systemMedium, .accessoryCircular, .accessoryRectangular])
    }
}

@main
struct MergeRightWidgetBundle: WidgetBundle {
    var body: some Widget {
        InboxWidget()
    }
}
