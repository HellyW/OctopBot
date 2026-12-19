import { Hammer, ListTodo, MessageCircleQuestion } from '@/platform/icons';

import type { ConversationMode } from '@/core/api/types';

/** The dashboard's glyph per mode: hammer (Craft), checklist (Plan), question (Ask). */
export function ConversationModeIcon({
  mode,
  size,
  color,
}: {
  mode: ConversationMode;
  size: number;
  color: string;
}) {
  if (mode === 'plan') {
    return <ListTodo size={size} color={color} />;
  }
  if (mode === 'ask') {
    return <MessageCircleQuestion size={size} color={color} />;
  }
  return <Hammer size={size} color={color} />;
}
