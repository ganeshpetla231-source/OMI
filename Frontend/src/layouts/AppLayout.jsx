import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { UserRole } from '../config/constants';import { useAuth } from '../context/AuthContext';
import { AIInterviewerProvider } from '../context/AIInterviewerContext';
import { useTranslation } from '../context/LanguageContext';
import { useOffline } from '../hooks/useOffline';
import { AIInterviewer } from '../components/interviewer/AIInterviewer';
import { ChangePasswordModal } from '../components/auth/ChangePasswordModal';
import { GuestBanner } from '../components/layout/GuestBanner';
import { Header } from '../components/layout/Header';
import { OfflineBanner } from '../components/layout/OfflineBanner';
import { Sidebar } from '../components/layout/Sidebar';
import { BackgroundVideo } from '../components/layout/BackgroundVideo';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';

const focusableSelector = 'a[href], button:not([disabled])';

export function AppLayout({ children }) {
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutLoading, setLogoutLoading] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const menuButtonRef = useRef(null);
  const drawerRef = useRef(null);
  const location = useLocation();
  const { isOnline, isServerReachable, pendingCount } = useOffline();
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const isAdmin = user?.role === UserRole.ADMIN;
  useEffect(() => {
    setUserMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!drawerOpen) return undefined;
    const drawer = drawerRef.current;
    const getFocusable = () => [...(drawer?.querySelectorAll(focusableSelector) || [])];
    getFocusable()[0]?.focus();
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = getFocusable();
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      menuButtonRef.current?.focus();
    };
  }, [drawerOpen]);

  const confirmLogout = async () => {
    setLogoutLoading(true);
    try {
      await logout();
      setLogoutOpen(false);
      setLogoutError('');
    } catch (error) {
      setLogoutError(error.message || t('auth.logoutFailed'));
    } finally {
      setLogoutLoading(false);
    }
  };

  return (
    <AIInterviewerProvider>
      <div className="app-layout app-layout--photo min-h-screen overflow-x-hidden text-slate-900 dark:text-slate-100">
        <BackgroundVideo />
        <div data-print-hide><OfflineBanner /></div>
        <div data-print-hide><GuestBanner /></div>
        <Sidebar
          collapsed={collapsed}
          drawerOpen={drawerOpen}
          drawerRef={drawerRef}
          isAdmin={isAdmin}
          onClose={() => setDrawerOpen(false)}
          onRequestLogout={() => {
            setLogoutError('');
            setLogoutOpen(true);
          }}
          t={t}
        />
        <div className={`min-h-screen transition-[margin] duration-300 ${collapsed ? 'lg:ml-20' : 'lg:ml-72'}`}>
          <Header
            collapsed={collapsed}
            drawerOpen={drawerOpen}
            isOnline={isOnline}
            isServerReachable={isServerReachable}
            menuButtonRef={menuButtonRef}
            onChangePassword={() => setChangePasswordOpen(true)}
            onOpenMobileMenu={() => setDrawerOpen(true)}
            onRequestLogout={() => {
              setLogoutError('');
              setLogoutOpen(true);
            }}
            onToggleSidebar={() => setCollapsed((value) => !value)}
            pendingCount={pendingCount}
            t={t}
            user={user}
            userMenuOpen={userMenuOpen}
            setUserMenuOpen={setUserMenuOpen}
          />
          <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8">
            {children}
          </div>
        </div>
        <ChangePasswordModal open={changePasswordOpen} onClose={() => setChangePasswordOpen(false)} />
        <ConfirmDialog
          open={logoutOpen}
          onClose={() => {
            if (!logoutLoading) setLogoutOpen(false);
          }}
          onConfirm={() => { void confirmLogout(); }}
          title={t('layout.logoutTitle')}
          description={logoutError || t('layout.logoutDescription')}
          confirmLabel={t('layout.signOut')}
          cancelLabel={t('common.cancel')}
          loading={logoutLoading}
        />
        <AIInterviewer />
      </div>
    </AIInterviewerProvider>
  );
}
