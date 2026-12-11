import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InterviewerStage } from './InterviewerStage';

describe('InterviewerStage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the sprite avatar, reports readiness, and reflects speaking state', async () => {
    const onReady = vi.fn();
    const { container, rerender } = render(
      <InterviewerStage state="thinking" caption="Preparing your practice." onReady={onReady} />,
    );

    expect(container.querySelector('.omi-avatar-base')).toHaveAttribute('src', '/avatar/head.png');
    expect(container.querySelector('.omi-avatar-mouth')).toHaveAttribute('src', '/avatar/mouth_X.png');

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
    expect(container.querySelector('svg ellipse')).toBeNull();
  });
});
