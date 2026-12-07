const FRAME_COUNT = 6;
const MAX_FRAME_EDGE = 640;
const FRAME_QUALITY = 0.72;

function waitForVideoEvent(video, eventName) {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error('The video took too long to load. Try a shorter video.'));
    }, 10_000);
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener(eventName, handleReady);
      video.removeEventListener('error', handleError);
    };
    const handleReady = () => {
      cleanup();
      resolve();
    };
    const handleError = () => {
      cleanup();
      reject(new Error('This video could not be decoded by the browser.'));
    };
    video.addEventListener(eventName, handleReady, { once: true });
    video.addEventListener('error', handleError, { once: true });
  });
}

export async function extractVideoFrames(file) {
  const video = document.createElement('video');
  const objectUrl = URL.createObjectURL(file);
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;

  try {
    const metadataReady = video.readyState >= 1
      ? Promise.resolve()
      : waitForVideoEvent(video, 'loadedmetadata');
    video.load();
    await metadataReady;
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) {
      throw new Error('The video has no readable frames.');
    }

    const scale = Math.min(1, MAX_FRAME_EDGE / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const canvasContext = canvas.getContext('2d');
    if (!canvasContext) throw new Error('Could not prepare video frames in this browser.');

    const frames = [];
    for (let index = 1; index <= FRAME_COUNT; index += 1) {
      const targetTime = video.duration * index / (FRAME_COUNT + 1);
      const frameReady = waitForVideoEvent(video, 'seeked');
      video.currentTime = targetTime;
      await frameReady;
      canvasContext.drawImage(video, 0, 0, canvas.width, canvas.height);
      const frameData = canvas.toDataURL('image/jpeg', FRAME_QUALITY).split(',')[1];
      if (!frameData) throw new Error('Could not encode a video frame in this browser.');
      frames.push(frameData);
    }
    return frames;
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}
