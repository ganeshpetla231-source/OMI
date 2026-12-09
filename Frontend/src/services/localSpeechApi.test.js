import { afterEach, describe, expect, it, vi } from 'vitest';

const { convertRecordedAudioToWav } = vi.hoisted(() => ({
  convertRecordedAudioToWav: vi.fn(),
}));
vi.mock('../utils/recordedAudio', () => ({ convertRecordedAudioToWav }));

import { transcribeRecordedAudio } from './localSpeechApi';
import { synthesizeLocalSpeech } from './localSpeechApi';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('local speech API', () => {
  it('sends the selected language to the local voice service', async () => {
    let requestBody;
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return { ok: true, blob: async () => new Blob(['wav']) };
    }));

    await expect(synthesizeLocalSpeech('నమస్కారం', new AbortController().signal, 'te'))
      .resolves.toBeInstanceOf(Blob);
    expect(requestBody).toEqual({ text: 'నమస్కారం', language: 'te' });
  });

  it('sends microphone PCM WAV directly without decoding the browser recording again', async () => {
    let requestForm;
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      requestForm = options.body;
      return {
        ok: true,
        json: async () => ({ transcript: 'Recognized words' }),
      };
    }));
    const wav = new Blob([new Uint8Array(44 + 32_000)], { type: 'audio/wav' });

    await expect(transcribeRecordedAudio(wav, {
      language: 'en-IN',
      prompt: 'JavaScript, array methods, for loop',
    })).resolves.toBe('Recognized words');

    expect(convertRecordedAudioToWav).not.toHaveBeenCalled();
    expect(requestForm.get('audio').type).toBe('audio/wav');
    expect(requestForm.get('audio').name).toBe('answer.wav');
    expect(requestForm.get('language')).toBe('en-IN');
    expect(requestForm.get('prompt')).toBe('JavaScript, array methods, for loop');
  });

  it('still converts recorder blobs that are not already WAV', async () => {
    const webm = new Blob(['recording'], { type: 'audio/webm' });
    const wav = new Blob([new Uint8Array(44 + 32_000)], { type: 'audio/wav' });
    let requestForm;
    convertRecordedAudioToWav.mockResolvedValue(wav);
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      requestForm = options.body;
      return {
        ok: true,
        json: async () => ({ transcript: 'Recognized words' }),
      };
    }));

    await expect(transcribeRecordedAudio(webm)).resolves.toBe('Recognized words');

    expect(convertRecordedAudioToWav).toHaveBeenCalledWith(webm);
    expect(requestForm.get('language')).toBe('auto');
    expect(requestForm.get('prompt')).toBeNull();
  });
});
