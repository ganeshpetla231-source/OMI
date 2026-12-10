import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InterviewerStage } from './InterviewerStage';

describe('InterviewerStage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads the character video, reports progress, and plays it only while speaking', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const onReady = vi.fn();
    const { container, rerender } = render(
      <InterviewerStage state="thinking" caption="Preparing your practice." onReady={onReady} />,
    );

    expect(screen.getByText('OMI 9999 · 0%')).toBeInTheDocument();
    const videos = container.querySelectorAll('video');
    expect(videos).toHaveLength(1);
    const video = videos[0];
    expect(video).toHaveAttribute('src', '/omi-character/character.mp4');
    expect(video).toHaveAttribute('poster', '/omi-character/character.jpg');
    expect(video).toHaveClass('object-contain');
    act(() => fireEvent.loadedData(video));

    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    expect(pause).toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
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
    expect(video.style.transform).toContain('scale(1.028)');
    await waitFor(() => expect(play).toHaveBeenCalled());
    expect(container.querySelector('svg ellipse')).toBeNull();
  });
});
