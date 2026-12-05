import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapSpeechRecognitionError, useSpeechRecognition } from './useSpeechRecognition';

const { transcribeRecordedAudio } = vi.hoisted(() => ({ transcribeRecordedAudio: vi.fn() }));
vi.mock('../services/localSpeechApi', () => ({ transcribeRecordedAudio }));
vi.mock('../utils/recordedAudio', () => ({
  convertRecordedAudioToWav: vi.fn(async (blob) => blob),
}));

let recorderInstance;
let mediaDevicesDescriptor;
let onlineDescriptor;

class MockMediaRecorder {
  static isTypeSupported = vi.fn(() => true);

  constructor(stream, options) {
    recorderInstance = this;
    this.stream = stream;
    this.mimeType = options?.mimeType || 'audio/webm';
    this.state = 'inactive';
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['mock audio'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

describe('useSpeechRecognition', () => {
  beforeEach(() => {
    recorderInstance = null;
    mediaDevicesDescriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    onlineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) },
    });
    vi.stubGlobal('MediaRecorder', MockMediaRecorder);
    vi.stubGlobal('AudioContext', function AudioContext() {});
    transcribeRecordedAudio.mockResolvedValue('Hello there');
  });

  afterEach(() => {
    if (mediaDevicesDescriptor) Object.defineProperty(navigator, 'mediaDevices', mediaDevicesDescriptor);
    else delete navigator.mediaDevices;
    if (onlineDescriptor) Object.defineProperty(navigator, 'onLine', onlineDescriptor);
    else delete navigator.onLine;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('records locally and waits for Whisper before returning the final transcript', async () => {
    const { result } = renderHook(() => useSpeechRecognition());
    let started;
    await act(async () => { started = await result.current.start(); });

    expect(started).toBe(true);
    expect(recorderInstance.state).toBe('recording');
    expect(result.current.listening).toBe(true);

    let stopped;
    await act(async () => { stopped = await result.current.stop(); });
    expect(transcribeRecordedAudio).toHaveBeenCalledOnce();
    expect(stopped.transcript).toBe('Hello there');
    expect(stopped.voiceMetrics.wordCount).toBe(2);
    expect(result.current.listening).toBe(false);
  });

  it('maps local recording errors and remains usable without internet', async () => {
    expect(mapSpeechRecognitionError('NotAllowedError')).toBe('unknown');
    expect(mapSpeechRecognitionError('audio-capture')).toBe('audioCapture');
    expect(mapSpeechRecognitionError('unexpected')).toBe('unknown');

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    const { result } = renderHook(() => useSpeechRecognition());
    let started;
    await act(async () => { started = await result.current.start(); });
    expect(started).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it('reports denied microphone access rather than silently failing', async () => {
    navigator.mediaDevices.getUserMedia.mockRejectedValueOnce(
      Object.assign(new Error('Microphone permission denied.'), { name: 'NotAllowedError' }),
    );
    const { result } = renderHook(() => useSpeechRecognition());
    let started;
    await act(async () => { started = await result.current.start(); });
    expect(started).toBe(false);
    expect(result.current.error).toBe('notAllowed');
    expect(result.current.errorMessage).toBe('Microphone permission denied.');
  });
});
