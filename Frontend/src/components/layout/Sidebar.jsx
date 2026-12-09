import { Link } from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  BookOpenCheck,
  CircleHelp,
  FileText,
  Gauge,
  History,
  LogOut,
  MessageCircle,
  Mic,
  Settings2,
  ShieldCheck,
  Sparkles,
  StickyNote,
  UserRound,
  X,
} from 'lucide-react';
import { ROUTES } from '../../config/routes';
import { Button } from '../ui/Button';
import { NavigationItem } from './NavigationItem';

function NavigationSections({ collapsed, isAdmin, onNavigate, onRequestLogout, t }) {
  const mainItems = [
    { to: ROUTES.DASHBOARD, label: t('layout.dashboard'), icon: Gauge },
    { to: ROUTES.INTERVIEW_SETUP, label: t('layout.startInterview'), icon: Mic },
    { to: ROUTES.OFFLINE_COACH, label: t('nav.offlineCoach'), icon: FileText },
    { to: ROUTES.PRACTICE, label: t('layout.practice'), icon: MessageCircle },
    { to: ROUTES.QUESTION_BANK, label: t('nav.questions'), icon: BookOpen },
    { to: ROUTES.REPORTS, label: t('layout.interviewHistory'), icon: History },
    { to: ROUTES.NOTES, label: t('layout.myNotes'), icon: StickyNote },
    { to: ROUTES.RESUME, label: t('layout.resumeBuilder'), icon: FileText },
    { to: ROUTES.REPORT_PROGRESS, label: t('layout.performanceAnalytics'), icon: BarChart3 },
    { to: ROUTES.AI_FEEDBACK, label: t('layout.aiFeedback'), icon: Sparkles },
  ];
  const personalItems = [
    { to: ROUTES.PROFILE, label: t('layout.myProfile'), icon: UserRound },
    { to: ROUTES.SETTINGS, label: t('layout.settings'), icon: Settings2 },
    { to: ROUTES.HELP, label: t('layout.helpSupport'), icon: CircleHelp },
  ];
  const sectionTitleClass = collapsed
    ? 'sr-only'
    : 'px-3 pb-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 dark:text-slate-400';

  return (
    <nav aria-label={t('layout.applicationNavigation')} className="flex flex-col gap-1">
      <p className={sectionTitleClass}>{t('layout.mainMenu')}</p>
      {mainItems.map((item) => (
        <NavigationItem key={item.to} {...item} collapsed={collapsed} onNavigate={onNavigate} />
      ))}

      <p className={`${sectionTitleClass} mt-5 border-t border-slate-200 pt-4 dark:border-slate-700`}>
        {t('layout.personal')}
      </p>
      {personalItems.map((item) => (
        <NavigationItem key={item.to} {...item} collapsed={collapsed} onNavigate={onNavigate} />
      ))}
      <button
        type="button"
        title={collapsed ? t('layout.logout') : undefined}
        aria-label={collapsed ? t('layout.logout') : undefined}
        onClick={() => {
          onNavigate();
          onRequestLogout();
        }}
        className={`group flex min-h-11 items-center rounded-xl text-sm font-medium text-slate-700 transition-colors hover:bg-red-50 hover:text-danger dark:text-slate-200 dark:hover:bg-red-950/40 ${
          collapsed ? 'justify-center px-2' : 'gap-3 px-3'
        }`}
      >
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-danger transition-transform group-hover:-translate-y-0.5">
          <LogOut aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.8} />
        </span>
        <span className={collapsed ? 'sr-only' : 'truncate'}>{t('layout.logout')}</span>
      </button>

      {isAdmin && (
        <>
          <p className={`${sectionTitleClass} mt-5 border-t border-slate-200 pt-4 dark:border-slate-700`}>
            {t('admin.sectionTitle')}
          </p>
          <NavigationItem
            to={ROUTES.ADMIN}
            label={t('admin.dashboardTitle')}
            icon={ShieldCheck}
            collapsed={collapsed}
            onNavigate={onNavigate}
          />
          <NavigationItem
            to={ROUTES.ADMIN_QUESTIONS}
            label={t('admin.questionsTitle')}
            icon={BookOpenCheck}
            collapsed={collapsed}
            onNavigate={onNavigate}
          />
        </>
      )}
    </nav>
  );
}

export function Sidebar({
  collapsed,
  drawerOpen,
  drawerRef,
  isAdmin,
  onClose,
  onRequestLogout,
  t,
}) {
  const closeDrawer = () => onClose();
  const brand = (compact = collapsed) => (
    <Link
      to={ROUTES.HOME}
      onClick={drawerOpen ? closeDrawer : undefined}
      title={compact ? t('layout.brandSubtitle') : undefined}
      aria-label={`${t('app.name')} — ${t('layout.brandSubtitle')}`}
      className={`flex min-h-touch items-center rounded-xl text-primary transition-colors hover:bg-white/60 dark:hover:bg-slate-800/60 ${
        compact ? 'justify-center' : 'gap-3 px-2'
      }`}
    >
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-primary-light to-white text-primary shadow-[4px_4px_10px_var(--app-shadow),-4px_-4px_10px_var(--app-highlight)] dark:from-indigo-950 dark:to-slate-800">
        <Mic aria-hidden="true" className="h-5 w-5" strokeWidth={2} />
      </span>
      {!compact && (
        <span className="min-w-0">
          <span className="block text-lg font-bold leading-tight">{t('app.name')}</span>
          <span className="block truncate text-[11px] font-medium text-muted dark:text-muted-dark">
            {t('layout.brandSubtitle')}
          </span>
        </span>
      )}
    </Link>
  );

  return (
    <>
      <aside
        id="desktop-navigation"
        data-print-hide
        className={`app-sidebar fixed inset-y-0 left-0 z-40 hidden overflow-y-auto border-r p-4 transition-[width] duration-300 lg:block ${
          collapsed ? 'w-20' : 'w-72'
        }`}
      >
        <div className="mb-7">{brand()}</div>
        <NavigationSections
          collapsed={collapsed}
          isAdmin={isAdmin}
          onNavigate={() => {}}
          onRequestLogout={onRequestLogout}
          t={t}
        />
      </aside>

      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[2px] lg:hidden"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeDrawer();
          }}
        >
          <aside
            ref={drawerRef}
            id="mobile-navigation"
            role="dialog"
            aria-modal="true"
            aria-label={t('layout.applicationNavigation')}
            className="app-sidebar h-full w-[min(21rem,88vw)] overflow-y-auto border-r p-5 shadow-2xl"
          >
            <div className="mb-6 flex items-start justify-between gap-3">
              <div>{brand(false)}</div>
              <Button variant="ghost" size="icon" aria-label={t('layout.closeMenu')} onClick={closeDrawer}>
                <X aria-hidden="true" className="h-5 w-5" />
              </Button>
            </div>
            <NavigationSections
              collapsed={false}
              isAdmin={isAdmin}
              onNavigate={closeDrawer}
              onRequestLogout={onRequestLogout}
              t={t}
            />
          </aside>
        </div>
      )}
    </>
  );
}
