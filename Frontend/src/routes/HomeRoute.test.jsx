import { fireEvent, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeRoute, preloadAuthenticatedFeatures, resetAppOpeningForTests } from './AppRoutes';

const mocks = vi.hoisted(() => ({
  auth: { isAuthenticated: false },
  questionsApi: {
    initialize: vi.fn().mockResolvedValue(undefined),
    getCategories: vi.fn().mockResolvedValue({ items: [] }),
    getRoles: vi.fn().mockResolvedValue({ items: [] }),
    getSkills: vi.fn().mockResolvedValue({ items: [] }),
    list: vi.fn().mockResolvedValue({ items: [] }),
  },
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => mocks.auth
}));

vi.mock('../services/api/questionsApi', () => ({
  questionsApi: mocks.questionsApi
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
  beforeEach(() => {
    resetAppOpeningForTests();
  });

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

  it('opens the app with the intro and then the homepage, even for a signed-in user', async () => {
    mocks.auth.isAuthenticated = true;
    renderHomeRoute();

    fireEvent.click(screen.getByRole('button', { name: 'Finish intro' }));
    expect(await screen.findByText('Public homepage')).toBeInTheDocument();
    expect(screen.queryByText('Guest dashboard')).not.toBeInTheDocument();
  });

  it('sends a signed-in user to the dashboard on later visits to the root', async () => {
    mocks.auth.isAuthenticated = true;
    renderHomeRoute().unmount();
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

describe('authenticated feature preloading', () => {
  it('does not preload protected features before authentication', async () => {
    await expect(preloadAuthenticatedFeatures(false)).resolves.toEqual([]);
  });

  it('preloads mock interview, communication practice, and question bank pages after authentication', async () => {
    const pages = await preloadAuthenticatedFeatures(true);

    expect(pages).toHaveLength(3);
    expect(pages.every((page) => typeof page.default === 'function')).toBe(true);
    expect(mocks.questionsApi.initialize).toHaveBeenCalledOnce();
    expect(mocks.questionsApi.getCategories).toHaveBeenCalledOnce();
    expect(mocks.questionsApi.getRoles).toHaveBeenCalledWith({ category: 'general' });
    expect(mocks.questionsApi.getSkills).toHaveBeenCalledWith({ category: 'general' });
    expect(mocks.questionsApi.list).toHaveBeenCalledWith({ page: 1, limit: 8 });
    expect(mocks.questionsApi.list).toHaveBeenCalledWith({
      category: 'communication',
      language: 'en',
      page: 1,
      limit: 100,
    });
  });
});
