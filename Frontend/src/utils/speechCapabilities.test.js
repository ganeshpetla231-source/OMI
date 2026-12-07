import { describe, expect, it } from 'vitest';
import {
  getSpeechCapabilities,
} from './speechCapabilities';

describe('speech capabilities', () => {
  it('requires local recording, audio playback, and microphone access but not internet', () => {
    class AudioContext {}
    AudioContext.prototype.createMediaStreamSource = () => {};
    AudioContext.prototype.createScriptProcessor = () => {};
    const scope = {
      AudioContext,
      Audio: function Audio() {},
      URL: { createObjectURL() {} },
      navigator: {
        onLine: true,
        mediaDevices: { getUserMedia() {} },
      },
    };

    expect(getSpeechCapabilities(scope)).toMatchObject({
      recognition: true,
      synthesis: true,
      microphone: true,
      online: true,
      voice: true,
    });
    expect(getSpeechCapabilities({ ...scope, navigator: { ...scope.navigator, onLine: false } }))
      .toMatchObject({ online: false, voice: true });
  });
});
