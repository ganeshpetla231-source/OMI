import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Sparkles } from 'lucide-react';
import { EvaluationMethodBadge, ScoreBadge } from '../components/reports/ReportComponents';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { ErrorState } from '../components/ui/ErrorState';
import { Skeleton } from '../components/ui/Skeleton';
import { useTranslation } from '../context/LanguageContext';
import { ROUTES } from '../config/routes';
import { reportsApi } from '../services/api/reportsApi';
import { reportScore } from '../utils/reportUtils';

function formatDate(value, language) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(date);
}

export default function AIFeedbackPage() {
  const { t, language } = useTranslation();
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [offline, setOffline] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await reportsApi.list({ page: 1, limit: 10 });
      setReports(Array.isArray(result.items) ? result.items : []);
      setOffline(Boolean(result.offline));
      setError(null);
    } catch (loadError) {
      setError(loadError);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <main className="mx-auto max-w-7xl">
      <header className="mb-6">
        <p className="text-sm font-semibold text-primary">{t('feedback.eyebrow')}</p>
        <h1 className="mt-1 flex items-center gap-2 text-3xl font-bold tracking-tight">
          <Sparkles aria-hidden="true" className="h-7 w-7 text-primary" />
          {t('feedback.title')}
        </h1>
        <p className="mt-2 max-w-2xl text-muted dark:text-muted-dark">{t('feedback.description')}</p>
      </header>

      {offline && <p role="status" className="mb-4 text-sm text-muted dark:text-muted-dark">{t('feedback.offline')}</p>}
      {loading ? (
        <div className="space-y-4" aria-label={t('feedback.loading')}>
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-36 w-full" />
        </div>
      ) : error ? (
        <ErrorState
          title={t('feedback.loadError')}
          message={error.message}
          retryLabel={t('common.retry')}
          onRetry={() => { void load(); }}
        />
      ) : reports.length ? (
        <section aria-label={t('feedback.title')} className="grid gap-4 xl:grid-cols-2">
          {reports.map((report) => {
            const strengths = Array.isArray(report.strengths) ? report.strengths : [];
            const suggestions = Array.isArray(report.suggestions) ? report.suggestions : [];
            return (
              <Card key={report.id} className="flex flex-col gap-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-muted dark:text-muted-dark">
                      {formatDate(report.createdAt, language)}
                      {report.category ? ` · ${t(`questionBank.categories.${report.category}`)}` : ''}
                    </p>
                    <h2 className="mt-1 truncate text-lg font-semibold text-slate-950 dark:text-white">
                      {report.title || t('reports.untitled')}
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ScoreBadge score={reportScore(report)} />
                    <EvaluationMethodBadge method={report.method} />
                  </div>
                </div>

                {(strengths.length > 0 || suggestions.length > 0) && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {strengths.length > 0 && (
                      <div className="rounded-xl bg-success-light p-3 dark:bg-green-950/40">
                        <h3 className="text-sm font-semibold">{t('feedback.strengths')}</h3>
                        <p className="mt-1 line-clamp-2 text-sm text-muted dark:text-muted-dark">{strengths.slice(0, 2).join(' · ')}</p>
                      </div>
                    )}
                    {suggestions.length > 0 && (
                      <div className="rounded-xl bg-primary-light p-3 dark:bg-indigo-950/50">
                        <h3 className="text-sm font-semibold">{t('feedback.improvements')}</h3>
                        <p className="mt-1 line-clamp-2 text-sm text-muted dark:text-muted-dark">{suggestions.slice(0, 2).join(' · ')}</p>
                      </div>
                    )}
                  </div>
                )}

                <Link
                  to={ROUTES.REPORT_DETAIL.replace(':id', encodeURIComponent(report.id))}
                  className="mt-auto inline-flex min-h-10 items-center gap-2 self-start rounded-lg px-3 text-sm font-semibold text-primary transition-colors hover:bg-primary-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:hover:bg-indigo-950"
                >
                  {t('feedback.openReport')}
                  <ArrowUpRight aria-hidden="true" className="h-4 w-4" />
                </Link>
              </Card>
            );
          })}
        </section>
      ) : (
        <Card>
          <EmptyState
            title={t('feedback.emptyTitle')}
            description={t('feedback.emptyDescription')}
            action={(
              <Link to={ROUTES.INTERVIEW_SETUP} className="hero-primary-action inline-flex min-h-touch items-center rounded-lg px-4 text-sm font-medium text-white">
                {t('dashboard.beginPractice')}
              </Link>
            )}
          />
        </Card>
      )}
    </main>
  );
}
