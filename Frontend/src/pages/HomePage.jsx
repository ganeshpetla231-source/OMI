import { ArrowRight, BarChart3, MessageSquareText, Mic, Sparkles, UsersRound } from 'lucide-react';
import { Link } from 'react-router-dom';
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
  const toast = useToast();
  const openInterviewer = useAIInterviewerLauncher();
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

  const enterGuestMode = () => {
    try {
      continueAsGuest();
      toast.success(t('guest.ready'));
    } catch (error) {
      toast.error(error.message);
    }
  };

  return (
    <div className="overflow-hidden">
      <section className="glass-panel relative isolate border-b py-14 sm:py-20">
        <div aria-hidden="true" className="absolute -right-24 -top-24 -z-10 h-80 w-80 rounded-full bg-indigo-200/50 blur-3xl dark:bg-indigo-700/20" />
        <div className="container grid items-center gap-10 lg:grid-cols-[1fr_1.05fr] lg:gap-14">
          <div className="max-w-2xl">
            <p className="mb-5 inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-white/80 px-3 py-1.5 text-sm font-semibold text-primary shadow-sm dark:border-indigo-800 dark:bg-slate-900/80 dark:text-indigo-200">
              <Sparkles aria-hidden="true" className="h-4 w-4" />
              {t('home.eyebrow')}
            </p>
            <h1 className="text-4xl font-bold leading-tight tracking-tight text-slate-950 dark:text-white sm:text-5xl lg:text-6xl">
              {t('home.title')}
            </h1>
            <p className="mt-5 max-w-xl text-lg leading-8 text-muted dark:text-muted-dark">{t('home.description')}</p>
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
                  {!isGuest && <Button variant="ghost" onClick={enterGuestMode}>{t('home.guestAction')}</Button>}
                </>
              )}
            </div>
          </div>

          <div aria-hidden="true" className="mx-auto flex aspect-[1.2] w-full max-w-2xl items-center justify-center rounded-3xl border border-white/30 bg-white/20 shadow-2xl shadow-indigo-950/10 ring-1 ring-white/10 backdrop-blur-md dark:border-white/10 dark:bg-slate-900/25">
            <div className="relative flex aspect-square w-2/3 items-center justify-center rounded-full border border-indigo-200/60 bg-white/45 shadow-xl backdrop-blur-md dark:border-indigo-800/60 dark:bg-slate-950/45">
              <div className="absolute inset-4 rounded-full border border-dashed border-indigo-200 dark:border-indigo-800" />
              <MessageSquareText className="h-20 w-20 text-primary sm:h-28 sm:w-28" strokeWidth={1.5} />
              <span className="absolute -right-3 top-1/4 rounded-full bg-white/65 p-3 text-primary shadow-md backdrop-blur-md dark:bg-slate-900/65">
                <Sparkles className="h-5 w-5" />
              </span>
              </div>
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
  );
}
