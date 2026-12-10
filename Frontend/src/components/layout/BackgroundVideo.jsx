import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export const BACKGROUND_VIDEO_SRC = '/omi-background.mp4';
export const BACKGROUND_VIDEO_POSTER = '/omi-background.jpg';
export const BACKGROUND_VIDEO_BODY_CLASS = 'omi-video-background';

// Counts mounted background videos, so one unmounting during a route change keeps the class for the other.
let activeBackgrounds = 0;

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * A looping, muted video behind the whole page. It sits under the existing theme
 * overlays, so the bright and dark washes and all text colours stay as they are.
 * If the video cannot play, the poster frame (or the photo background) remains.
 */
export function BackgroundVideo() {
  const [failed, setFailed] = useState(false);
  const [reducedMotion] = useState(prefersReducedMotion);

  useEffect(() => {
    if (failed) return undefined;
    activeBackgrounds += 1;
    document.body.classList.add(BACKGROUND_VIDEO_BODY_CLASS);
    return () => {
      activeBackgrounds = Math.max(0, activeBackgrounds - 1);
      if (!activeBackgrounds) document.body.classList.remove(BACKGROUND_VIDEO_BODY_CLASS);
    };
  }, [failed]);

  if (failed || typeof document === 'undefined') return null;

  return createPortal(
    <video
      className="omi-background-video"
      src={BACKGROUND_VIDEO_SRC}
      poster={BACKGROUND_VIDEO_POSTER}
      autoPlay={!reducedMotion}
      muted
      loop
      playsInline
      preload="auto"
      aria-hidden="true"
      tabIndex={-1}
      onError={() => setFailed(true)}
    />,
    document.body,
  );
}
