import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useInterviewer } from './useInterviewer';

const {
  getInterviewerModels,
  prepareInterviewerModel,
  streamInterviewerChat,
  getInterviewerModelPreference,
  listInterviewerSessions,
  saveInterviewerSession,
} = vi.hoisted(() => ({
  getInterviewerModels: vi.fn(),
  prepareInterviewerModel: vi.fn(),
  streamInterviewerChat: vi.fn(),
  getInterviewerModelPreference: vi.fn(),
  listInterviewerSessions: vi.fn(),
  saveInterviewerSession: vi.fn(),
}));

vi.mock('../services/api/interviewerApi', () => ({
  getInterviewerModels,
  prepareInterviewerModel,
  streamInterviewerChat,
}));
vi.mock('../services/offline/localInterviewerSessions', () => ({
  getInterviewerModelPreference,
  listInterviewerSessions,
  saveInterviewerModelPreference: vi.fn(),
  saveInterviewerSession,
}));

describe('useInterviewer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getInterviewerModels.mockResolvedValue({ models: ['qwen3:4b'], recommendedModel: 'qwen3:4b', visionModel: null });
    prepareInterviewerModel.mockResolvedValue({ model: 'qwen3:4b' });
    getInterviewerModelPreference.mockResolvedValue(null);
    listInterviewerSessions.mockResolvedValue([]);
    saveInterviewerSession.mockResolvedValue(undefined);
    streamInterviewerChat.mockImplementation(async (_payload, { onEvent }) => {
      onEvent({ type: 'token', data: { text: 'Here is the answer.' } });
    });
  });

  it('streams a first assistant answer without reading messages before initialization', async () => {
    const { result } = renderHook(() => useInterviewer());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await waitFor(() => expect(prepareInterviewerModel).toHaveBeenCalledWith('qwen3:4b'));

    await act(async () => { await result.current.sendMessage('Hello'); });

    expect(result.current.error).toBeNull();
    expect(result.current.messages.map(({ role, content }) => [role, content])).toEqual([
      ['user', 'Hello'],
      ['assistant', 'Here is the answer.'],
    ]);
  });

  it('marks an internal instruction as hidden while keeping typed messages visible', async () => {
    const { result } = renderHook(() => useInterviewer());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => { await result.current.sendMessage('Describe this setting.', {}, { hidden: true }); });

    expect(result.current.messages[0]).toEqual(expect.objectContaining({ role: 'user', hidden: true }));
    expect(result.current.messages[1].hidden).toBeUndefined();
  });

  it('prepares the saved local model before the user sends a message', async () => {
    getInterviewerModelPreference.mockResolvedValue('qwen3:4b');
    const { result } = renderHook(() => useInterviewer());

    await waitFor(() => expect(prepareInterviewerModel).toHaveBeenCalledWith('qwen3:4b'));
    expect(result.current.warmingModel).toBe('');
  });

  it('passes completed sentences to the speech queue while the response streams', async () => {
    streamInterviewerChat.mockImplementation(async (_payload, { onEvent }) => {
      onEvent({ type: 'token', data: { text: 'First sentence. ' } });
      onEvent({ type: 'token', data: { text: 'Second sentence.' } });
    });
    const onSentence = vi.fn();
    const { result } = renderHook(() => useInterviewer());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.sendMessage('Hello', {}, { onSentence });
    });

    expect(onSentence.mock.calls).toEqual([['First sentence.'], ['Second sentence.']]);
  });
});
