import { fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OmiAvatar } from './OmiAvatar';
import { fetchInterviewerAudio } from '../../services/api/interviewerApi';

vi.mock('../../services/api/interviewerApi', () => ({
  fetchInterviewerAudio: vi.fn(),
}));

describe('OmiAvatar speech playback', () => {
  let audioContext;
  let resolveAudioFetch;

  beforeEach(() => {
    vi.clearAllMocks();
    audioContext = null;
    const NativeURL = URL;
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('URL', Object.assign(class extends NativeURL {}, {
      createObjectURL: vi.fn(() => 'blob:interviewer-audio'),
      revokeObjectURL: vi.fn(),
    }));
    vi.stubGlobal('AudioContext', class {
      constructor() {
        this.state = 'suspended';
        this.currentTime = 0;
        this.destination = {};
        this.sources = [];
        audioContext = this;
      }

      resume() {
        this.state = 'running';
        return Promise.resolve();
      }

      decodeAudioData() {
        return Promise.resolve({});
      }

      createBufferSource() {
        const source = {
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(() => window.setTimeout(() => source.onended?.(), 0)),
          stop: vi.fn(),
        };
        this.sources.push(source);
        return source;
      }

      createAnalyser() {
        return {
          fftSize: 256,
          connect: vi.fn(),
          disconnect: vi.fn(),
          getByteTimeDomainData: vi.fn(),
        };
      }

      close() {
        this.state = 'closed';
        return Promise.resolve();
      }
    });
    fetchInterviewerAudio.mockReturnValue(new Promise((resolve) => {
      resolveAudioFetch = resolve;
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('unlocks audio from a user gesture and plays fetched speech through the audio context', async () => {
    const onAudioError = vi.fn();
    render(<OmiAvatar onAudioError={onAudioError} speechQueue={[{
      audioUrl: '/api/interviewer/audio/answer.wav',
      mouthCues: [],
    }]} />);

    fireEvent.pointerDown(window);
    await waitFor(() => expect(audioContext?.state).toBe('running'));

    resolveAudioFetch({ arrayBuffer: async () => new ArrayBuffer(8) });

    await waitFor(() => expect(audioContext.sources[0].start).toHaveBeenCalledOnce());
    expect(onAudioError).not.toHaveBeenCalled();
  });
});
