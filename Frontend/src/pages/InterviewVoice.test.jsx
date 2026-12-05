import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../context/AuthContext';
import { LanguageProvider } from '../context/LanguageContext';
import { answersApi } from '../services/api/answersApi';
import { interviewsApi } from '../services/api/interviewsApi';
import { getInterviewSnapshot, saveInterviewSnapshot } from '../services/offline/localInterviewStore';
import InterviewPage from './InterviewPage';

const { synthesizeLocalSpeech, transcribeRecordedAudio } = vi.hoisted(() => ({
  synthesizeLocalSpeech: vi.fn(),
  transcribeRecordedAudio: vi.fn(),
}));
vi.mock('../services/localSpeechApi', () => ({ synthesizeLocalSpeech, transcribeRecordedAudio }));
vi.mock('../utils/recordedAudio', () => ({
  convertRecordedAudioToWav: vi.fn(async (blob) => blob),
}));
vi.mock('../services/api/interviewsApi', () => ({
  interviewsApi: {
    get: vi.fn(),
    update: vi.fn(),
    start: vi.fn(),
    pause: vi.fn(),
    complete: vi.fn(),
  },
}));
vi.mock('../services/api/answersApi', () => ({
  answersApi: { list: vi.fn(), submit: vi.fn(), evaluate: vi.fn() },
}));
vi.mock('../services/offline/localInterviewStore', () => ({
  getInterviewIdMapping: vi.fn().mockResolvedValue(null),
  getInterviewSnapshot: vi.fn(),
  saveInterviewSnapshot: vi.fn(),
}));

const interview = {
  id: 'voice-interview-1',
  category: 'general',
  jobRole: 'Any role',
  difficulty: 'beginner',
  duration: 5,
  questions: [
    { questionId: 'question-1', text: 'Describe a challenge you solved.', skill: 'Problem solving' },
    { questionId: 'question-2', text: 'How do you organize your work?', skill: 'Organization' },
  ],
  status: 'in_progress',
  currentIndex: 0,
  elapsedSeconds: 0,
  startedAt: new Date().toISOString(),
  lastResumedAt: new Date().toISOString(),
  mode: 'voice',
  practiceType: 'practice',
  style: 'standard',
  language: 'en',
};

let originalMediaDevices;
let recorder;
let audio;

class MockMediaRecorder {
  static isTypeSupported = () => true;

  constructor(_stream, options) {
    recorder = this;
    this.mimeType = options?.mimeType || 'audio/webm';
    this.state = 'inactive';
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['recorded audio'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

class MockAudio {
  constructor(url) {
    audio = this;
    this.url = url;
    this.paused = false;
  }

  play = vi.fn(async () => { this.paused = false; });
  pause = vi.fn(() => { this.paused = true; });
}

function renderVoiceInterview() {
  const router = createMemoryRouter([
    { path: '/interview/:id', element: <InterviewPage /> },
    { path: '/dashboard', element: <h1>Dashboard</h1> },
  ], {
    initialEntries: [{ pathname: `/interview/${interview.id}`, state: { interview, enterInterview: true } }],
  });
  render(
    <AuthContext.Provider value={{ user: null }}>
      <LanguageProvider>
        <RouterProvider router={router} />
      </LanguageProvider>
    </AuthContext.Provider>,
  );
}

describe('voice interview flow', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    recorder = null;
    audio = null;
    originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) },
    });
    vi.stubGlobal('MediaRecorder', MockMediaRecorder);
    vi.stubGlobal('AudioContext', function AudioContext() {});
    vi.stubGlobal('Audio', MockAudio);
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:local-speech'),
      revokeObjectURL: vi.fn(),
    });
    synthesizeLocalSpeech.mockResolvedValue(new Blob(['wav']));
    transcribeRecordedAudio.mockResolvedValue('I planned the work and solved it.');
    getInterviewSnapshot.mockResolvedValue(null);
    saveInterviewSnapshot.mockResolvedValue({});
    answersApi.list.mockResolvedValue({ items: [], offline: false });
    answersApi.submit.mockImplementation(async (_id, answer) => ({ answer: { ...answer }, offline: false }));
    answersApi.evaluate.mockResolvedValue({ items: [], totalScore: 0 });
    interviewsApi.get.mockResolvedValue(interview);
    interviewsApi.update.mockImplementation(async (_id, updates) => ({ ...interview, ...updates }));
  });

  afterEach(() => {
    cleanup();
    if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    else delete navigator.mediaDevices;
    vi.unstubAllGlobals();
  });

  it('speaks with local Piper and submits the locally transcribed recording with metrics', async () => {
    renderVoiceInterview();
    const startButton = await screen.findByRole('button', { name: 'Start recording' });
    await waitFor(() => expect(audio).not.toBeNull());
    expect(synthesizeLocalSpeech).toHaveBeenCalledWith(
      interview.questions[0].text,
      expect.objectContaining({ aborted: false }),
    );
    expect(startButton).toBeDisabled();

    await act(async () => { audio.onended(); });
    await waitFor(() => expect(startButton).toBeEnabled());
    fireEvent.click(startButton);
    await waitFor(() => expect(recorder?.state).toBe('recording'));

    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    expect(await screen.findByLabelText('Your answer')).toHaveValue('I planned the work and solved it.');
    fireEvent.click(screen.getByRole('button', { name: 'Submit & next' }));

    await waitFor(() => expect(answersApi.submit).toHaveBeenCalledWith(
      interview.id,
      expect.objectContaining({
        answerText: 'I planned the work and solved it.',
        source: 'voice',
        voiceMetrics: expect.objectContaining({ wordCount: 7 }),
      }),
    ));
  });

  it('keeps typed answers usable when local voice capabilities are unavailable', async () => {
    renderVoiceInterview();
    const answer = await screen.findByLabelText('Your answer');
    fireEvent.change(answer, { target: { value: 'I can type my answer instead.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit & next' }));

    await waitFor(() => expect(answersApi.submit).toHaveBeenCalledWith(
      interview.id,
      expect.objectContaining({
        answerText: 'I can type my answer instead.',
        source: 'text',
      }),
    ));
  });
});
