import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSpeechSynthesis } from './useSpeechSynthesis';

const { synthesizeLocalSpeech } = vi.hoisted(() => ({ synthesizeLocalSpeech: vi.fn() }));
vi.mock('../services/localSpeechApi', () => ({ synthesizeLocalSpeech }));

let audioInstance;

class MockAudio {
  constructor(url) {
    audioInstance = this;
    this.url = url;
    this.paused = false;
    this.playbackRate = 1;
  }

  play = vi.fn(async () => { this.paused = false; });
  pause = vi.fn(() => { this.paused = true; });
}

describe('useSpeechSynthesis', () => {
  beforeEach(() => {
    audioInstance = null;
    vi.stubGlobal('Audio', MockAudio);
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:local-speech'),
      revokeObjectURL: vi.fn(),
    });
    synthesizeLocalSpeech.mockResolvedValue(new Blob(['wav']));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('uses the local speech endpoint and resolves when playback ends', async () => {
    const { result } = renderHook(() => useSpeechSynthesis({ language: 'en', rate: 1.2 }));
    let spoken;
    act(() => { spoken = result.current.speak('Tell me about yourself.'); });

    await waitFor(() => expect(audioInstance).not.toBeNull());
    expect(synthesizeLocalSpeech).toHaveBeenCalledWith(
      'Tell me about yourself.',
      expect.objectContaining({ aborted: false }),
    );
    expect(audioInstance.playbackRate).toBe(1.2);
    await act(async () => { audioInstance.onended(); });
    await expect(spoken).resolves.toBe(true);
    expect(result.current.speaking).toBe(false);
  });

  it('does not request an unsupported non-English Piper voice', async () => {
    const { result } = renderHook(() => useSpeechSynthesis({ language: 'te' }));
    await expect(result.current.speak('నమస్కారం')).resolves.toBe(false);
    await waitFor(() => expect(result.current.error).toBe('voiceUnavailable'));
    expect(synthesizeLocalSpeech).not.toHaveBeenCalled();
  });
});
