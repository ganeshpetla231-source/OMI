import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapSpeechRecognitionError, useSpeechRecognition } from './useSpeechRecognition';

const { transcribeRecordedAudio } = vi.hoisted(() => ({ transcribeRecordedAudio: vi.fn() }));
vi.mock('../services/localSpeechApi', () => ({ transcribeRecordedAudio }));

let processorInstance;
let mediaDevicesDescriptor;
let onlineDescriptor;

function createAudioNode() {
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    gain: { value: 1 },
    onaudioprocess: null,
  };
}

class MockAudioContext {
  constructor() {
    this.sampleRate = 48000;
    this.state = 'running';
    this.destination = createAudioNode();
  }

  resume = vi.fn(async () => {});

  createMediaStreamSource() {
    return createAudioNode();
  }

  createScriptProcessor() {
    processorInstance = createAudioNode();
    return processorInstance;
  }

  createGain = vi.fn(() => createAudioNode());

  close = vi.fn(async () => {
    this.state = 'closed';
  });
}

describe('useSpeechRecognition', () => {
  beforeEach(() => {
    processorInstance = null;
    mediaDevicesDescriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    onlineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) },
    });
    vi.stubGlobal('AudioContext', MockAudioContext);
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

  it('captures PCM as WAV and waits for local transcription before returning the transcript', async () => {
    const transcriptionContext = 'JavaScript, array methods, for loop, programming code';
    const { result } = renderHook(() => useSpeechRecognition({
      language: 'en-IN',
      prompt: transcriptionContext,
    }));
    let started;
    await act(async () => { started = await result.current.start(); });

    expect(started).toBe(true);
    expect(result.current.listening).toBe(true);
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true },
        autoGainControl: { ideal: true },
      },
    });

    const samples = new Float32Array(48_000).fill(0.25);
    await act(async () => {
      processorInstance.onaudioprocess({
        inputBuffer: { getChannelData: vi.fn(() => samples) },
        outputBuffer: { getChannelData: vi.fn(() => new Float32Array(samples.length)) },
      });
    });

    let stopped;
    await act(async () => { stopped = await result.current.stop(); });
    expect(transcribeRecordedAudio).toHaveBeenCalledOnce();
    const wav = transcribeRecordedAudio.mock.calls[0][0];
    expect(transcribeRecordedAudio).toHaveBeenCalledWith(wav, {
      language: 'en-IN',
      prompt: transcriptionContext,
    });
    expect(wav.type).toBe('audio/wav');
    expect(wav.size).toBe(44 + 16_000 * 2);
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

  it('automatically stops after speech and sends the locally transcribed result to its callback', async () => {
    const onAutoStop = vi.fn();
    const { result } = renderHook(() => useSpeechRecognition({ autoStopOnSilence: true, onAutoStop }));
    await act(async () => { await result.current.start(); });

    const speech = new Float32Array(4096).fill(0.25);
    const silence = new Float32Array(4096);
    const processAudio = (samples) => processorInstance.onaudioprocess({
      inputBuffer: { getChannelData: vi.fn(() => samples) },
      outputBuffer: { getChannelData: vi.fn(() => new Float32Array(samples.length)) },
    });
    act(() => processAudio(speech));
    act(() => processAudio(silence));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_600)); });

    expect(result.current.listening).toBe(false);
    expect(onAutoStop).toHaveBeenCalledWith(expect.objectContaining({ transcript: 'Hello there' }));
  });
});
