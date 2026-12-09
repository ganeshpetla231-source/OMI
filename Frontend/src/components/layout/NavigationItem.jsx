import { Link, useLocation } from 'react-router-dom';
import { ROUTES } from '../../config/routes';

export function NavigationItem({ to, label, icon: Icon, collapsed = false, onNavigate }) {
  const { pathname } = useLocation();
  const isCurrentLocation = pathname === to
    || (to === ROUTES.DASHBOARD && pathname === ROUTES.HOME)
    || (to === ROUTES.INTERVIEW_SETUP && pathname.startsWith('/interview/'))
    || (to === ROUTES.REPORTS && /^\/reports\/(?!progress(?:\/|$))/.test(pathname))
    || (to === ROUTES.ADMIN && pathname.startsWith(`${ROUTES.ADMIN}/`));
  return (
    <Link
      to={to}
      aria-current={isCurrentLocation ? 'page' : undefined}
      title={collapsed ? label : undefined}
      aria-label={collapsed ? label : undefined}
      onClick={onNavigate}
      className={`group flex min-h-11 items-center rounded-xl text-sm font-medium transition-all duration-200 ${
        collapsed ? 'justify-center px-2' : 'gap-3 px-3'
      } ${
        isCurrentLocation
          ? 'bg-primary-light text-primary shadow-sm ring-1 ring-primary/15 dark:bg-indigo-950 dark:text-indigo-200'
          : 'text-slate-700 hover:bg-white/70 hover:text-primary dark:text-slate-200 dark:hover:bg-slate-800/70'
      }`}
    >
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white/70 text-primary shadow-sm ring-1 ring-slate-200/70 transition-transform group-hover:-translate-y-0.5 dark:bg-slate-800 dark:ring-slate-700">
        <Icon aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.8} />
      </span>
      <span className={collapsed ? 'sr-only' : 'truncate'}>{label}</span>
    </Link>
  );
}
