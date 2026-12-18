package com.tencent.octopbot.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject

/**
 * Home-screen widget. Renders the snapshot the app writes to
 * SharedPreferences (src/core/widget-snapshot.ts); every tap is a deep
 * link back into the app. Generated into the app module by
 * plugins/with-widgets.js — edit this file, not the generated copy.
 */
class OctopWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    val raw = context
      .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      .getString(KEY, null)
    val snapshot = raw?.let { runCatching { JSONObject(it) }.getOrNull() }
    for (id in ids) {
      manager.updateAppWidget(id, buildViews(context, snapshot))
    }
  }

  private fun buildViews(context: Context, snapshot: JSONObject?): RemoteViews {
    // Resource ids resolve by name: this file is generated into the app
    // module, whose R class lives in a package this source cannot import
    // portably across prebuilds.
    fun resId(type: String, name: String): Int =
      context.resources.getIdentifier(name, type, context.packageName)
    val views = RemoteViews(context.packageName, resId("layout", "octop_widget"))
    val pending = snapshot?.optInt("pendingApprovals", 0) ?: 0
    views.setTextViewText(
      resId("id", "widget_approvals"),
      if (pending > 0) "$pending waiting for approval" else "No pending approvals",
    )
    views.setOnClickPendingIntent(
      resId("id", "widget_new"),
      linkIntent(context, snapshot?.optString("newChatUrl") ?: "octopbot://chat/new", 1),
    )
    views.setOnClickPendingIntent(
      resId("id", "widget_approvals"),
      linkIntent(context, snapshot?.optString("approvalsUrl") ?: "octopbot://chat", 2),
    )
    val recent = snapshot?.optJSONArray("recent")
    val recentIds = listOf(
      resId("id", "widget_recent_1"),
      resId("id", "widget_recent_2"),
      resId("id", "widget_recent_3"),
    )
    for (index in recentIds.indices) {
      val viewId = recentIds[index]
      val thread = recent?.optJSONObject(index)
      if (thread == null) {
        views.setViewVisibility(viewId, View.GONE)
      } else {
        views.setViewVisibility(viewId, View.VISIBLE)
        views.setTextViewText(viewId, thread.optString("title"))
        views.setOnClickPendingIntent(
          viewId,
          linkIntent(context, thread.optString("url", "octopbot://chat"), 10 + index),
        )
      }
    }
    return views
  }

  private fun linkIntent(context: Context, url: String, requestCode: Int): PendingIntent {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
      setPackage(context.packageName)
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    return PendingIntent.getActivity(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  companion object {
    private const val PREFS = "octop_widget"
    private const val KEY = "snapshot"

  }
}
