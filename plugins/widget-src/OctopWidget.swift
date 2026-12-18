import SwiftUI
import WidgetKit

// Home / lock-screen widget. Renders the snapshot the app writes to the
// App Group (src/core/widget-snapshot.ts); every tap is a deep link back
// into the app. Generated into the Xcode project by plugins/with-widgets.js
// — edit this file, not the generated copy.

private let appGroup = "group.com.tencent.octopbot"
private let snapshotKey = "octop.widget.snapshot"

struct WidgetRecent: Decodable {
  let title: String
  let url: String
}

struct WidgetSnapshot: Decodable {
  let pendingApprovals: Int
  let recent: [WidgetRecent]
  let newChatUrl: String
  let approvalsUrl: String

  static let placeholder = WidgetSnapshot(
    pendingApprovals: 0,
    recent: [],
    newChatUrl: "octopbot://chat/new",
    approvalsUrl: "octopbot://chat"
  )

  static func load() -> WidgetSnapshot {
    guard
      let raw = UserDefaults(suiteName: appGroup)?.string(forKey: snapshotKey),
      let data = raw.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
    else {
      return .placeholder
    }
    return decoded
  }
}

struct OctopEntry: TimelineEntry {
  let date: Date
  let snapshot: WidgetSnapshot
}

struct OctopProvider: TimelineProvider {
  func placeholder(in context: Context) -> OctopEntry {
    OctopEntry(date: Date(), snapshot: .placeholder)
  }

  func getSnapshot(in context: Context, completion: @escaping (OctopEntry) -> Void) {
    completion(OctopEntry(date: Date(), snapshot: WidgetSnapshot.load()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<OctopEntry>) -> Void) {
    // The app reloads timelines on every snapshot write; the hourly
    // refresh only covers a widget placed before the app ever ran.
    let next = Calendar.current.date(byAdding: .hour, value: 1, to: Date()) ?? Date()
    completion(Timeline(entries: [OctopEntry(date: Date(), snapshot: WidgetSnapshot.load())], policy: .after(next)))
  }
}

struct OctopWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: OctopEntry

  var body: some View {
    let snapshot = entry.snapshot
    if family == .accessoryRectangular {
      // Lock screen: one line — approvals first, else the latest thread.
      Link(destination: URL(string: snapshot.pendingApprovals > 0 ? snapshot.approvalsUrl : snapshot.newChatUrl)!) {
        VStack(alignment: .leading, spacing: 2) {
          Text("Octop").font(.headline)
          Text(
            snapshot.pendingApprovals > 0
              ? "\(snapshot.pendingApprovals) waiting for approval"
              : (snapshot.recent.first?.title ?? "New conversation")
          )
          .font(.caption)
          .lineLimit(1)
        }
      }
    } else {
      VStack(alignment: .leading, spacing: 6) {
        HStack {
          Link(destination: URL(string: snapshot.newChatUrl)!) {
            Label("New", systemImage: "square.and.pencil").font(.headline)
          }
          Spacer()
          if snapshot.pendingApprovals > 0 {
            Link(destination: URL(string: snapshot.approvalsUrl)!) {
              Label("\(snapshot.pendingApprovals)", systemImage: "hand.raised.fill")
                .font(.headline)
            }
          }
        }
        ForEach(Array(snapshot.recent.prefix(family == .systemSmall ? 2 : 3).enumerated()), id: \.offset) { _, thread in
          Link(destination: URL(string: thread.url)!) {
            Text(thread.title).font(.subheadline).lineLimit(1)
          }
        }
        if snapshot.recent.isEmpty {
          Text("No recent conversations").font(.subheadline).foregroundStyle(.secondary)
        }
        Spacer(minLength: 0)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }
}

struct OctopWidget: Widget {
  let kind = "OctopWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: OctopProvider()) { entry in
      if #available(iOS 17.0, *) {
        OctopWidgetView(entry: entry).containerBackground(.background, for: .widget)
      } else {
        OctopWidgetView(entry: entry)
      }
    }
    .configurationDisplayName("Octop")
    .description("New conversation, pending approvals and recent threads.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
  }
}

@main
struct OctopWidgetBundle: WidgetBundle {
  var body: some Widget {
    OctopWidget()
  }
}
