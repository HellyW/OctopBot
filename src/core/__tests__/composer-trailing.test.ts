import { composerTrailingControls } from '@/core/composer-trailing';

const base = {
  streaming: false,
  composing: false,
  voiceBusy: false,
  voiceSupported: true,
  hasVoiceMode: true,
};

describe('composerTrailingControls', () => {
  it('idle empty field offers mic and voice mode', () => {
    expect(composerTrailingControls(base)).toEqual({
      stop: false,
      mic: true,
      send: false,
      voiceMode: true,
    });
  });

  it('streaming with an empty field keeps mic beside stop (dictate a supplement)', () => {
    expect(composerTrailingControls({ ...base, streaming: true })).toEqual({
      stop: true,
      mic: true,
      send: false,
      voiceMode: true,
    });
  });

  it('streaming with text keeps mic, stop and send together', () => {
    expect(composerTrailingControls({ ...base, streaming: true, composing: true })).toEqual({
      stop: true,
      mic: true,
      send: true,
      voiceMode: true,
    });
  });

  it('dictating while streaming keeps stop reachable', () => {
    expect(composerTrailingControls({ ...base, streaming: true, voiceBusy: true })).toEqual({
      stop: true,
      mic: true,
      send: false,
      voiceMode: true,
    });
  });

  it('composing while idle keeps mic beside send', () => {
    expect(composerTrailingControls({ ...base, composing: true })).toEqual({
      stop: false,
      mic: true,
      send: true,
      voiceMode: true,
    });
  });

  it('without dictation support the call entry still remains', () => {
    expect(
      composerTrailingControls({
        ...base,
        streaming: true,
        composing: true,
        voiceSupported: false,
      }),
    ).toEqual({ stop: true, mic: false, send: true, voiceMode: true });
  });
});

describe('both voice entries coexist', () => {
  it('mic and voice mode are both present in every state', () => {
    for (const streaming of [false, true]) {
      for (const composing of [false, true]) {
        for (const voiceBusy of [false, true]) {
          const c = composerTrailingControls({ ...base, streaming, composing, voiceBusy });
          expect(c.mic).toBe(true);
          expect(c.voiceMode).toBe(true);
        }
      }
    }
  });
});
