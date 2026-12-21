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
      voiceMode: false,
    });
  });

  it('streaming with text keeps mic, stop and send together', () => {
    expect(composerTrailingControls({ ...base, streaming: true, composing: true })).toEqual({
      stop: true,
      mic: true,
      send: true,
      voiceMode: false,
    });
  });

  it('dictating while streaming keeps stop reachable', () => {
    expect(composerTrailingControls({ ...base, streaming: true, voiceBusy: true })).toEqual({
      stop: true,
      mic: true,
      send: false,
      voiceMode: false,
    });
  });

  it('composing while idle keeps mic beside send', () => {
    expect(composerTrailingControls({ ...base, composing: true })).toEqual({
      stop: false,
      mic: true,
      send: true,
      voiceMode: false,
    });
  });

  it('without voice support only stop/send remain', () => {
    expect(
      composerTrailingControls({
        ...base,
        streaming: true,
        composing: true,
        voiceSupported: false,
      }),
    ).toEqual({ stop: true, mic: false, send: true, voiceMode: false });
  });
});
