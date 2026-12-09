import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../context/LanguageContext';
import { LanguageSelector } from '../components/layout/LanguageSelector';

export function IntroScreen({ onComplete }) {
  const { t } = useTranslation();
  const videoRef = useRef(null);
  const [playbackError, setPlaybackError] = useState(false);
  const [videoError, setVideoError] = useState(false);

  useEffect(() => {
    videoRef.current?.play().catch(() => setPlaybackError(true));
  }, []);

  return (
    <main className="fixed inset-0 z-50 flex min-h-screen items-center justify-center bg-black text-white">
      <div className="absolute right-4 top-4 z-10 rounded-lg bg-white p-1 text-slate-900">
        <LanguageSelector />
      </div>
      <video
        ref={videoRef}
        src="/omi-intro.mp4"
        aria-label={t('home.welcomeToOmi')}
        autoPlay
        controls
        playsInline
        preload="auto"
        className="h-full w-full object-contain"
        onPlay={() => setPlaybackError(false)}
        onEnded={onComplete}
        onError={() => setVideoError(true)}
      />
      {(playbackError || videoError) && (
        <p role="alert" className="absolute bottom-20 left-4 right-4 mx-auto max-w-xl rounded-lg bg-black/80 p-3 text-center text-sm">
          {t(videoError ? 'home.introVideoError' : 'home.introPlayError')}
        </p>
      )}
    </main>
  );
}
