import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { PublicLayout } from '../layouts/PublicLayout';
import { AppLayout } from '../layouts/AppLayout';
import { Skeleton } from '../components/ui/Skeleton';
import { ErrorState } from '../components/ui/ErrorState';
import { ROUTES } from '../config/routes';
import { useAuth } from '../context/AuthContext';
import { useTranslation } from '../context/LanguageContext';
import { AdminRoute, GuestOrAuthRoute, PublicOnlyRoute } from './ProtectedRoute';
import { initializeQuestionCache } from '../services/offline/localQuestions';
import { Button } from '../components/ui/Button';
import { IntroScreen } from '../pages/IntroScreen';
import { AIInterviewerProvider } from '../context/AIInterviewerContext';
import { AIInterviewer } from '../components/interviewer/AIInterviewer';
import { questionsApi } from '../services/api/questionsApi';

const loadInterviewSetupPage = () => import('../pages/InterviewSetupPage');
const loadPracticePage = () => import('../pages/PracticePage');
const loadQuestionBankPage = () => import('../pages/QuestionBankPage');

export function preloadAuthenticatedFeatures(isAuthenticated) {
  if (!isAuthenticated) return Promise.resolve([]);
  return questionsApi.initialize().then(async () => {
    const pages = await Promise.all([
      loadInterviewSetupPage(),
      loadPracticePage(),
      loadQuestionBankPage(),
    ]);
    await Promise.all([
      questionsApi.getCategories(),
      questionsApi.getRoles({ category: 'general' }),
      questionsApi.getSkills({ category: 'general' }),
      questionsApi.list({ page: 1, limit: 8 }),
      questionsApi.list({ category: 'communication', language: 'en', page: 1, limit: 100 }),
    ]);
    return pages;
  });
}

const HomePage = lazy(() => import('../pages/HomePage'));
const DashboardPage = lazy(() => import('../pages/DashboardPage'));
const PracticePage = lazy(loadPracticePage);
const QuestionBankPage = lazy(loadQuestionBankPage);
const NotesPage = lazy(() => import('../pages/NotesPage'));
const ResumePage = lazy(() => import('../pages/ResumePage'));
const InterviewSetupPage = lazy(loadInterviewSetupPage);
const OfflineInterviewCoachPage = lazy(() => import('../pages/OfflineInterviewCoachPage'));
const InterviewReadinessPage = lazy(() => import('../pages/InterviewReadinessPage'));
const InterviewPage = lazy(() => import('../pages/InterviewPage'));
const ReportHistoryPage = lazy(() => import('../pages/ReportHistoryPage'));
const ReportDetailsPage = lazy(() => import('../pages/ReportDetailsPage'));
const ReportProgressPage = lazy(() => import('../pages/ReportProgressPage'));
const ReportComparePage = lazy(() => import('../pages/ReportComparePage'));
const AIFeedbackPage = lazy(() => import('../pages/AIFeedbackPage'));
const HelpSupportPage = lazy(() => import('../pages/HelpSupportPage'));
const NotFoundPage = lazy(() => import('../pages/NotFoundPage'));
const LoginPage = lazy(() => import('../pages/LoginPage'));
const RegisterPage = lazy(() => import('../pages/RegisterPage'));
const ForbiddenPage = lazy(() => import('../pages/ForbiddenPage'));
const ProfilePage = lazy(() => import('../pages/ProfilePage'));
const SettingsPage = lazy(() => import('../pages/SettingsPage'));
const AdminDashboardPage = lazy(() => import('../pages/AdminDashboardPage'));
const AdminQuestionsPage = lazy(() => import('../pages/AdminQuestionsPage'));

function PageFallback() {
  return (
    <div className="container space-y-4 py-12" aria-label="Loading page">
      <Skeleton className="h-10 w-2/3 max-w-lg" />
      <Skeleton className="h-5 w-full max-w-xl" />
      <Skeleton className="h-5 w-4/5 max-w-lg" />
    </div>
  );
}

// True until the home route has been shown once in this page load: opening the app always plays the
// intro and then the home page, even for a user who is still signed in from a previous visit.
let appOpening = true;

export function resetAppOpeningForTests() {
  appOpening = true;
}

export function HomeRoute() {
  const { isAuthenticated } = useAuth();
  const location = useLocation();
  const [isAppOpening] = useState(() => appOpening && !location.state?.skipIntro);
  // A guest who signs out has already seen the intro, so they come straight back to the home page.
  const [introComplete, setIntroComplete] = useState(() => Boolean(location.state?.skipIntro));
  useEffect(() => {
    appOpening = false;
  }, []);
  // Later visits to "/" in the same session: a signed-in user goes straight to the dashboard.
  if (!introComplete && (isAppOpening || !isAuthenticated)) return <IntroScreen onComplete={() => setIntroComplete(true)} />;
  return isAuthenticated && !isAppOpening
    ? <AppLayout><DashboardPage /></AppLayout>
    : (
      <AIInterviewerProvider>
        <PublicLayout><HomePage /></PublicLayout>
        <AIInterviewer />
      </AIInterviewerProvider>
    );
}

function QuestionBankRoute() {
  const { isAuthenticated, isGuest } = useAuth();
  return isAuthenticated || isGuest
    ? <AppLayout><QuestionBankPage /></AppLayout>
    : (
      <AIInterviewerProvider>
        <PublicLayout><QuestionBankPage /></PublicLayout>
        <AIInterviewer />
      </AIInterviewerProvider>
    );
}

function AuthBootstrap() {
  const { loading, restoreError, refreshUser } = useAuth();
  const { t } = useTranslation();
  if (loading) return <PageFallback />;
  if (restoreError) {
    return (
      <main className="container flex min-h-screen items-center justify-center py-12">
        <ErrorState
          title={t('errors.sessionRestoreTitle')}
          message={restoreError.message || t('errors.sessionRestoreMessage')}
          onRetry={() => { void refreshUser().catch(() => undefined); }}
        />
      </main>
    );
  }
  return null;
}

function QuestionCacheBootstrap() {
  const { t } = useTranslation();
  const [error, setError] = useState(null);
  const initialize = useCallback(async () => {
    try {
      await initializeQuestionCache();
      setError(null);
    } catch (initializationError) {
      setError(initializationError);
    }
  }, []);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  if (!error) return null;
  return (
    <div role="alert" className="fixed bottom-4 left-4 right-4 z-40 mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-white p-4 text-sm shadow-lg dark:bg-slate-900">
      <p>{t('questionBank.cacheInitError')} {error.message}</p>
      <Button size="sm" onClick={() => { void initialize(); }}>{t('common.retry')}</Button>
    </div>
  );
}

export function AppRoutes() {
  const { isAuthenticated, loading, restoreError } = useAuth();
  const location = useLocation();
  useEffect(() => {
    if (!isAuthenticated || loading || restoreError) return;
    void preloadAuthenticatedFeatures(true).catch((error) => {
      console.error('Unable to preload authenticated interview features.', error);
    });
  }, [isAuthenticated, loading, restoreError]);

  // The opening intro is only for an app that opens on the home page; opening another page first ends it.
  useEffect(() => {
    if (location.pathname !== ROUTES.HOME) appOpening = false;
  }, [location.pathname]);
  return (
    <>
      <QuestionCacheBootstrap />
      {loading || restoreError ? <AuthBootstrap /> : (
        <Suspense fallback={<PageFallback />}>
          <Routes>
            <Route path={ROUTES.HOME} element={<HomeRoute />} />
            <Route path={ROUTES.DASHBOARD} element={<GuestOrAuthRoute><AppLayout><DashboardPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.PRACTICE} element={<GuestOrAuthRoute><AppLayout><PracticePage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.QUESTION_BANK} element={<QuestionBankRoute />} />
            <Route path={ROUTES.NOTES} element={<GuestOrAuthRoute><AppLayout><NotesPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.RESUME} element={<GuestOrAuthRoute><AppLayout><ResumePage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.INTERVIEW_SETUP} element={<GuestOrAuthRoute><AppLayout><InterviewSetupPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.OFFLINE_COACH} element={<GuestOrAuthRoute><AppLayout><OfflineInterviewCoachPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path="/interview/offline" element={<GuestOrAuthRoute><AppLayout><OfflineInterviewCoachPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.INTERVIEW_CHECK} element={<GuestOrAuthRoute><AppLayout><InterviewReadinessPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.INTERVIEW} element={<GuestOrAuthRoute><AppLayout><InterviewPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.REPORTS} element={<GuestOrAuthRoute><AppLayout><ReportHistoryPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.REPORT_PROGRESS} element={<GuestOrAuthRoute><AppLayout><ReportProgressPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.REPORT_COMPARE} element={<GuestOrAuthRoute><AppLayout><ReportComparePage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.REPORT_DETAIL} element={<GuestOrAuthRoute><AppLayout><ReportDetailsPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.AI_FEEDBACK} element={<GuestOrAuthRoute><AppLayout><AIFeedbackPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.HELP} element={<GuestOrAuthRoute><AppLayout><HelpSupportPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.PROFILE} element={<GuestOrAuthRoute><AppLayout><ProfilePage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.SETTINGS} element={<GuestOrAuthRoute><AppLayout><SettingsPage /></AppLayout></GuestOrAuthRoute>} />
            <Route path={ROUTES.ADMIN} element={<AdminRoute><AppLayout><AdminDashboardPage /></AppLayout></AdminRoute>} />
            <Route path={ROUTES.ADMIN_QUESTIONS} element={<AdminRoute><AppLayout><AdminQuestionsPage /></AppLayout></AdminRoute>} />
            <Route path={ROUTES.LOGIN} element={<PublicOnlyRoute><LoginPage /></PublicOnlyRoute>} />
            <Route path={ROUTES.REGISTER} element={<PublicOnlyRoute><RegisterPage /></PublicOnlyRoute>} />
            <Route path={ROUTES.FORBIDDEN} element={<PublicLayout><ForbiddenPage /></PublicLayout>} />
            <Route path="*" element={<PublicLayout><NotFoundPage /></PublicLayout>} />
          </Routes>
        </Suspense>
      )}
    </>
  );
}
