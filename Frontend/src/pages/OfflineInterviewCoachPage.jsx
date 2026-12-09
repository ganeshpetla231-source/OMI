import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { ROUTES } from '../config/routes';
import { useTranslation } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { localServiceUrl } from '../utils/localServiceUrl';
import { useAIInterviewerLauncher } from '../context/AIInterviewerContext';
import { Button } from '../components/ui/Button';
import { useToast } from '../components/ui/Toast';
import { settingsApi } from '../services/api/settingsApi';

const offlineCoachUrl = localServiceUrl(import.meta.env.VITE_OFFLINE_COACH_URL || 'http://127.0.0.1:4174/');

export default function OfflineInterviewCoachPage() {
  const { t, language, setLanguage } = useTranslation();
  const { isAuthenticated } = useAuth();
  const openInterviewer = useAIInterviewerLauncher();
  const frameRef = useRef(null);
  const toast = useToast();
  const sendLanguage = () => {
    frameRef.current?.contentWindow?.postMessage(
      { type: 'omi-language', language },
      new URL(offlineCoachUrl, window.location.href).origin,
    );
  };

  useEffect(() => {
    sendLanguage();
  }, [language]);

  useEffect(() => {
    function receiveLanguage(event) {
      if (event.source !== frameRef.current?.contentWindow || event.data?.type !== 'omi-language-changed') return;
      if (!['en', 'te', 'hi'].includes(event.data.language)) return;
      setLanguage(event.data.language);
      if (isAuthenticated) {
        settingsApi.update({ language: event.data.language }).catch((error) => {
          toast.error(error.message || 'Could not save your language preference.');
        });
      }
    }
    window.addEventListener('message', receiveLanguage);
    return () => window.removeEventListener('message', receiveLanguage);
  }, [isAuthenticated, setLanguage, toast.error]);

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-primary">{t('offlineCoach.eyebrow')}</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-950 dark:text-white">{t('offlineCoach.title')}</h1>
          <p className="mt-2 max-w-3xl text-muted dark:text-muted-dark">{t('offlineCoach.description')}</p>
        </div>
        <Link
          to={ROUTES.INTERVIEW_SETUP}
          className="inline-flex min-h-touch items-center justify-center rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:border-slate-700 dark:hover:bg-slate-800"
        >
          {t('offlineCoach.backToSetup')}
        </Link>
        <Button
          variant="secondary"
          onClick={() => openInterviewer({
            mode: 'interview',
            message: 'Practice interview questions based on my selected PDF.',
          })}
        >
          {t('aiInterviewer.open')}
        </Button>
      </header>

      <p className="glass-panel rounded-lg border p-3 text-sm text-muted dark:text-muted-dark">
        {t('offlineCoach.localServiceNotice')}
      </p>

      <iframe
        ref={frameRef}
        src={offlineCoachUrl}
        title={t('offlineCoach.frameTitle')}
        allow="microphone"
        loading="eager"
        referrerPolicy="no-referrer"
        className="h-[calc(100vh-15rem)] min-h-[720px] w-full rounded-xl border border-slate-200 bg-white dark:border-slate-700"
        onLoad={sendLanguage}
      />
    </section>
  );
}
