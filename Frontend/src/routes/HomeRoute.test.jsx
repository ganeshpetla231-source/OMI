import { fireEvent, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeRoute } from './AppRoutes';

const mocks = vi.hoisted(() => ({
  auth: { isAuthenticated: false }
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => mocks.auth
}));

vi.mock('../layouts/PublicLayout', () => ({
  PublicLayout: ({ children }) => children
}));

vi.mock('../layouts/AppLayout', () => ({
  AppLayout: ({ children }) => children
}));

vi.mock('../pages/IntroScreen', () => ({
  IntroScreen: ({ onComplete }) => <button onClick={onComplete}>Finish intro</button>
}));

vi.mock('../pages/HomePage', () => ({
  default: () => <p>Public homepage</p>
}));

vi.mock('../pages/DashboardPage', () => ({
  default: () => <p>Guest dashboard</p>
}));

vi.mock('../context/AIInterviewerContext', () => ({
  AIInterviewerProvider: ({ children }) => children
}));

vi.mock('../components/interviewer/AIInterviewer', () => ({
  AIInterviewer: () => null
}));

function renderHomeRoute(state) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/', state }]}>
      <Suspense fallback={<p>Loading</p>}>
        <HomeRoute />
      </Suspense>
    </MemoryRouter>
  );
}

describe('HomeRoute', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mocks.auth.isAuthenticated = false;
  });

  it('shows the homepage at the root for a returning guest', async () => {
    renderHomeRoute();
    fireEvent.click(screen.getByRole('button', { name: 'Finish intro' }));

    expect(await screen.findByText('Public homepage')).toBeInTheDocument();
    expect(screen.queryByText('Guest dashboard')).not.toBeInTheDocument();
  });

  it('sends an authenticated user straight to the dashboard without the intro', async () => {
    mocks.auth.isAuthenticated = true;
    renderHomeRoute();

    expect(screen.queryByRole('button', { name: 'Finish intro' })).not.toBeInTheDocument();
    expect(await screen.findByText('Guest dashboard')).toBeInTheDocument();
  });

  it('still shows the intro to a visitor who is not signed in', () => {
    renderHomeRoute();

    expect(screen.getByRole('button', { name: 'Finish intro' })).toBeInTheDocument();
    expect(screen.queryByText('Public homepage')).not.toBeInTheDocument();
  });

  it('brings a guest who signed out straight back to the homepage without the intro', async () => {
    renderHomeRoute({ skipIntro: true });

    expect(screen.queryByRole('button', { name: 'Finish intro' })).not.toBeInTheDocument();
    expect(await screen.findByText('Public homepage')).toBeInTheDocument();
  });
});
