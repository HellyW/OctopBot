/**
 * Files the assistant sends: live `attachment` frames and the media blocks
 * history keeps on tool / assistant rows. Pure TypeScript — the card, the
 * viewer and the download wrapper only draw or fetch what this decides.
 *
 * Access URLs follow the web console (`agentAttachmentAccessUrl`): pictures,
 * video and audio load through `media/preview`; everything else through
 * `workspace/download`. SVG is never drawn as an image.
 */

import { mediaPreviewPath } from '../api/attachments';
import type { HistoryMessage, TurnAttachment } from '../api/types';

/** What a file card's glyph says about the file. */
export type FileKind =
  | 'pdf'
  | 'word'
  | 'spreadsheet'
  | 'presentation'
  | 'archive'
  | 'image'
  | 'video'
  | 'audio'
  | 'other';

/** One file under an assistant reply. */
export interface ChatFile {
  /** Stable within a thread: workspace path, server URL, or inline payload hash. */
  key: string;
  /** Display name; empty when the server sent none (the card shows a generic label). */
  name: string;
  kind: FileKind;
  mime?: string;
  /** Server-relative, JWT-protected (`/api/agents/…`). Absent for inline payloads. */
  url?: string;
  /** Base64 bytes from an inline `attachment` frame (no workspace copy exists). */
  data?: string;
  /**
   * Which delivery sent it: the live frame's turn id or the history row's id.
   * A later turn that rewrites the same path is a new delivery, so it never
   * opens the cached copy of an earlier one.
   */
  delivery?: string;
  /**
   * Not delivered, only named in the reply text (`outbound/report.docx`).
   * The card says so, because the file may not exist if the expert only
   * described a plan.
   */
  mentioned?: boolean;
}

/** Lowercased extension, or '' (no dot, dotfile, spaces, or longer than 8 characters). */
export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) {
    return '';
  }
  const ext = name.slice(dot + 1);
  if (ext.length > 8 || /\s|[/\\]/.test(ext)) {
    return '';
  }
  return ext.toLowerCase();
}

const EXTENSION_KINDS: Record<string, FileKind> = {
  pdf: 'pdf',
  doc: 'word',
  docx: 'word',
  odt: 'word',
  rtf: 'word',
  pages: 'word',
  xls: 'spreadsheet',
  xlsx: 'spreadsheet',
  csv: 'spreadsheet',
  tsv: 'spreadsheet',
  ods: 'spreadsheet',
  numbers: 'spreadsheet',
  ppt: 'presentation',
  pptx: 'presentation',
  odp: 'presentation',
  key: 'presentation',
  zip: 'archive',
  rar: 'archive',
  '7z': 'archive',
  tar: 'archive',
  gz: 'archive',
  tgz: 'archive',
  bz2: 'archive',
  xz: 'archive',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  heic: 'image',
  heif: 'image',
  bmp: 'image',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mkv: 'video',
  avi: 'video',
  m4v: 'video',
  mp3: 'audio',
  m4a: 'audio',
  wav: 'audio',
  ogg: 'audio',
  flac: 'audio',
  aac: 'audio',
};

/** File kind from the name first (what the user sees), then the MIME type. */
export function fileKindOf(name: string, mime?: string): FileKind {
  const byName = EXTENSION_KINDS[fileExtension(name)];
  if (byName) {
    return byName;
  }
  const type = (mime ?? '').toLowerCase().split(';')[0].trim();
  if (type === 'application/pdf') {
    return 'pdf';
  }
  // SVG can carry script; it is never drawn inline, only offered as a file.
  if (type.startsWith('image/') && type !== 'image/svg+xml') {
    return 'image';
  }
  if (type.startsWith('video/')) {
    return 'video';
  }
  if (type.startsWith('audio/')) {
    return 'audio';
  }
  if (type.includes('wordprocessing') || type === 'application/msword') {
    return 'word';
  }
  if (type.includes('spreadsheet') || type.includes('excel') || type === 'text/csv') {
    return 'spreadsheet';
  }
  if (type.includes('presentation') || type.includes('powerpoint')) {
    return 'presentation';
  }
  if (type.includes('zip') || type.includes('compressed') || type.includes('x-tar')) {
    return 'archive';
  }
  return 'other';
}

/** `PDF`, `DOCX` — or null when there is no short extension (the UI says "File"). */
export function fileTypeLabel(name: string): string | null {
  const ext = fileExtension(name);
  return ext && ext.length <= 4 ? ext.toUpperCase() : null;
}

/**
 * `Quarterly-report-2026-final.pdf` → `Quarterly-repo…inal.pdf`.
 * The extension always survives, so the type stays readable when the
 * middle of a long name does not.
 */
export function middleTruncate(name: string, max = 28): string {
  const chars = Array.from(name);
  if (chars.length <= max) {
    return name;
  }
  const ext = fileExtension(name);
  const suffix = ext ? chars.slice(chars.length - ext.length - 1) : [];
  const stem = chars.slice(0, chars.length - suffix.length);
  const budget = Math.max(max - suffix.length - 1, 2);
  if (stem.length <= budget) {
    return name;
  }
  const tail = Math.min(4, Math.floor(budget / 3));
  const head = budget - tail;
  return `${stem.slice(0, head).join('')}…${stem.slice(stem.length - tail).join('')}${suffix.join('')}`;
}

/** 1024-based: `512 B`, `1.5 KB`, `2 MB`, `12 MB`. */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) {
    return `${Math.max(0, Math.round(Number.isFinite(bytes) ? bytes : 0))} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 'B';
  for (const next of units) {
    if (value < 1024) {
      break;
    }
    value /= 1024;
    unit = next;
  }
  let text = value < 10 ? value.toFixed(1) : value.toFixed(0);
  if (text.endsWith('.0')) {
    text = text.slice(0, -2);
  }
  return `${text} ${unit}`;
}

/** Last path component, either separator. */
export function basename(path: string): string {
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

/**
 * `GET /api/agents/{id}/workspace/download?path=…` for a path the server
 * reported. The path goes through unchanged: the server reads a leading `/`
 * as host-absolute and anything else as workspace-relative.
 */
export function workspaceDownloadPath(agentId: string, path: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/workspace/download?path=${encodeURIComponent(
    path.trim(),
  )}`;
}

/**
 * Preview URL for media the server keeps in the workspace. A host-absolute
 * path becomes a `file://` source, which is how the server's own links
 * spell it (`dashboard_media_url`).
 */
export function mediaPreviewForPath(agentId: string, path: string, mime?: string): string {
  const trimmed = path.trim();
  const source = trimmed.startsWith('/') ? `file://${trimmed}` : trimmed;
  return mediaPreviewPath(agentId, source, mime);
}

/** Absolute URL for a server-relative API path. */
export function serverUrl(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Only same-server API paths are fetched with the session token. */
function isApiPath(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/api/');
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Name hidden in a download (`path=`) or preview (`source=`) link. */
function nameFromUrl(url: string): string {
  const query = url.split('?')[1] ?? '';
  const params = new URLSearchParams(query);
  return basename(params.get('path') ?? params.get('source') ?? '');
}

/** 32-bit FNV-1a, hex — a short stable key, not a security boundary. */
export function hashKey(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function kindFromServer(serverKind: string | undefined, name: string, mime?: string): FileKind {
  const kind = fileKindOf(name, mime);
  // An unnamed picture with no MIME still is a picture.
  if (
    kind === 'other' &&
    !mime &&
    (serverKind === 'image' || serverKind === 'video' || serverKind === 'audio')
  ) {
    return serverKind;
  }
  return kind;
}

/**
 * Pictures, video and audio are fetched from `media/preview` (the web
 * console's rule). Documents go through `workspace/download`. SVG stays a
 * document: it is not drawn as an image.
 */
function deliveredUrl(
  agentId: string,
  path: string,
  blockType: string,
  mime: string | undefined,
  kind: FileKind,
): string {
  const normalized = (mime ?? '').toLowerCase().split(';')[0].trim();
  const playable =
    normalized !== 'image/svg+xml' &&
    (kind === 'image' ||
      blockType === 'video' ||
      blockType === 'audio' ||
      normalized.startsWith('video/') ||
      normalized.startsWith('audio/'));
  return playable ? mediaPreviewForPath(agentId, path, mime) : workspaceDownloadPath(agentId, path);
}

/**
 * A live `attachment` frame. Two shapes reach the client:
 * a workspace file (`url` / `preview_url`, optional `path`, `filename`,
 * `mime_type`) or an inline payload (`data` base64 + `mime_type`).
 * Returns null for anything that has neither.
 */
export function chatFileFromFrame(frame: object, agentId: string): ChatFile | null {
  const raw = frame as Record<string, unknown>;
  const mime = str(raw.mime_type);
  const path = str(raw.path);
  const serverKind = str(raw.kind);
  const linked = isApiPath(raw.url)
    ? raw.url
    : isApiPath(raw.preview_url)
      ? raw.preview_url
      : undefined;
  // A non-media file only downloads through `workspace/download`; the
  // preview endpoint serves images and video alone. A download link the
  // server built is kept as is — it names the right agent in a team room.
  const linkedDownload = linked?.includes('/workspace/download?') === true;
  const url =
    serverKind === 'file' && path && !linkedDownload
      ? workspaceDownloadPath(agentId, path)
      : (linked ??
        (path
          ? deliveredUrl(
              agentId,
              path,
              serverKind ?? 'file',
              mime,
              kindFromServer(serverKind, '', mime),
            )
          : undefined));
  const data = str(raw.data);
  if (!url && !data) {
    return null;
  }
  const name = str(raw.filename) ?? (path ? basename(path) : url ? nameFromUrl(url) : '');
  const kind = kindFromServer(serverKind, name, mime);
  const key = path ? `path:${path}` : url ? `url:${url}` : `data:${hashKey(data ?? '')}`;
  const delivery = str(raw.turn_id);
  return {
    key,
    name,
    kind,
    ...(mime ? { mime } : {}),
    ...(url ? { url } : { data }),
    ...(delivery ? { delivery } : {}),
  };
}

const MEDIA_BLOCK_TYPES = new Set(['image', 'file', 'video', 'audio']);

/**
 * Files a history row delivered: tool rows of delivery tools and assistant
 * rows carry `{type, workspace_path, filename?, media_type?}` blocks next
 * to their text (`_append_history_attachments` on the server).
 */
export function chatFilesFromHistory(
  message: Pick<HistoryMessage, 'role' | 'content' | 'id'>,
  agentId: string,
): ChatFile[] {
  if (message.role !== 'tool' && message.role !== 'assistant') {
    return [];
  }
  const delivery = str(message.id);
  const files: ChatFile[] = [];
  for (const raw of message.content as unknown[]) {
    if (typeof raw !== 'object' || raw === null) {
      continue;
    }
    const block = raw as Record<string, unknown>;
    const type = typeof block.type === 'string' ? block.type : '';
    const path = str(block.workspace_path);
    if (!MEDIA_BLOCK_TYPES.has(type) || !path) {
      continue;
    }
    const mime = str(block.media_type);
    const name = str(block.filename) ?? basename(path);
    const kind = kindFromServer(type, name, mime);
    files.push({
      key: `path:${path}`,
      name,
      kind,
      ...(mime ? { mime } : {}),
      url: deliveredUrl(agentId, path, type, mime, kind),
      ...(delivery ? { delivery } : {}),
    });
  }
  return files;
}

/**
 * A file the user attached. Pictures stay thumbnails; this is the card for
 * everything else, opened through the same download path as an assistant file.
 */
export function chatFileFromUserAttachment(
  agentId: string,
  attachment: TurnAttachment,
): ChatFile | null {
  if (attachment.type === 'image') {
    return null;
  }
  const name = attachment.filename ?? basename(attachment.workspace_path);
  const mime = attachment.media_type;
  const linked = attachment.url?.startsWith('/api/') === true ? attachment.url : undefined;
  const url =
    linked?.includes('/workspace/download?') === true
      ? linked
      : attachment.workspace_path
        ? workspaceDownloadPath(agentId, attachment.workspace_path)
        : linked;
  if (!url) {
    return null;
  }
  return {
    key: `path:${attachment.workspace_path || url}`,
    name,
    kind: fileKindOf(name, mime),
    ...(mime ? { mime } : {}),
    url,
  };
}

/** Appends files not already present (same key), keeping order. */
export function mergeChatFiles(
  existing: readonly ChatFile[],
  incoming: readonly ChatFile[],
): ChatFile[] {
  const seen = new Set(existing.map(file => file.key));
  const out = existing.slice();
  for (const file of incoming) {
    if (!seen.has(file.key)) {
      seen.add(file.key);
      out.push(file);
    }
  }
  return out;
}

/** A name safe as one path component in the cache directory. */
export function safeFileName(name: string, fallback: string): string {
  const cleaned = name
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return (cleaned || fallback).slice(0, 120);
}

const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/zip': 'zip',
  'video/mp4': 'mp4',
  'audio/mpeg': 'mp3',
};

/**
 * Name for the cached copy. The system viewer picks the file type from the
 * extension, so an unnamed or extension-less file borrows one from its MIME.
 */
export function cacheFileName(file: Pick<ChatFile, 'name' | 'mime' | 'kind'>): string {
  const ext = MIME_EXTENSIONS[(file.mime ?? '').toLowerCase().split(';')[0].trim()];
  const fallback = file.kind === 'image' ? 'image' : 'file';
  const base = safeFileName(file.name, fallback);
  return ext && !fileExtension(base) ? `${base}.${ext}` : base;
}

/**
 * Cache folder for one delivery of one file, for one account on one server.
 * The download URL names the agent (two agents can both send
 * `outbound/report.pdf`); the delivery keeps a rewritten file from reusing
 * the bytes of an earlier send. Inline payloads are keyed by their content.
 */
export function cacheKeyFor(
  scope: string,
  file: Pick<ChatFile, 'key' | 'url' | 'delivery'>,
): string {
  const source = file.url ? `url:${file.url}` : file.key;
  return `${hashKey(scope)}-${hashKey(`${source}\n${file.delivery ?? ''}`)}`;
}

/** Top folders an expert writes deliverables into, relative to the workspace. */
const MENTIONED_DIRS = [
  'spaces',
  'outbound',
  'inbound',
  'output',
  'outputs',
  'files',
  'documents',
  'docs',
  'data',
  'artifacts',
  'generated',
  'media',
  'uploads',
  'downloads',
  'reports',
  'exports',
  'attachments',
  'shared',
  'tmp',
  'temp',
];

/** Extensions worth a card when merely mentioned; documents and media only. */
const MENTIONED_EXTENSIONS = new Set([
  ...Object.keys(EXTENSION_KINDS),
  'txt',
  'md',
  'markdown',
  'json',
  'html',
  'htm',
  'xml',
  'yaml',
  'yml',
  'toml',
  'epub',
  'mobi',
  'log',
  'svg',
]);

const MENTIONED_PATH = new RegExp(
  String.raw`(?<![\w/.-])(?:\./|workspace/)?((?:${MENTIONED_DIRS.join('|')})(?:/[\w\u4e00-\u9fff\-().\[\]【】（）]+)*?/[\w\u4e00-\u9fff\-()\[\]【】（）]+(?: [\w\u4e00-\u9fff\-()\[\]【】（）]+)*?\.(?:${[...MENTIONED_EXTENSIONS].join('|')}))(?![\w])`,
  'gi',
);

/** Placeholder spellings in instructions and examples, never real files. */
const PLACEHOLDER = /example|sample|placeholder|xxx|your[-_]|\.\.\.|[<>{}$*]/i;

/**
 * Workspace paths an assistant reply merely names, for files that never
 * went through a delivery tool. Conservative on purpose: a known top
 * folder and a whitelisted extension are both required, fenced code
 * blocks and URLs are ignored, and placeholder spellings are rejected.
 * Inline code stays — that is where a real path is usually quoted.
 */
export function mentionedWorkspacePaths(text: string): string[] {
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/https?:\/\/\S+/gi, ' ');
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const match of prose.matchAll(MENTIONED_PATH)) {
    const path = match[1].replace(/\.+$/, '');
    const name = basename(path);
    if (
      !MENTIONED_EXTENSIONS.has(fileExtension(name)) ||
      PLACEHOLDER.test(path) ||
      seen.has(path)
    ) {
      continue;
    }
    seen.add(path);
    paths.push(path);
    if (paths.length >= 12) {
      break;
    }
  }
  return paths;
}

/**
 * Cards for the files a reply mentions, skipping any the turn already
 * delivered (same workspace path, however its card was built).
 */
export function chatFilesFromMentionedPaths(
  agentId: string,
  text: string,
  existing: readonly ChatFile[] = [],
): ChatFile[] {
  const delivered = new Set(
    existing.flatMap(file => {
      const keys = [file.key];
      if (file.url) {
        try {
          keys.push(`path:${decodeURIComponent(file.url)}`);
        } catch {
          // A malformed escape in a server URL only loses this dedupe hint.
        }
      }
      return keys;
    }),
  );
  return mentionedWorkspacePaths(text)
    .filter(
      path => !delivered.has(`path:${path}`) && ![...delivered].some(key => key.includes(path)),
    )
    .map(path => {
      const name = basename(path);
      const kind = fileKindOf(name);
      return {
        key: `path:${path}`,
        name,
        kind,
        url: deliveredUrl(agentId, path, kind === 'image' ? 'image' : 'file', undefined, kind),
        mentioned: true,
      };
    });
}
