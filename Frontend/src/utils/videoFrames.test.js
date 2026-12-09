import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractVideoFrames } from './videoFrames';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('extractVideoFrames', () => {
  it('samples one resized key frame for local vision analysis', async () => {
    const video = document.createElement('video');
    let currentTime = 0;
    Object.defineProperties(video, {
      readyState: { value: 1 },
      duration: { value: 60 },
      videoWidth: { value: 1280 },
      videoHeight: { value: 720 },
      currentTime: {
        get: () => currentTime,
        set: (value) => {
          currentTime = value;
          video.dispatchEvent(new Event('seeked'));
        },
      },
    });
    video.load = vi.fn();
    video.pause = vi.fn();

    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage: vi.fn() })),
      toDataURL: vi.fn(() => 'data:image/jpeg;base64,AQID'),
    };
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName, options) => {
      if (tagName === 'video') return video;
      if (tagName === 'canvas') return canvas;
      return originalCreateElement(tagName, options);
    });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:video'),
      revokeObjectURL: vi.fn(),
    });

    const frames = await extractVideoFrames(new File(['video'], 'clip.mp4', { type: 'video/mp4' }));

    expect(canvas.width).toBe(320);
    expect(canvas.height).toBe(180);
    expect(frames).toHaveLength(1);
  });
});
