import { Outlet } from 'react-router-dom';
import { useTranslation } from '../context/LanguageContext';
import { Navbar } from '../components/layout/Navbar';
import { OfflineBanner } from '../components/layout/OfflineBanner';
import { GuestBanner } from '../components/layout/GuestBanner';

export function PublicLayout({ children }) {
  const { t } = useTranslation();
  return (
    <div className="omi-photo-layout flex min-h-screen flex-col bg-transparent text-slate-900 dark:text-slate-100">
      <OfflineBanner />
      <GuestBanner />
      <Navbar />
      <main className="flex-1">{children || <Outlet />}</main>
      <footer className="glass-navigation border-t py-5 text-center text-sm text-muted dark:text-muted-dark">
        <p>{t('layout.footer')}</p>
      </footer>
    </div>
  );
}
