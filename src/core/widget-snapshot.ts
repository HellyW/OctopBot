/**
 * Home/lock-screen widget snapshot — the small JSON the app writes to
 * shared storage (iOS App Group / Android SharedPreferences) for the
 * native widget to render. Pure: the platform wrapper owns the write,
 * this module owns what goes in and where each tap lands.
 *
 * The snapshot carries thread titles, so it is only as private as the
 * lock screen itself — the same trade every chat widget makes. It never
 * carries message bodies, tokens or the server address.
 */

export interface WidgetRecentThread {
  agentId: string;
  threadId: string;
  title: string;
  /** Deep link the widget opens for this row. */
  url: string;
}

export interface WidgetSnapshot {
  version: 1;
  /** Conversations paused on an approval/question. */
  pendingApprovals: number;
  recent: WidgetRecentThread[];
  /** Deep link for the "new conversation" tap. */
  newChatUrl: string;
  /** Deep link for the pending-approvals tap (first waiting thread, else home). */
  approvalsUrl: string;
  updatedAt: number;
}

export const MAX_WIDGET_RECENT = 3;

export interface WidgetGroupInput {
  agentId: string;
  items: readonly {
    threadId: string;
    title: string;
    lastActive: number | null;
    activity: 'idle' | 'replying' | 'needsAnswer';
  }[];
}

function threadUrl(agentId: string, threadId: string, title: string): string {
  const params = new URLSearchParams({ agent: agentId });
  if (title) {
    params.set('title', title);
  }
  return `octopbot://chat/${encodeURIComponent(threadId)}?${params.toString()}`;
}

/**
 * Builds the snapshot from the drawer tree. Recent = most recently active
 * titled threads across experts; untitled threads are skipped (a blank row
 * tells the user nothing). Pending approvals count every needsAnswer thread.
 */
export function buildWidgetSnapshot(
  groups: readonly WidgetGroupInput[],
  now: number = Date.now(),
): WidgetSnapshot {
  const all = groups.flatMap(group =>
    group.items.map(item => ({ agentId: group.agentId, ...item })),
  );
  const waiting = all.filter(item => item.activity === 'needsAnswer');
  const recent = all
    .filter(item => item.title.trim().length > 0)
    .sort((a, b) => (b.lastActive ?? 0) - (a.lastActive ?? 0))
    .slice(0, MAX_WIDGET_RECENT)
    .map(item => ({
      agentId: item.agentId,
      threadId: item.threadId,
      title: item.title.trim(),
      url: threadUrl(item.agentId, item.threadId, item.title.trim()),
    }));
  const firstWaiting = waiting[0];
  return {
    version: 1,
    pendingApprovals: waiting.length,
    recent,
    newChatUrl: 'octopbot://chat/new',
    approvalsUrl: firstWaiting
      ? threadUrl(firstWaiting.agentId, firstWaiting.threadId, firstWaiting.title.trim())
      : 'octopbot://chat',
    updatedAt: now,
  };
}

export function serializeWidgetSnapshot(snapshot: WidgetSnapshot): string {
  return JSON.stringify(snapshot);
}
