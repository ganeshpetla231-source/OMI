import { ArrowRight, Award, BarChart3, Mic, Sparkles, Sun, Trophy, UsersRound, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { ROUTES } from '../config/routes';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { useAIInterviewerLauncher } from '../context/AIInterviewerContext';
import { BackgroundVideo } from '../components/layout/BackgroundVideo';

const MOTIVATION_VIDEO_SRC = '/home-motivation.mp4';

export default function HomePage() {
  const { t } = useTranslation();
  const [videoFailed, setVideoFailed] = useState(false);
  const { isAuthenticated, isGuest, continueAsGuest, logout } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const openInterviewer = useAIInterviewerLauncher();
  useEffect(() => {
    document.body.classList.add('home-page-active');
    return () => document.body.classList.remove('home-page-active');
  }, []);

  const features = [
    {
      icon: Mic,
      title: t('home.featureLiveInterview'),
      description: t('home.featureLiveInterviewDescription'),
      action: () => openInterviewer({ mode: 'interview' }),
    },
    {
      icon: UsersRound,
      title: t('home.featureMentorClasses'),
      description: t('home.featureMentorClassesDescription'),
      action: () => openInterviewer({ mode: 'teach' }),
    },
    { icon: Sparkles, title: t('home.featureFeedback'), description: t('home.featureFeedbackDescription') },
    { icon: BarChart3, title: t('home.featureProgress'), description: t('home.featureProgressDescription') },
  ];
  const affirmations = [
    { icon: Award, text: t('home.affirmationBest') },
    { icon: Zap, text: t('home.affirmationAnything') },
    { icon: Trophy, text: t('home.affirmationWinner') },
    { icon: Sun, text: t('home.affirmationToday') },
  ];

  // A signed-in user who picks one of these actions is switching accounts, so they are signed out first.
  const leaveAccountThenGo = (route) => async (event) => {
    if (!isAuthenticated) return;
    event.preventDefault();
    await logout();
    navigate(route, { replace: true });
  };

  const enterGuestMode = async () => {
    try {
      if (isAuthenticated) await logout();
      continueAsGuest();
      toast.success(t('guest.ready'));
      navigate(ROUTES.DASHBOARD);
    } catch (error) {
      toast.error(error.message);
    }
  };

  return (
    <div className="home-page relative isolate overflow-hidden">
      <BackgroundVideo />
      <div aria-hidden="true" className="home-page__photo-effect" />
      <div className="relative z-10">
      <section className="glass-panel relative isolate border-b py-14 sm:py-20">
        <div aria-hidden="true" className="absolute -right-24 -top-24 -z-10 h-80 w-80 rounded-full bg-indigo-200/50 blur-3xl dark:bg-indigo-700/20" />
        <div className="container grid items-center gap-10 lg:grid-cols-[0.9fr_1.25fr] lg:gap-14">
          <div className="max-w-2xl">
            <section aria-label={t('home.motivationLabel')} className="omi-ink-card max-w-xl rounded-2xl border border-indigo-200/70 bg-gradient-to-br from-white/90 via-white/75 to-indigo-50/80 p-4 shadow-lg shadow-indigo-950/10 backdrop-blur-lg dark:border-indigo-400/20 dark:from-slate-950/85 dark:via-slate-900/80 dark:to-indigo-950/80 sm:p-5">
              <div aria-hidden="true" className="omi-ink-card__scene">
                <svg className="omi-ink-card__ink" viewBox="0 0 400 240" preserveAspectRatio="none" focusable="false">
                  <path className="omi-ink-card__stroke" style={{ '--ink-delay': '0.1s' }} pathLength="1" d="M8 46 a22 22 0 0 1 44 0 a16 16 0 0 1 32 0 a12 12 0 0 1 24 0 h18 a5 5 0 0 0 0 -8" />
                  <path className="omi-ink-card__stroke" style={{ '--ink-delay': '0.35s' }} pathLength="1" d="M18 54 H112" />
                  <path className="omi-ink-card__stroke" style={{ '--ink-delay': '0.5s' }} pathLength="1" d="M392 182 a5 5 0 0 1 -10 0 h-10 a24 24 0 0 0 -48 0 a20 20 0 0 0 -40 0 a16 16 0 0 0 -32 0 h-30" />
                  <path className="omi-ink-card__stroke" style={{ '--ink-delay': '0.7s' }} pathLength="1" d="M372 192 H250" />
                  <path className="omi-ink-card__stroke omi-ink-card__stroke--faint" style={{ '--ink-delay': '0.9s' }} pathLength="1" d="M40 230 Q200 120 360 230" />
                  <path className="omi-ink-card__stroke omi-ink-card__stroke--faint" style={{ '--ink-delay': '1.05s' }} pathLength="1" d="M0 150 C90 140 150 160 230 148 S350 142 400 152" />
                </svg>
                {[0, 1, 2, 3, 4, 5].map((petal) => (
                  <span key={petal} className={`omi-ink-card__petal omi-ink-card__petal--${petal + 1}`} />
                ))}
              </div>
              <span aria-hidden="true" className="omi-ink-card__bar omi-ink-card__bar--top" />
              <span aria-hidden="true" className="omi-ink-card__bar omi-ink-card__bar--bottom" />
              <p className="omi-ink-card__label relative z-[2] flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-primary dark:text-indigo-300">
                <Sparkles aria-hidden="true" className="h-4 w-4" />
                {t('home.motivationLabel')}
              </p>
              <h1 className="omi-ink-card__title relative z-[2] mt-2 font-serif text-3xl font-black uppercase leading-tight tracking-wide text-indigo-800 dark:text-indigo-200 sm:text-4xl lg:text-5xl">
                {t('home.motivationMotto')}
              </h1>
              <ul className="relative z-[2] mt-4 grid grid-cols-2 gap-2">
                {affirmations.map(({ icon: Icon, text }, index) => (
                  <li key={text} style={{ '--ink-index': index }} className="omi-ink-card__chip flex min-h-11 items-center gap-2 rounded-xl border border-indigo-100 bg-white/75 px-3 py-2 text-xs font-bold tracking-wide text-slate-800 shadow-sm dark:border-indigo-800/60 dark:bg-slate-950/45 dark:text-slate-100 sm:text-sm">
                    <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-primary dark:text-indigo-300" />
                    <span>{text}</span>
                  </li>
                ))}
              </ul>
            </section>
            <div className="omi-ink-actions mt-8 flex flex-wrap items-center gap-3">
              <Link to={ROUTES.REGISTER} onClick={leaveAccountThenGo(ROUTES.REGISTER)} className="inline-flex min-h-touch items-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-primary-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-950">
                {t('home.primaryAction')} <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </Link>
              <Link to={ROUTES.LOGIN} onClick={leaveAccountThenGo(ROUTES.LOGIN)} className="home-page__light-link inline-flex min-h-touch items-center rounded-lg border border-slate-300 bg-white/70 px-5 text-sm font-semibold text-slate-800 transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:border-slate-600 dark:bg-slate-900/60 dark:text-slate-100 dark:hover:bg-slate-900">
                {t('home.secondaryAction')}
              </Link>
              {!isGuest && <Button variant="ghost" onClick={() => { void enterGuestMode(); }}>{t('home.guestAction')}</Button>}
              {isGuest && (
                <Link to={ROUTES.DASHBOARD} className="home-page__light-link inline-flex min-h-touch items-center rounded-lg px-4 text-sm font-semibold text-primary hover:bg-primary/10">{t('layout.dashboard')}</Link>
              )}
            </div>
          </div>

          <div aria-hidden="true" className="omi-home-hero-animation omi-glass-showcase relative mx-auto aspect-[1.32] w-full max-w-3xl rounded-[2rem] border border-white/25 shadow-2xl shadow-slate-950/30">
            {videoFailed ? (
              <>
                <div className="omi-glass-showcase__glow omi-glass-showcase__glow--one" />
                <div className="omi-glass-showcase__glow omi-glass-showcase__glow--two" />
                <span className="omi-glass-showcase__tile omi-glass-showcase__tile--copy" />
                <span className="omi-glass-showcase__tile omi-glass-showcase__tile--wide" />
                <span className="omi-glass-showcase__tile omi-glass-showcase__tile--pill" />
                <span className="omi-glass-showcase__tile omi-glass-showcase__tile--small" />
                <span className="omi-glass-showcase__tile omi-glass-showcase__tile--star" />
                <span className="omi-glass-showcase__tile omi-glass-showcase__tile--heart" />
                <span className="omi-glass-showcase__tile omi-glass-showcase__tile--long" />
                <span className="omi-glass-showcase__tile omi-glass-showcase__tile--square" />
                <span className="omi-glass-showcase__tile omi-glass-showcase__tile--square-two" />
                <span className="omi-glass-showcase__tile omi-glass-showcase__tile--orb" />
              </>
            ) : (
              <video
                className="omi-home-hero-animation__video absolute inset-0 z-[1] h-full w-full rounded-[inherit] object-cover"
                src={MOTIVATION_VIDEO_SRC}
                autoPlay
                muted
                loop
                playsInline
                preload="auto"
                tabIndex={-1}
                onError={() => setVideoFailed(true)}
              />
            )}
          </div>
        </div>
      </section>
      <section id="features" className="glass-panel scroll-mt-8 border-t py-16 sm:py-20">
        <div className="container">
          <h2 className="max-w-xl text-2xl font-bold tracking-tight text-slate-950 dark:text-white sm:text-3xl">{t('home.featuresTitle')}</h2>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {features.map(({ icon: Icon, title, description, action }) => (
              <Card key={title} className="p-6">
                <span className="mb-4 inline-flex rounded-xl bg-primary-light p-3 text-primary dark:bg-indigo-950 dark:text-indigo-200">
                  <Icon aria-hidden="true" className="h-6 w-6" />
                </span>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">{title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted dark:text-muted-dark">{description}</p>
                {action && <Button className="mt-4" variant="secondary" onClick={action}>{t('home.openInterviewer')}</Button>}
              </Card>
            ))}
          </div>
        </div>
      </section>
      </div>
    </div>
  );
}
