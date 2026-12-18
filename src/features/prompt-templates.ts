/**
 * App-wide prompt-template store. Root `_layout` attaches secure storage
 * once (same pattern as composer drafts) so templates survive a restart.
 */
import { useSyncExternalStore } from 'react';

import {
  createTemplateStore,
  type PromptTemplate,
  type TemplatePersistence,
} from '@/core/prompt-templates';

const TEMPLATES_STORAGE_KEY = 'chat.promptTemplates';

export const promptTemplates = createTemplateStore();

let attached = false;

export function registerTemplateStorage(
  get: (key: string) => Promise<string | null>,
  set: (key: string, value: string) => Promise<void>,
): void {
  if (attached) {
    return;
  }
  attached = true;
  const persistence: TemplatePersistence = {
    load: () => get(TEMPLATES_STORAGE_KEY),
    save: raw => set(TEMPLATES_STORAGE_KEY, raw),
  };
  void promptTemplates.attach(persistence);
}

/** Reactive template list for the composer panel and the manager sheet. */
export function usePromptTemplates(): PromptTemplate[] {
  return useSyncExternalStore(
    listener => promptTemplates.subscribe(listener),
    () => promptTemplates.list(),
    () => promptTemplates.list(),
  );
}
