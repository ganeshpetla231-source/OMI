// Phone version of the opening video: full screen without player controls, framed for a portrait
// screen, with Skip and a progress bar. It never blocks the app: if the video cannot play, the app
// continues on its own.
import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { useTranslation } from '../../../Frontend/src/context/LanguageContext';

function systemBars(dark) {
  if (!Capacitor.isNativePlatform()) return;
  void StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => undefined);
  void StatusBar.setBackgroundColor({ color: dark ? '#160f33' : '#f6f3ff' }).catch(() => undefined);
}

export function IntroScreen({ onComplete }) {
  const { t } = useTranslation();
  const videoRef = useRef(null);
  const finished = useRef(false);
  const [progress, setProgress] = useState(0);
  const [ready, setReady] = useState(false);

  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    systemBars(false);
    onComplete?.();
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    video.play().catch(() => {
      // Autoplay with sound can be refused; play muted rather than show a play button.
      video.muted = true;
      video.play().catch(() => setTimeout(finish, 1200));
    });
    const safety = setTimeout(finish, 20_000);
    return () => {
      clearTimeout(safety);
      systemBars(false);
    };
  }, []);

  return (
    <main className="omi-intro" onClick={() => { if (videoRef.current?.muted) videoRef.current.muted = false; }}>
      <div className="omi-intro__glow" aria-hidden="true" />
      <div className={`omi-intro__frame ${ready ? 'is-ready' : ''}`}>
        <video
          ref={videoRef}
          src="/omi-intro.mp4"
          aria-label={t('home.welcomeToOmi')}
          autoPlay
          playsInline
          preload="auto"
          disablePictureInPicture
          controlsList="nodownload nofullscreen noremoteplayback"
          className="omi-intro__video"
          onLoadedData={() => setReady(true)}
          onTimeUpdate={(event) => {
            const { currentTime, duration } = event.currentTarget;
            if (duration) setProgress(currentTime / duration);
          }}
          onEnded={finish}
          onError={() => setTimeout(finish, 600)}
        />
      </div>
      <p className="omi-intro__brand">OMI · Offline Mock Interview</p>
      <button type="button" className="omi-intro__skip" onClick={(event) => { event.stopPropagation(); finish(); }}>
        Skip
      </button>
      <div className="omi-intro__progress" aria-hidden="true"><span style={{ transform: `scaleX(${progress})` }} /></div>
    </main>
  );
}
