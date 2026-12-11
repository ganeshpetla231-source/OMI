import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/ui/Toast';

const { authState } = vi.hoisted(() => ({
  authState: {
    user: { name: 'Test User', role: 'user' },
    logout: vi.fn(),
  },
}));

vi.mock('../context/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('../context/LanguageContext', () => ({
  useTranslation: () => ({
    t: (key) => ({
      'layout.applicationNavigation': 'Application navigation',
      'layout.aiFeedback': 'AI feedback',
      'layout.brandSubtitle': 'Offline Mock Interview',
      'layout.collapseSidebar': 'Collapse sidebar',
      'layout.dashboard': 'Dashboard',
      'layout.expandSidebar': 'Expand sidebar',
      'layout.helpSupport': 'Help & support',
      'layout.interviewHistory': 'Interview history',
      'layout.logoutDescription': 'Confirm sign out',
      'layout.logoutTitle': 'Sign out?',
      'layout.logout': 'Logout',
      'layout.mainMenu': 'Main menu',
      'layout.menu': 'Menu',
      'layout.myNotes': 'My notes',
      'layout.myProfile': 'My profile',
      'layout.personal': 'Personal',
      'layout.performanceAnalytics': 'Performance analytics',
      'layout.practice': 'Communication practice',
      'layout.resumeBuilder': 'Resume builder',
      'layout.settings': 'Settings',
      'layout.signOut': 'Sign out',
      'layout.startInterview': 'Start mock interview',
      'nav.questions': 'Question bank',
      'nav.userMenu': 'Open user menu',
      'app.name': 'OMI',
      'common.cancel': 'Cancel',
    }[key] || key),
  }),
}));
vi.mock('../hooks/useOffline', () => ({
  useOffline: () => ({ isOnline: true, isServerReachable: true, pendingCount: 0 }),
}));
vi.mock('../components/layout/ThemeToggle', () => ({ ThemeToggle: () => null }));
vi.mock('../components/layout/OfflineBanner', () => ({ OfflineBanner: () => null }));
vi.mock('../components/layout/GuestBanner', () => ({ GuestBanner: () => null }));
vi.mock('../components/auth/ChangePasswordModal', () => ({ ChangePasswordModal: () => null }));

import { AppLayout } from './AppLayout';

function renderLayout(path = '/') {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]} future={{ v7_relativeSplatPath: true, v7_startTransition: true }}>
        <AppLayout><div>Current page</div></AppLayout>
      </MemoryRouter>
    </ToastProvider>,
  );
}

describe('AppLayout navigation', () => {
  beforeEach(() => {
    authState.logout.mockReset();
    authState.logout.mockResolvedValue(undefined);
  });

  it('shows the requested destinations and the current dashboard state', () => {
    renderLayout();

    expect(screen.getByRole('link', { name: 'OMI — Offline Mock Interview' }).querySelector('img')).toHaveAttribute('src', '/omi-logo.png');
    expect(screen.getByRole('img', { name: 'OMI' })).toHaveAttribute('src', '/omi-logo.png');

    for (const label of [
      'Dashboard',
      'Start mock interview',
      'Communication practice',
      'Question bank',
      'Interview history',
      'My notes',
      'Resume builder',
      'Performance analytics',
      'AI feedback',
      'My profile',
      'Settings',
      'Help & support',
    ]) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
  });

  it('collapses the desktop sidebar while keeping its items accessible', () => {
    renderLayout();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));

    expect(document.getElementById('desktop-navigation')).toHaveClass('w-20');
    expect(screen.getByRole('link', { name: 'My notes' })).toHaveAttribute('title', 'My notes');
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('uses the photo background on every signed-in page and follows the chosen theme', () => {
    for (const path of ['/dashboard', '/notes', '/settings']) {
      const { container, unmount } = renderLayout(path);
      const layout = container.querySelector('.app-layout');
      expect(layout).toHaveClass('app-layout--photo', 'text-slate-900', 'dark:text-slate-100');
      expect(layout).not.toHaveClass('dark');
      unmount();
    }
  });

  it('requires confirmation before signing out', async () => {
    renderLayout();
    fireEvent.click(screen.getByRole('button', { name: 'Logout' }));

    const dialog = screen.getByRole('dialog', { name: 'Sign out?' });
    expect(authState.logout).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));

    expect(authState.logout).toHaveBeenCalledOnce();
  });
});
