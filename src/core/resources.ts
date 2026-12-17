/**
 * Resource library aggregation: every file/image/video/audio delivered or
 * attached across conversations, categorized for browsing. Pure TypeScript.
 */
import type { ChatFile } from './chat/chat-files';
import { fileExtension } from './chat/chat-files';

export type ResourceCategory = 'all' | 'image' | 'video' | 'audio' | 'file';

export interface ResourceItem {
  /** Globally unique: agent + thread + file key. */
  id: string;
  file: ChatFile;
  category: Exclude<ResourceCategory, 'all'>;
  agentId: string;
  agentName: string;
  threadId: string;
  threadTitle: string;
  /** Epoch ms of the delivering message, 0 when unknown. */
  at: number;
}

const VIDEO_EXT = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi']);
const AUDIO_EXT = new Set(['mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'bmp']);

export function resourceCategory(file: Pick<ChatFile, 'kind' | 'mime' | 'name'>): Exclude<ResourceCategory, 'all'> {
  const mime = (file.mime ?? '').toLowerCase();
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('image/') && mime !== 'image/svg+xml') return 'image';
  const ext = fileExtension(file.name);
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (IMAGE_EXT.has(ext) || file.kind === 'image') return 'image';
  return 'file';
}

export function makeResourceItem(input: Omit<ResourceItem, 'id' | 'category'>): ResourceItem {
  return {
    ...input,
    id: `${input.agentId}\n${input.threadId}\n${input.file.key}`,
    category: resourceCategory(input.file),
  };
}

/** Dedupe by id (newest wins), newest first. */
export function mergeResources(items: readonly ResourceItem[]): ResourceItem[] {
  const byId = new Map<string, ResourceItem>();
  for (const item of items) {
    const prev = byId.get(item.id);
    if (!prev || item.at >= prev.at) byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => b.at - a.at);
}

export interface ResourceFilter {
  category: ResourceCategory;
  query: string;
  agentId: string | null;
  hidden: ReadonlySet<string>;
}

export function filterResources(items: readonly ResourceItem[], filter: ResourceFilter): ResourceItem[] {
  const q = filter.query.trim().toLowerCase();
  return items.filter(item => {
    if (filter.hidden.has(item.id)) return false;
    if (filter.category !== 'all' && item.category !== filter.category) return false;
    if (filter.agentId && item.agentId !== filter.agentId) return false;
    if (!q) return true;
    return [item.file.name, item.threadTitle, item.agentName].some(v => v.toLowerCase().includes(q));
  });
}

export function parseHiddenResources(raw: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((v): v is string => typeof v === 'string')) : new Set();
  } catch {
    return new Set();
  }
}
