import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_VIDEO_BODY_CLASS,
  BACKGROUND_VIDEO_POSTER,
  BACKGROUND_VIDEO_SRC,
  BackgroundVideo,
} from './BackgroundVideo';

describe('BackgroundVideo', () => {
  it('plays a muted looping video behind the page and marks the body', () => {
    const { unmount } = render(<BackgroundVideo />);

    const video = document.body.querySelector('video.omi-background-video');
    expect(video).toHaveAttribute('src', BACKGROUND_VIDEO_SRC);
    expect(video).toHaveAttribute('poster', BACKGROUND_VIDEO_POSTER);
    expect(video).toHaveAttribute('aria-hidden', 'true');
    expect(video.muted).toBe(true);
    expect(video.loop).toBe(true);
    expect(video.parentElement).toBe(document.body);
    expect(document.body).toHaveClass(BACKGROUND_VIDEO_BODY_CLASS);

    unmount();
    expect(document.body.querySelector('video.omi-background-video')).toBeNull();
    expect(document.body).not.toHaveClass(BACKGROUND_VIDEO_BODY_CLASS);
  });

  it('keeps the body class while another background is still mounted', () => {
    const first = render(<BackgroundVideo />);
    const second = render(<BackgroundVideo />);

    first.unmount();
    expect(document.body).toHaveClass(BACKGROUND_VIDEO_BODY_CLASS);
    second.unmount();
    expect(document.body).not.toHaveClass(BACKGROUND_VIDEO_BODY_CLASS);
  });

  it('falls back to the photo background when the video cannot load', () => {
    const { unmount } = render(<BackgroundVideo />);

    fireEvent.error(document.body.querySelector('video.omi-background-video'));

    expect(document.body.querySelector('video.omi-background-video')).toBeNull();
    expect(document.body).not.toHaveClass(BACKGROUND_VIDEO_BODY_CLASS);
    unmount();
  });
});
