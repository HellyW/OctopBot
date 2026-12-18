/**
 * Uplink noise gate. Frames quieter than the opening floor (with short attack
 * confirmation, hysteresis, look-ahead preroll and hangover hold) are replaced
 * with silence before they reach the model.
 *
 * One frame in, one frame out, so the model's 40 ms timing stays intact.
 */

export type CallSensitivity = 'low' | 'medium' | 'high';

export const DEFAULT_CALL_SENSITIVITY: CallSensitivity = 'medium';

/** Open the gate at this PCM16 RMS (full scale is 1). About −30 dBFS. */
export const MIC_OPEN_RMS = 0.03;
/** Frames held back so the consonant that opens a word is still sent. 3 × 40 ms. */
export const MIC_PREROLL_FRAMES = 3;
/** Quiet frames still sent after speech drops under the floor. 8 × 40 ms. */
export const MIC_HOLD_FRAMES = 8;
/** Consecutive loud frames required to open the gate from closed. 2 × 40 ms. */
export const MIC_ATTACK_FRAMES = 2;

export interface MicGateOptions {
  /** RMS threshold required to open the gate from closed. */
  openRms: number;
  /** Hysteresis threshold to keep the gate open once open (defaults to `openRms * 0.6`). */
  closeRms?: number;
  /** Look-ahead frames buffered so word onsets are preserved. */
  preroll?: number;
  /** Quiet frames still passed after speech drops below `closeRms`. */
  holdFrames?: number;
  /** Consecutive frames >= `openRms` needed to open the gate from closed. */
  attackFrames?: number;
}

export interface SensitivityProfile {
  gate: MicGateOptions;
  vadThreshold: number;
}

const SENSITIVITY_PROFILES: Record<CallSensitivity, SensitivityProfile> = {
  low: {
    gate: { openRms: 0.045, closeRms: 0.025, attackFrames: 2, preroll: 3, holdFrames: 8 },
    vadThreshold: 0.8,
  },
  medium: {
    gate: { openRms: 0.03, closeRms: 0.018, attackFrames: 2, preroll: 3, holdFrames: 8 },
    vadThreshold: 0.7,
  },
  high: {
    gate: { openRms: 0.018, closeRms: 0.012, attackFrames: 1, preroll: 3, holdFrames: 8 },
    vadThreshold: 0.55,
  },
};

export function sensitivityProfile(level: CallSensitivity): SensitivityProfile {
  return SENSITIVITY_PROFILES[level];
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const DECODE = new Uint8Array(128);
for (let index = 0; index < ALPHABET.length; index += 1) {
  DECODE[ALPHABET.charCodeAt(index)] = index;
}

/** PCM16LE RMS, 0…1 of full scale. Null when `value` is not base64. */
export function pcm16Rms(value: string): number | null {
  const bytes = decodeBase64(value);
  if (!bytes) {
    return null;
  }
  const count = bytes.length >> 1;
  if (count === 0) {
    return 0;
  }
  let sum = 0;
  for (let index = 0; index < count; index += 1) {
    const low = bytes[index * 2] ?? 0;
    const high = bytes[index * 2 + 1] ?? 0;
    let sample = low | (high << 8);
    if (sample >= 0x8000) {
      sample -= 0x10000;
    }
    sum += sample * sample;
  }
  return Math.sqrt(sum / count) / 32768;
}

export interface GatedFrame {
  pcm: string;
  /** False when this frame was replaced with silence. */
  audible: boolean;
}

export class MicGate {
  private readonly openRms: number;
  private readonly closeRms: number;
  private readonly preroll: number;
  private readonly holdFrames: number;
  private readonly attackFrames: number;
  private readonly pending: string[] = [];
  private hold = 0;
  private streak = 0;
  private isOpen = false;
  private readonly silence = new Map<number, string>();

  constructor(options: MicGateOptions = sensitivityProfile(DEFAULT_CALL_SENSITIVITY).gate) {
    this.openRms = options.openRms;
    this.closeRms = options.closeRms ?? options.openRms * 0.6;
    this.preroll = options.preroll ?? MIC_PREROLL_FRAMES;
    this.holdFrames = options.holdFrames ?? MIC_HOLD_FRAMES;
    this.attackFrames = Math.max(1, options.attackFrames ?? MIC_ATTACK_FRAMES);
  }

  reset(): void {
    this.pending.length = 0;
    this.hold = 0;
    this.streak = 0;
    this.isOpen = false;
  }

  /** The frame to send now. The first `preroll` calls return silence while the look-ahead fills. */
  push(pcm: string): GatedFrame {
    const rms = pcm16Rms(pcm);
    if (rms === null) {
      return { pcm, audible: true };
    }
    this.pending.push(pcm);
    if (this.isOpen) {
      if (rms >= this.closeRms) {
        this.hold = this.holdFrames;
      } else if (this.hold > 0) {
        this.hold -= 1;
      } else {
        this.isOpen = false;
        this.streak = 0;
      }
    } else if (rms >= this.openRms) {
      this.streak += 1;
      if (this.streak >= this.attackFrames) {
        this.isOpen = true;
        this.hold = this.holdFrames;
        this.streak = 0;
      }
    } else {
      this.streak = 0;
    }
    if (this.pending.length <= this.preroll) {
      return { pcm: this.zeros(pcm), audible: false };
    }
    const delayed = this.pending.shift() ?? pcm;
    return this.isOpen ? { pcm: delayed, audible: true } : { pcm: this.zeros(pcm), audible: false };
  }

  private zeros(pcm: string): string {
    const length = base64ByteLength(pcm);
    const cached = this.silence.get(length);
    if (cached) {
      return cached;
    }
    const frame = encodeBase64(new Uint8Array(length));
    this.silence.set(length, frame);
    return frame;
  }
}

function base64ByteLength(value: string): number {
  if (value.length === 0) {
    return 0;
  }
  let padding = 0;
  if (value.endsWith('==')) {
    padding = 2;
  } else if (value.endsWith('=')) {
    padding = 1;
  }
  return Math.max(0, Math.floor((value.length * 3) / 4) - padding);
}

/** A base64 sextet, or null when the character is not in the alphabet. `=` is 0 when padding is allowed. */
function sextet(charCode: number, allowPadding: boolean): number | null {
  if (allowPadding && charCode === 61) {
    return 0;
  }
  if (charCode > 127) {
    return null;
  }
  const value = DECODE[charCode];
  if (value === undefined || (value === 0 && charCode !== 65)) {
    return null;
  }
  return value;
}

function decodeBase64(value: string): Uint8Array | null {
  if (value.length === 0 || value.length % 4 === 1) {
    return null;
  }
  let padding = 0;
  if (value.endsWith('==')) {
    padding = 2;
  } else if (value.endsWith('=')) {
    padding = 1;
  }
  const out = new Uint8Array(Math.floor((value.length * 3) / 4) - padding);
  let at = 0;
  for (let index = 0; index < value.length; index += 4) {
    const av = sextet(value.charCodeAt(index), false);
    const bv = sextet(value.charCodeAt(index + 1), false);
    const cv = sextet(value.charCodeAt(index + 2), true);
    const dv = sextet(value.charCodeAt(index + 3), true);
    if (av === null || bv === null || cv === null || dv === null) {
      return null;
    }
    const chunk = (av << 18) | (bv << 12) | (cv << 6) | dv;
    if (at < out.length) {
      out[at] = (chunk >> 16) & 0xff;
      at += 1;
    }
    if (at < out.length) {
      out[at] = (chunk >> 8) & 0xff;
      at += 1;
    }
    if (at < out.length) {
      out[at] = chunk & 0xff;
      at += 1;
    }
  }
  return out;
}

function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = index + 1 < bytes.length ? (bytes[index + 1] ?? 0) : 0;
    const c = index + 2 < bytes.length ? (bytes[index + 2] ?? 0) : 0;
    const chunk = (a << 16) | (b << 8) | c;
    out += ALPHABET[(chunk >> 18) & 63] ?? '';
    out += ALPHABET[(chunk >> 12) & 63] ?? '';
    out += index + 1 < bytes.length ? (ALPHABET[(chunk >> 6) & 63] ?? '') : '=';
    out += index + 2 < bytes.length ? (ALPHABET[chunk & 63] ?? '') : '=';
  }
  return out;
}
