import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/Button';

const CLIPS = ['idle', 'greeting', 'introducing', 'friendly', 'talking', 'listening'];

export const INTERVIEWER_NAME = import.meta.env.VITE_INTERVIEWER_NAME?.trim() || 'OMI 9999';

function clipForState(state, gesture) {
  if (state === 'listening') return 'listening';
  if (state === 'speaking' && CLIPS.includes(gesture)) return gesture;
  return 'idle';
}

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
  const videoRefs = useRef({});
  const [loadedClips, setLoadedClips] = useState(() => new Set());
  const [failedClips, setFailedClips] = useState(() => new Set());
  const activeClip = clipForState(state, gesture);
  const progress = Math.round(((loadedClips.size + failedClips.size) / CLIPS.length) * 100);
  const ready = progress === 100;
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
    for (const clipName of CLIPS) {
      const video = videoRefs.current[clipName];
      if (!video) continue;
      if (clipName === activeClip && ready) {
        void video.play().catch(() => {
          setFailedClips((current) => new Set(current).add(clipName));
        });
      } else {
        video.pause();
      }
    }
  }, [activeClip, ready]);

  const markLoaded = (clipName) => {
    setLoadedClips((current) => new Set(current).add(clipName));
    setFailedClips((current) => {
      if (!current.has(clipName)) return current;
      const next = new Set(current);
      next.delete(clipName);
      return next;
    });
  };

  return (
    <section
      aria-label={`${name}, OMI Interviewer`}
      className="relative flex min-h-0 flex-1 overflow-hidden rounded-2xl bg-[#d49a5d] text-white shadow-xl"
    >
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_78%_14%,rgba(255,235,173,.7),transparent_35%),linear-gradient(180deg,#efc98c_0%,#bd8351_55%,#5f493e_100%)]" />
      {CLIPS.map((clipName) => (
        <video
          key={clipName}
          ref={(element) => { videoRefs.current[clipName] = element; }}
          className={`absolute inset-0 h-full w-full object-contain transition-[opacity,transform] duration-300 ${activeClip === clipName && ready ? 'opacity-100' : 'opacity-0'}`}
          src={`/avik/${clipName}.mp4`}
          poster={`/avik/${clipName}.jpg`}
          style={{
            transform: activeClip === clipName && state === 'speaking' && amplitudeAvailable
              ? `translateY(${-Math.min(1, Math.max(0, amplitude)) * 3}px) scale(${1 + Math.min(1, Math.max(0, amplitude)) * 0.035})`
              : undefined,
          }}
          muted
          loop
          playsInline
          preload="auto"
          aria-hidden="true"
          onLoadedData={() => markLoaded(clipName)}
          onError={() => {
            setLoadedClips((current) => {
              if (!current.has(clipName)) return current;
              const next = new Set(current);
              next.delete(clipName);
              return next;
            });
            setFailedClips((current) => new Set(current).add(clipName));
          }}
        />
      ))}
      <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/10" />
      {state === 'speaking' && activeClip === 'talking' && (
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[1] h-full w-full"
          viewBox="0 0 848 478"
        >
          <ellipse
            className={amplitudeAvailable ? '' : 'interviewer-mouth--animated'}
            cx="431"
            cy="207"
            rx="11"
            ry={amplitudeAvailable ? 1.6 + Math.min(1, Math.max(0, amplitude)) * 5.2 : 4}
            fill="#51302d"
          />
          <ellipse
            cx="431"
            cy="208.5"
            rx="5.5"
            ry={amplitudeAvailable ? 0.7 + Math.min(1, Math.max(0, amplitude)) * 0.8 : 1}
            fill="#b46d70"
          />
        </svg>
      )}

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

      {failedClips.size > 0 && ready && (
        <p role="status" className="absolute left-4 top-16 z-20 rounded-lg bg-black/55 px-3 py-2 text-xs">
          Some local character clips could not load; their still images remain available.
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
