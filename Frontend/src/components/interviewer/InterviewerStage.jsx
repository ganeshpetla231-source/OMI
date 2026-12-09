import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/Button';

// The interviewer character: one local clip. It plays while the interviewer is speaking, so the
// character appears to explain the reply, and rests on a smiling frame the rest of the time.
const CHARACTER_VIDEO = '/omi-character/character.mp4';
const CHARACTER_POSTER = '/omi-character/character.jpg';
const IDLE_FRAME_SECONDS = 9.8;

export const INTERVIEWER_NAME = import.meta.env.VITE_INTERVIEWER_NAME?.trim() || 'OMI 9999';

function AudioWave({ active, level, amplitudeAvailable }) {
  return (
    <span
      className={`avik-wave ${active ? 'avik-wave--active' : ''}`}
      aria-hidden="true"
      data-amplitude={amplitudeAvailable ? 'measured' : 'indicator'}
    >
      {Array.from({ length: 7 }, (_, index) => {
        const height = amplitudeAvailable
          ? Math.max(0.18, Math.min(1, level * (1.3 + (index % 3) * 0.25)))
          : 0.42;
        return <span key={index} style={{ transform: `scaleY(${active ? height : 0.18})` }} />;
      })}
    </span>
  );
}

export function InterviewerStage({
  name = INTERVIEWER_NAME,
  state = 'ready',
  gesture = 'talking',
  caption = '',
  onContinue,
  continueLabel,
  wakePhraseLabel,
  amplitude = 0,
  amplitudeAvailable = false,
  onReady,
}) {
  const videoRef = useRef(null);
  const [videoState, setVideoState] = useState('loading');
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const ready = videoState !== 'loading';
  const progress = ready ? 100 : 0;
  const speaking = state === 'speaking';
  const level = Math.min(1, Math.max(0, amplitude));
  const stateLabel = useMemo(() => {
    if (state === 'speaking') return `SPEAKING · ${name} · Panel`;
    if (state === 'listening') return 'LISTENING';
    if (state === 'thinking') return 'THINKING';
    return 'READY';
  }, [name, state]);

  useEffect(() => {
    if (ready) onReady?.();
  }, [onReady, ready]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || videoState !== 'loaded') return;
    if (speaking) {
      void Promise.resolve(video.play()).catch(() => setPlaybackFailed(true));
      return;
    }
    video.pause();
    try {
      const duration = Number.isFinite(video.duration) ? video.duration : IDLE_FRAME_SECONDS;
      video.currentTime = Math.min(IDLE_FRAME_SECONDS, Math.max(0, duration - 0.1));
    } catch {
      // Seeking is best-effort; the paused frame is still shown.
    }
  }, [speaking, videoState]);

  return (
    <section
      aria-label={`${name}, OMI Interviewer`}
      data-gesture={gesture}
      className="relative flex min-h-0 flex-1 overflow-hidden rounded-2xl bg-[#d49a5d] text-white shadow-xl"
    >
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_78%_14%,rgba(255,235,173,.7),transparent_35%),linear-gradient(180deg,#efc98c_0%,#bd8351_55%,#5f493e_100%)]" />
      <video
        ref={videoRef}
        className={`omi-character-video absolute inset-0 h-full w-full object-contain transition-transform duration-300 ${speaking ? 'omi-character-video--speaking' : ''}`}
        src={CHARACTER_VIDEO}
        poster={CHARACTER_POSTER}
        style={{
          transform: speaking && amplitudeAvailable
            ? `translateY(${-level * 3}px) scale(${1 + level * 0.035})`
            : undefined,
        }}
        muted
        loop
        playsInline
        preload="auto"
        aria-hidden="true"
        onLoadedData={() => setVideoState('loaded')}
        onError={() => setVideoState('failed')}
      />
      <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/10" />

      <div className="absolute left-4 top-4 z-10 rounded-full border border-white/35 bg-black/25 px-3 py-1.5 text-xs font-medium text-white/95 backdrop-blur">
        {wakePhraseLabel}
      </div>

      {!ready && (
        <div className="absolute left-1/2 top-1/2 z-20 w-52 -translate-x-1/2 -translate-y-1/2 rounded-xl border border-white/30 bg-black/45 p-4 text-center backdrop-blur">
          <div className="mx-auto mb-2 h-7 w-7 animate-spin rounded-full border-2 border-white/30 border-t-white" />
          <p className="text-sm font-semibold">{name} · {progress}%</p>
          <progress className="mt-2 h-1.5 w-full accent-amber-300" max="100" value={progress} aria-label={`${name} clip loading ${progress}%`} />
          <p className="mt-1 text-[11px] text-white/75">Loading local character clips</p>
        </div>
      )}

      {(videoState === 'failed' || playbackFailed) && (
        <p role="status" className="absolute left-4 top-16 z-20 rounded-lg bg-black/55 px-3 py-2 text-xs">
          The local character video could not play; its still image remains available.
        </p>
      )}

      <div className="absolute bottom-36 left-1/2 z-10 -translate-x-1/2">
        <div className="flex items-center gap-2 whitespace-nowrap rounded-full border border-white/35 bg-black/45 px-3 py-2 text-sm font-semibold shadow-lg backdrop-blur">
          <span>{name}</span>
          <AudioWave active={state === 'speaking'} level={amplitude} amplitudeAvailable={amplitudeAvailable} />
          <span className="sr-only">OMI Interviewer</span>
        </div>
        <p className="mt-1 text-center text-[10px] font-medium uppercase tracking-[0.16em] text-white/80">OMI Interviewer</p>
      </div>

      <div className="absolute bottom-[7.1rem] left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full border border-white/30 bg-black/50 px-3 py-1.5 text-[10px] font-semibold tracking-[0.12em] shadow backdrop-blur">
        {stateLabel}
      </div>

      <div className="absolute bottom-3 left-3 right-3 z-10 rounded-2xl border border-white/25 bg-[#201b18]/85 p-4 shadow-xl backdrop-blur-md sm:left-5 sm:right-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-amber-200">{name}</p>
            <p aria-live="polite" className="mt-1 text-sm leading-5 text-white sm:text-base">
              {caption}
            </p>
          </div>
          {onContinue && (
            <Button className="shrink-0" size="sm" onClick={onContinue}>
              {continueLabel}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
