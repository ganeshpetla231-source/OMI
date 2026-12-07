import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InterviewerStage } from './InterviewerStage';

describe('InterviewerStage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preloads each local clip, reports progress, and reflects speaker state', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const onReady = vi.fn();
    const { container, rerender } = render(
      <InterviewerStage state="thinking" caption="Preparing your practice." onReady={onReady} />,
    );

    expect(screen.getByText('OMI 9999 · 0%')).toBeInTheDocument();
    const videos = container.querySelectorAll('video[src^="/avik/"]');
    expect(videos).toHaveLength(6);
    expect(videos[0]).toHaveClass('object-contain');
    act(() => videos.forEach((video) => fireEvent.loadedData(video)));

    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    expect(screen.getByText('THINKING')).toBeInTheDocument();
    expect(screen.getByText('Preparing your practice.')).toBeInTheDocument();

    rerender(
      <InterviewerStage
        state="speaking"
        gesture="talking"
        amplitude={0.8}
        amplitudeAvailable
        caption="Welcome to OMI."
        onReady={onReady}
      />,
    );
    expect(screen.getByText('SPEAKING · OMI 9999 · Panel')).toBeInTheDocument();
    expect(container.querySelector('.avik-wave')).toHaveClass('avik-wave--active');
    expect(container.querySelector('video[src="/avik/talking.mp4"]').style.transform).toContain('scale(1.028)');
    expect(container.querySelector('.interviewer-mouth--animated')).toBeNull();
    expect(Number(container.querySelector('svg ellipse').getAttribute('ry'))).toBeCloseTo(5.76);
  });
});
