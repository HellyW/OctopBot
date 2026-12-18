import { MicGate, pcm16Rms, sensitivityProfile } from '../mic-gate';

const SAMPLES = 8;

/** A constant PCM16LE frame. RMS is `abs(sample) / 32768`. */
function frame(sample: number): string {
  const bytes = new Uint8Array(SAMPLES * 2);
  for (let index = 0; index < SAMPLES; index += 1) {
    const value = sample < 0 ? sample + 0x10000 : sample;
    bytes[index * 2] = value & 0xff;
    bytes[index * 2 + 1] = (value >> 8) & 0xff;
  }
  return encode(bytes);
}

function encode(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = index + 1 < bytes.length ? (bytes[index + 1] ?? 0) : 0;
    const c = index + 2 < bytes.length ? (bytes[index + 2] ?? 0) : 0;
    const chunk = (a << 16) | (b << 8) | c;
    out += alphabet[(chunk >> 18) & 63];
    out += alphabet[(chunk >> 12) & 63];
    out += index + 1 < bytes.length ? alphabet[(chunk >> 6) & 63] : '=';
    out += index + 2 < bytes.length ? alphabet[chunk & 63] : '=';
  }
  return out;
}

describe('pcm16Rms', () => {
  it('reads a known sample', () => {
    expect(pcm16Rms('AAE=')).toBeCloseTo(256 / 32768);
    expect(pcm16Rms(frame(0))).toBe(0);
    expect(pcm16Rms(frame(656))).toBeCloseTo(656 / 32768);
  });

  it('rejects a frame that is not base64', () => {
    expect(pcm16Rms('!!!!')).toBeNull();
    expect(pcm16Rms('A')).toBeNull();
  });
});

describe('MicGate', () => {
  const loud = frame(2000); // ~0.061 RMS
  const mid = frame(800); // ~0.024 RMS (between closeRms=0.015 and openRms=0.03)
  const quiet = frame(100); // ~0.003 RMS
  const gate = (attackFrames = 1) =>
    new MicGate({ openRms: 0.03, closeRms: 0.015, preroll: 2, holdFrames: 2, attackFrames });

  it('drops quiet frames', () => {
    const mic = gate();
    const first = mic.push(quiet);
    const second = mic.push(quiet);
    const third = mic.push(quiet);
    expect(first.audible).toBe(false);
    expect(second.audible).toBe(false);
    expect(third.audible).toBe(false);
    expect(pcm16Rms(third.pcm)).toBe(0);
  });

  it('sends the look-ahead once speech opens the gate', () => {
    const mic = gate();
    expect(mic.push(quiet).audible).toBe(false);
    expect(mic.push(loud).audible).toBe(false);
    const onset = mic.push(loud);
    expect(onset).toEqual({ pcm: quiet, audible: true });
    expect(mic.push(loud).pcm).toBe(loud);
  });

  it('requires consecutive loud frames for attack confirmation before opening', () => {
    const mic = gate(2);
    // Preroll buffer fills with a single loud spike followed by quiet — must stay closed.
    expect(mic.push(quiet).audible).toBe(false);
    expect(mic.push(loud).audible).toBe(false);
    expect(mic.push(quiet).audible).toBe(false);
    expect(mic.push(quiet).audible).toBe(false);

    // Two consecutive loud frames confirm speech and open the gate with preroll.
    expect(mic.push(loud).audible).toBe(false);
    const opened = mic.push(loud);
    expect(opened.audible).toBe(true);
    expect(opened.pcm).toBe(quiet);
  });

  it('uses hysteresis to stay open above closeRms and closes after holdFrames below it', () => {
    const mic = gate(1);
    mic.push(loud);
    mic.push(loud);
    mic.push(loud);
    // Mid-level audio (>= closeRms 0.015, < openRms 0.03) keeps the gate open indefinitely.
    expect(mic.push(mid).audible).toBe(true);
    expect(mic.push(mid).audible).toBe(true);
    expect(mic.push(mid).audible).toBe(true);

    // Drops below closeRms: holds for 2 frames then closes.
    expect(mic.push(quiet).audible).toBe(true);
    expect(mic.push(quiet).audible).toBe(true);
    const closed = mic.push(quiet);
    expect(closed.audible).toBe(false);
    expect(pcm16Rms(closed.pcm)).toBe(0);

    // Once closed, mid-level audio below openRms does not re-open it.
    expect(mic.push(mid).audible).toBe(false);
  });

  it('forgets buffered speech, hold and attack streak on reset', () => {
    const mic = gate(2);
    mic.push(loud);
    mic.push(loud);
    mic.reset();
    expect(mic.push(quiet).audible).toBe(false);
    expect(mic.push(quiet).audible).toBe(false);
    const afterReset = mic.push(quiet);
    expect(afterReset.audible).toBe(false);
    expect(afterReset.pcm).not.toBe(loud);

    // A single loud frame after reset should not immediately open with attackFrames=2.
    expect(mic.push(loud).audible).toBe(false);
  });

  it('lets an undecodable frame through', () => {
    const mic = gate();
    expect(mic.push('!!!!')).toEqual({ pcm: '!!!!', audible: true });
  });
});

describe('sensitivityProfile', () => {
  it('orders gate floors and VAD thresholds from low to high sensitivity', () => {
    const low = sensitivityProfile('low');
    const medium = sensitivityProfile('medium');
    const high = sensitivityProfile('high');

    expect(low.gate.openRms).toBeGreaterThan(medium.gate.openRms);
    expect(medium.gate.openRms).toBeGreaterThan(high.gate.openRms);
    expect(low.vadThreshold).toBeGreaterThan(medium.vadThreshold);
    expect(medium.vadThreshold).toBeGreaterThan(high.vadThreshold);
  });
});
