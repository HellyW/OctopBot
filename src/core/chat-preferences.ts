/**
 * Chat preferences — device-local reader settings for the conversation
 * screen. Pure: the provider owns storage, this module owns the shape, the
 * defaults and tolerant parsing of whatever was stored before.
 */

export type ChatTextSize = 'standard' | 'large' | 'larger';

/** Display order of the text-size choices. */
export const CHAT_TEXT_SIZES: readonly ChatTextSize[] = ['standard', 'large', 'larger'];

export type SpeechSpeed = 'slow' | 'normal' | 'fast';

/** Display order of the speaking-speed choices. */
export const SPEECH_SPEEDS: readonly SpeechSpeed[] = ['slow', 'normal', 'fast'];

/**
 * Main-chat avatar: follow the executing expert (default), pin one expert's
 * avatar, or a photo picked on this device (copied into app storage).
 */
export type MainChatAvatar =
  { kind: 'default' } | { kind: 'expert'; expertId: string } | { kind: 'photo'; uri: string };

export interface ChatPreferences {
  /** Haptics as a reply starts, finishes or asks for a decision. */
  replyHaptics: boolean;
  /** Open the thinking / tool trace of each reply without a tap. */
  expandThinking: boolean;
  /** Message text size on top of the system text size. */
  textSize: ChatTextSize;
  /** Read each reply aloud as it finishes, while its conversation is on screen. */
  readRepliesAloud: boolean;
  /** How fast the server voice reads replies. */
  speechSpeed: SpeechSpeed;
  /**
   * One main chat (主聊) as the entry point: messages are routed to experts
   * automatically. Off restores picking an expert per conversation.
   */
  mainChatEnabled: boolean;
  /**
   * Default main-chat expert: it classifies and routes main-chat messages and
   * answers whatever no other expert fits. Null = the server's `main`.
   */
  mainChatExpertId: string | null;
  /**
   * Default routing classifier expert (alpha.84): only assigns main-chat
   * messages. Null = the dedicated auto-created classifier expert.
   */
  mainChatClassifierExpertId: string | null;
  /**
   * Default space-builder expert (alpha.84): only implements space
   * briefs. Null = the dedicated auto-created space expert.
   */
  mainChatSpaceExpertId: string | null;
  /** Main-chat avatar choice; device-local like the rest. */
  mainChatAvatar: MainChatAvatar;
}

export const DEFAULT_CHAT_PREFERENCES: ChatPreferences = {
  replyHaptics: true,
  expandThinking: false,
  textSize: 'standard',
  readRepliesAloud: false,
  speechSpeed: 'normal',
  mainChatEnabled: true,
  mainChatExpertId: null,
  mainChatClassifierExpertId: null,
  mainChatSpaceExpertId: null,
  mainChatAvatar: { kind: 'default' },
};

/** Storage key for the serialized preferences. */
export const CHAT_PREFERENCES_KEY = 'chat.preferences';

/**
 * Multiplier applied to message text for each size. The OS font scale
 * (Dynamic Type) still applies on top, so the two compose.
 */
const TEXT_SCALE: Record<ChatTextSize, number> = {
  standard: 1,
  large: 1.12,
  larger: 1.24,
};

export function chatTextScale(size: ChatTextSize): number {
  return TEXT_SCALE[size];
}

/** `speed` sent to `POST /api/voice/tts` (the server accepts 0.5–2.0). */
const SPEECH_RATE: Record<SpeechSpeed, number> = {
  slow: 0.85,
  normal: 1,
  fast: 1.2,
};

export function speechRate(speed: SpeechSpeed): number {
  return SPEECH_RATE[speed];
}

function isSpeechSpeed(value: unknown): value is SpeechSpeed {
  return typeof value === 'string' && (SPEECH_SPEEDS as readonly string[]).includes(value);
}

function parseMainChatAvatar(value: unknown): MainChatAvatar {
  if (typeof value !== 'object' || value === null) {
    return DEFAULT_CHAT_PREFERENCES.mainChatAvatar;
  }
  const stored = value as Record<string, unknown>;
  if (stored.kind === 'expert' && typeof stored.expertId === 'string' && stored.expertId) {
    return { kind: 'expert', expertId: stored.expertId };
  }
  if (stored.kind === 'photo' && typeof stored.uri === 'string' && stored.uri) {
    return { kind: 'photo', uri: stored.uri };
  }
  return DEFAULT_CHAT_PREFERENCES.mainChatAvatar;
}

function isTextSize(value: unknown): value is ChatTextSize {
  return typeof value === 'string' && (CHAT_TEXT_SIZES as readonly string[]).includes(value);
}

/**
 * Reads stored preferences. Missing, malformed or partial data falls back
 * field by field to the defaults, so a newer or older build never loses the
 * settings it does understand.
 */
export function parseChatPreferences(raw: string | null | undefined): ChatPreferences {
  if (!raw) {
    return DEFAULT_CHAT_PREFERENCES;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return DEFAULT_CHAT_PREFERENCES;
  }
  if (typeof data !== 'object' || data === null) {
    return DEFAULT_CHAT_PREFERENCES;
  }
  const stored = data as Record<string, unknown>;
  return {
    replyHaptics:
      typeof stored.replyHaptics === 'boolean'
        ? stored.replyHaptics
        : DEFAULT_CHAT_PREFERENCES.replyHaptics,
    expandThinking:
      typeof stored.expandThinking === 'boolean'
        ? stored.expandThinking
        : DEFAULT_CHAT_PREFERENCES.expandThinking,
    textSize: isTextSize(stored.textSize) ? stored.textSize : DEFAULT_CHAT_PREFERENCES.textSize,
    readRepliesAloud:
      typeof stored.readRepliesAloud === 'boolean'
        ? stored.readRepliesAloud
        : DEFAULT_CHAT_PREFERENCES.readRepliesAloud,
    speechSpeed: isSpeechSpeed(stored.speechSpeed)
      ? stored.speechSpeed
      : DEFAULT_CHAT_PREFERENCES.speechSpeed,
    mainChatEnabled:
      typeof stored.mainChatEnabled === 'boolean'
        ? stored.mainChatEnabled
        : DEFAULT_CHAT_PREFERENCES.mainChatEnabled,
    mainChatExpertId:
      typeof stored.mainChatExpertId === 'string' && stored.mainChatExpertId
        ? stored.mainChatExpertId
        : null,
    mainChatClassifierExpertId:
      typeof stored.mainChatClassifierExpertId === 'string' && stored.mainChatClassifierExpertId
        ? stored.mainChatClassifierExpertId
        : null,
    mainChatSpaceExpertId:
      typeof stored.mainChatSpaceExpertId === 'string' && stored.mainChatSpaceExpertId
        ? stored.mainChatSpaceExpertId
        : null,
    mainChatAvatar: parseMainChatAvatar(stored.mainChatAvatar),
  };
}

export function serializeChatPreferences(preferences: ChatPreferences): string {
  return JSON.stringify(preferences);
}

/** What a preferences change produces: the values to show, and to store. */
export interface ChatPreferencesChange {
  value: ChatPreferences;
  /** Set when these values should be written to storage; null otherwise. */
  persist: ChatPreferences | null;
}

export interface ChatPreferencesState {
  /** The stored read finished: `raw` is what it returned, null on failure. */
  load: (raw: string | null | undefined) => ChatPreferencesChange;
  /** The user changed something. */
  update: (patch: Partial<ChatPreferences>) => ChatPreferencesChange;
}

/**
 * Preferences as the provider sees them across the stored read. Changes made
 * before the read finishes are queued and laid over the stored values when
 * they arrive, so a quick toggle on launch neither is lost nor resets the
 * other saved settings to defaults; nothing is written until then.
 */
export function createChatPreferencesState(): ChatPreferencesState {
  let current = DEFAULT_CHAT_PREFERENCES;
  // Changes waiting for the stored values; null once they have arrived.
  let pending: Partial<ChatPreferences> | null = {};

  return {
    load: raw => {
      if (pending === null) {
        return { value: current, persist: null };
      }
      const queued = pending;
      pending = null;
      current = { ...parseChatPreferences(raw), ...queued };
      return { value: current, persist: Object.keys(queued).length > 0 ? current : null };
    },
    update: patch => {
      current = { ...current, ...patch };
      if (pending !== null) {
        pending = { ...pending, ...patch };
        return { value: current, persist: null };
      }
      return { value: current, persist: current };
    },
  };
}
