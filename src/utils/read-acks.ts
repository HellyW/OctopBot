/**
 * Read acknowledgements for replies the user has already seen somewhere
 * other than the expert's own thread — above all a main-chat reply: it
 * lands on the routed expert's thread, so the server counts it unread
 * there even though it was read in the main chat.
 *
 * A baseline per thread records how many of the server's unread count
 * were already acked. Drawer refreshes subtract it, so a refresh racing
 * the server mark-read (or a failed mark-read) cannot resurrect the
 * badge; a genuinely new reply raises the server count past the
 * baseline and badges again. Once the server reports zero the baseline
 * is dropped — the read is confirmed and future counts start fresh.
 */

export type ReadAckBaselines = ReadonlyMap<string, number>;

export function readAckKey(agentId: string, threadId: string): string {
  return `${agentId}\n${threadId}`;
}

/**
 * Record that the replies currently counted on this thread were read.
 * `observedUnread` is the count on screen at ack time; `ackedReplies`
 * counts replies acked before any drawer row exists for the thread
 * (a just-routed new conversation), so each settled main-chat reply
 * raises the baseline by one.
 */
export function ackRead(
  baselines: ReadAckBaselines,
  agentId: string,
  threadId: string,
  observedUnread: number,
  ackedReplies = 0,
): ReadAckBaselines {
  const key = readAckKey(agentId, threadId);
  const previous = baselines.get(key) ?? 0;
  const next = Math.max(previous, observedUnread, previous + ackedReplies);
  if (next === previous && baselines.has(key)) {
    return baselines;
  }
  const copy = new Map(baselines);
  copy.set(key, next);
  return copy;
}

interface UnreadItem {
  threadId: string;
  unreadCount: number;
}

interface UnreadGroup<T extends UnreadItem> {
  agentId: string;
  items: T[];
}

/**
 * Apply baselines to freshly fetched drawer groups, returning the
 * adjusted groups and the baselines to keep (confirmed-zero threads
 * drop out; a server count below the baseline clamps it down so the
 * next reply badges).
 */
export function applyReadAcks<T extends UnreadItem, G extends UnreadGroup<T>>(
  groups: G[],
  baselines: ReadAckBaselines,
): { groups: G[]; baselines: ReadAckBaselines } {
  if (baselines.size === 0) {
    return { groups, baselines };
  }
  const nextBaselines = new Map(baselines);
  let changed = false;
  const nextGroups = groups.map(group => {
    let groupChanged = false;
    const items = group.items.map(item => {
      const key = readAckKey(group.agentId, item.threadId);
      const baseline = nextBaselines.get(key);
      if (baseline === undefined) {
        return item;
      }
      if (item.unreadCount === 0) {
        nextBaselines.delete(key);
        return item;
      }
      if (item.unreadCount < baseline) {
        nextBaselines.set(key, item.unreadCount);
      }
      const unreadCount = Math.max(0, item.unreadCount - baseline);
      if (unreadCount === item.unreadCount) {
        return item;
      }
      groupChanged = true;
      return { ...item, unreadCount };
    });
    if (!groupChanged) {
      return group;
    }
    changed = true;
    return { ...group, items };
  });
  return {
    groups: changed ? nextGroups : groups,
    baselines: nextBaselines.size === baselines.size && !changed ? baselines : nextBaselines,
  };
}

/** One routed exchange's read target, as the main-chat transcript knows it. */
export interface RoutedReadEntry {
  agentId: string;
  threadId: string;
  status: string;
  assistantText: string;
}

/**
 * Every expert thread whose reply was delivered into the main chat —
 * settled entries only, deduplicated, never the main thread itself.
 * Reading the main chat acks all of them, not just the most recent:
 * a queue routed across several experts must not leave the earlier
 * experts badged.
 */
export function routedReadTargets(
  entries: readonly RoutedReadEntry[],
  mainThreadId: string | null,
): { agentId: string; threadId: string }[] {
  const seen = new Set<string>();
  const targets: { agentId: string; threadId: string }[] = [];
  for (const entry of entries) {
    if (!entry.agentId || !entry.threadId || entry.threadId === mainThreadId) {
      continue;
    }
    const settled =
      entry.status === 'done' || (entry.status === 'failed' && entry.assistantText.trim() !== '');
    if (!settled) {
      continue;
    }
    const key = readAckKey(entry.agentId, entry.threadId);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    targets.push({ agentId: entry.agentId, threadId: entry.threadId });
  }
  return targets;
}
