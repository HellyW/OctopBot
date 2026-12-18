import ExpoModulesCore
import Foundation
#if canImport(WidgetKit)
import WidgetKit
#endif

/**
 * Writes the widget snapshot (see `src/core/widget-snapshot.ts`) into the
 * App Group shared with the widget extension and asks WidgetKit to reload.
 * The group id must match `plugins/with-widgets.js` and the share
 * extension's group so one entitlement covers both extensions.
 */
public class OctopWidgetDataModule: Module {
  static let appGroup = "group.com.tencent.octopbot"
  static let snapshotKey = "octop.widget.snapshot"

  public func definition() -> ModuleDefinition {
    Name("OctopWidgetData")

    AsyncFunction("setSnapshot") { (json: String) in
      let defaults = UserDefaults(suiteName: Self.appGroup)
      defaults?.set(json, forKey: Self.snapshotKey)
      #if canImport(WidgetKit)
      if #available(iOS 14.0, *) {
        WidgetCenter.shared.reloadAllTimelines()
      }
      #endif
    }
  }
}
