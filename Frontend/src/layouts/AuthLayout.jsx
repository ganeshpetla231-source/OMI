import { Link } from 'react-router-dom';
import { useTranslation } from '../context/LanguageContext';
import { OfflineBanner } from '../components/layout/OfflineBanner';
import { GuestBanner } from '../components/layout/GuestBanner';
import { ThemeToggle } from '../components/layout/ThemeToggle';
import { LanguageSelector } from '../components/layout/LanguageSelector';

export function AuthLayout({ title, children }) {
  const { t } = useTranslation();
  return (
    <div className="omi-photo-layout flex min-h-screen flex-col bg-transparent text-slate-900 dark:text-slate-100">
      <OfflineBanner />
      <GuestBanner />
      <header className="glass-navigation flex min-h-16 items-center justify-between border-b px-4 sm:px-6">
        <Link to="/" aria-label={t('app.name')} className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <img src="/omi-logo.png" alt={t('app.name')} className="h-14 w-[84px] object-contain" />
        </Link>
        <div className="flex items-center gap-2">
          <LanguageSelector />
          <ThemeToggle />
        </div>
      </header>
      <main className="flex flex-1 items-center justify-center px-4 py-10">
        <div className="w-full max-w-md">
          <section className="glass-panel rounded-2xl border p-6 sm:p-8">
            {title && <h1 className="mb-5 text-xl font-semibold text-slate-900 dark:text-white">{title}</h1>}
            {children}
          </section>
        </div>
      </main>
    </div>
  );
}
