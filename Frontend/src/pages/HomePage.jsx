import { ArrowRight, Award, BarChart3, Mic, Sparkles, Sun, Trophy, UsersRound, Zap } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { ROUTES } from '../config/routes';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { useAIInterviewerLauncher } from '../context/AIInterviewerContext';

export default function HomePage() {
  const { t } = useTranslation();
  const { isAuthenticated, isGuest, user, continueAsGuest } = useAuth();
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

  const enterGuestMode = () => {
    try {
      continueAsGuest();
      toast.success(t('guest.ready'));
      navigate(ROUTES.DASHBOARD);
    } catch (error) {
      toast.error(error.message);
    }
  };

  return (
    <div className="home-page relative isolate overflow-hidden">
      <div aria-hidden="true" className="home-page__photo-effect" />
      <div className="relative z-10">
      <section className="glass-panel relative isolate border-b py-14 sm:py-20">
        <div aria-hidden="true" className="absolute -right-24 -top-24 -z-10 h-80 w-80 rounded-full bg-indigo-200/50 blur-3xl dark:bg-indigo-700/20" />
        <div className="container grid items-center gap-10 lg:grid-cols-[1fr_1.05fr] lg:gap-14">
          <div className="max-w-2xl">
            <section aria-label={t('home.motivationLabel')} className="max-w-xl rounded-2xl border border-indigo-200/70 bg-gradient-to-br from-white/90 via-white/75 to-indigo-50/80 p-4 shadow-lg shadow-indigo-950/10 backdrop-blur-lg dark:border-indigo-400/20 dark:from-slate-950/85 dark:via-slate-900/80 dark:to-indigo-950/80 sm:p-5">
              <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-primary dark:text-indigo-300">
                <Sparkles aria-hidden="true" className="h-4 w-4" />
                {t('home.motivationLabel')}
              </p>
              <h1 className="mt-2 font-serif text-3xl font-black uppercase leading-tight tracking-wide text-indigo-800 dark:text-indigo-200 sm:text-4xl lg:text-5xl">
                {t('home.motivationMotto')}
              </h1>
              <ul className="mt-4 grid grid-cols-2 gap-2">
                {affirmations.map(({ icon: Icon, text }) => (
                  <li key={text} className="flex min-h-11 items-center gap-2 rounded-xl border border-indigo-100 bg-white/75 px-3 py-2 text-xs font-bold tracking-wide text-slate-800 shadow-sm dark:border-indigo-800/60 dark:bg-slate-950/45 dark:text-slate-100 sm:text-sm">
                    <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-primary dark:text-indigo-300" />
                    <span>{text}</span>
                  </li>
                ))}
              </ul>
            </section>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              {isAuthenticated ? (
                <p className="text-sm font-medium text-primary">{t('home.welcome')}, {user.name}.</p>
              ) : (
                <>
                  <Link to={ROUTES.REGISTER} className="inline-flex min-h-touch items-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-primary-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-950">
                    {t('home.primaryAction')} <ArrowRight aria-hidden="true" className="h-4 w-4" />
                  </Link>
                  <Link to={ROUTES.LOGIN} className="inline-flex min-h-touch items-center rounded-lg border border-slate-300 bg-white/70 px-5 text-sm font-semibold text-slate-800 transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:border-slate-600 dark:bg-slate-900/60 dark:text-slate-100 dark:hover:bg-slate-900">
                    {t('home.secondaryAction')}
                  </Link>
                  {isGuest
                    ? <Link to={ROUTES.DASHBOARD} className="inline-flex min-h-touch items-center rounded-lg px-4 text-sm font-semibold text-primary hover:bg-primary/10">{t('layout.dashboard')}</Link>
                    : <Button variant="ghost" onClick={enterGuestMode}>{t('home.guestAction')}</Button>}
                </>
              )}
            </div>
          </div>

          <div aria-hidden="true" className="omi-home-hero-animation omi-glass-showcase relative mx-auto aspect-[1.32] w-full max-w-2xl rounded-[2rem] border border-white/25 shadow-2xl shadow-slate-950/30">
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
