import { Link } from 'react-router-dom';
import { LogOut, Menu, PanelLeftClose, PanelLeftOpen, UserRound } from 'lucide-react';
import { ROUTES } from '../../config/routes';
import { Button } from '../ui/Button';
import { ThemeToggle } from './ThemeToggle';
import { LanguageSelector } from './LanguageSelector';

export function Header({
  collapsed,
  drawerOpen,
  isOnline,
  isServerReachable,
  menuButtonRef,
  onChangePassword,
  onOpenMobileMenu,
  onRequestLogout,
  onToggleSidebar,
  pendingCount,
  t,
  user,
  userMenuOpen,
  setUserMenuOpen,
}) {
  const SidebarToggle = collapsed ? PanelLeftOpen : PanelLeftClose;
  const statusLabel = !isOnline
    ? t('offline.offline')
    : !isServerReachable
      ? t('offline.serverUnreachable')
      : pendingCount
        ? t('offline.pending', { count: pendingCount })
        : t('layout.online');

  return (
    <header
      data-print-hide
      className="app-topbar sticky top-0 z-30 flex min-h-16 items-center justify-between border-b px-4 sm:px-6"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Button
          ref={menuButtonRef}
          variant="ghost"
          size="icon"
          className="lg:hidden"
          aria-label={t('layout.menu')}
          aria-expanded={drawerOpen}
          aria-controls="mobile-navigation"
          onClick={onOpenMobileMenu}
        >
          <Menu aria-hidden="true" className="h-5 w-5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="hidden lg:inline-flex"
          aria-label={collapsed ? t('layout.expandSidebar') : t('layout.collapseSidebar')}
          aria-expanded={!collapsed}
          aria-controls="desktop-navigation"
          title={collapsed ? t('layout.expandSidebar') : t('layout.collapseSidebar')}
          onClick={onToggleSidebar}
        >
          <SidebarToggle aria-hidden="true" className="h-5 w-5" />
        </Button>
        <img src="/omi-logo.png" alt={t('app.name')} className="h-12 w-[72px] object-contain lg:hidden" />
        <span className="hidden items-center gap-2 text-sm text-muted dark:text-muted-dark sm:inline-flex">
          <span className={`h-2 w-2 rounded-full ${isOnline && isServerReachable ? 'bg-success' : 'bg-warning'}`} />
          <span className="truncate">{statusLabel}</span>
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <LanguageSelector />
        <ThemeToggle />
        <div className="relative">
          <Button
            variant="ghost"
            aria-label={t('nav.userMenu')}
            aria-expanded={userMenuOpen}
            onClick={() => setUserMenuOpen((open) => !open)}
          >
            <UserRound aria-hidden="true" className="h-4 w-4 sm:hidden" />
            <span className="hidden max-w-36 truncate sm:inline">{user?.name || t('layout.menu')}</span>
          </Button>
          {userMenuOpen && (
            <div className="absolute right-0 top-full z-40 mt-2 min-w-48 rounded-2xl border border-slate-200 bg-white/95 p-2 shadow-xl backdrop-blur dark:border-slate-700 dark:bg-slate-900/95">
              <Link
                to={ROUTES.PROFILE}
                onClick={() => setUserMenuOpen(false)}
                className="flex min-h-touch items-center rounded-xl px-3 text-sm hover:bg-primary-light dark:hover:bg-slate-800"
              >
                {t('layout.myProfile')}
              </Link>
              <Link
                to={ROUTES.SETTINGS}
                onClick={() => setUserMenuOpen(false)}
                className="flex min-h-touch items-center rounded-xl px-3 text-sm hover:bg-primary-light dark:hover:bg-slate-800"
              >
                {t('layout.settings')}
              </Link>
              <Button
                variant="ghost"
                className="w-full justify-start"
                onClick={() => {
                  setUserMenuOpen(false);
                  onChangePassword();
                }}
              >
                {t('layout.changePassword')}
              </Button>
              <Button
                variant="ghost"
                className="w-full justify-start text-danger hover:bg-red-50 dark:hover:bg-red-950/40"
                onClick={() => {
                  setUserMenuOpen(false);
                  onRequestLogout();
                }}
              >
                <LogOut aria-hidden="true" className="h-4 w-4" />
                {t('layout.signOut')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
