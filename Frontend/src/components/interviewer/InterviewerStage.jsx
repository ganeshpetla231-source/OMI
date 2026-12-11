import { useEffect, useMemo, useState } from 'react';
import { Button } from '../ui/Button';
import { OmiAvatar } from './OmiAvatar';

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
  speechQueue = [],
  playbackGeneration = 0,
  onSpeechComplete,
  onSpeakingChange,
  onAudioError,
}) {
  const [audioLevel, setAudioLevel] = useState(0);
  const level = Math.max(audioLevel, Math.min(1, Math.max(0, amplitude)));
  const stateLabel = useMemo(() => {
    if (state === 'speaking') return `SPEAKING · ${name} · Panel`;
    if (state === 'listening') return 'LISTENING';
    if (state === 'thinking') return 'THINKING';
    return 'READY';
  }, [name, state]);

  useEffect(() => {
    onReady?.();
  }, [onReady]);

  return (
    <section
      aria-label={`${name}, OMI Interviewer`}
      data-gesture={gesture}
      className="relative flex min-h-0 flex-1 overflow-hidden rounded-2xl bg-[#d49a5d] text-white shadow-xl"
    >
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_78%_14%,rgba(255,235,173,.7),transparent_35%),linear-gradient(180deg,#efc98c_0%,#bd8351_55%,#5f493e_100%)]" />
      <OmiAvatar
        speechQueue={speechQueue}
        playbackGeneration={playbackGeneration}
        onSpeechComplete={onSpeechComplete}
        onSpeakingChange={onSpeakingChange}
        onAudioError={onAudioError}
        onLevel={setAudioLevel}
      />
      <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/10" />

      <div className="absolute left-4 top-4 z-10 rounded-full border border-white/35 bg-black/25 px-3 py-1.5 text-xs font-medium text-white/95 backdrop-blur">
        {wakePhraseLabel}
      </div>

      <div className="absolute bottom-36 left-1/2 z-10 -translate-x-1/2">
        <div className="flex items-center gap-2 whitespace-nowrap rounded-full border border-white/35 bg-black/45 px-3 py-2 text-sm font-semibold shadow-lg backdrop-blur">
          <span>{name}</span>
          <AudioWave
            active={state === 'speaking'}
            level={level}
            amplitudeAvailable={amplitudeAvailable || audioLevel > 0}
          />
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
