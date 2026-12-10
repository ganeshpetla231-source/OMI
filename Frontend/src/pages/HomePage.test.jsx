import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HomePage from './HomePage';
import { IntroScreen } from './IntroScreen';
import { ROUTES } from '../config/routes';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  auth: {
    isAuthenticated: false,
    isGuest: false,
    user: null,
    continueAsGuest: vi.fn(),
    logout: vi.fn(() => Promise.resolve())
  },
  toast: { success: vi.fn(), error: vi.fn() }
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, useNavigate: () => mocks.navigate };
});

vi.mock('../context/LanguageContext', () => ({
  useTranslation: () => ({ t: (key) => key })
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => mocks.auth
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => mocks.toast
}));

describe('HomePage', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    mocks.auth.isAuthenticated = false;
    mocks.auth.isGuest = false;
    mocks.auth.user = null;
    expect(document.body).not.toHaveClass('home-page-active');
  });

  it('removes the old landing text and keeps the intro video out of the landing page', () => {
    const { container } = render(<MemoryRouter><HomePage /></MemoryRouter>);

    expect(screen.queryByText('home.eyebrow')).not.toBeInTheDocument();
    expect(screen.queryByText('home.title')).not.toBeInTheDocument();
    expect(screen.queryByText('home.description')).not.toBeInTheDocument();
    expect(container.querySelector('video[src="/omi-intro.mp4"]')).toBeNull();
  });

  it('plays the motivation video inside the hero glass panel', () => {
    const { container } = render(<MemoryRouter><HomePage /></MemoryRouter>);

    const panel = container.querySelector('.omi-home-hero-animation');
    const video = panel.querySelector('video');
    expect(panel).toHaveAttribute('aria-hidden', 'true');
    expect(panel).toHaveClass('max-w-3xl');
    expect(video).toHaveAttribute('src', '/home-motivation.mp4');
    expect(video).toHaveProperty('muted', true);
    expect(video).toHaveProperty('loop', true);
    expect(video).toHaveProperty('autoplay', true);
    expect(video).toHaveProperty('playsInline', true);
    expect(panel.querySelector('.omi-glass-showcase__tile')).toBeNull();
    expect(container.querySelectorAll('video')).toHaveLength(1);
    const section = screen.getByRole('region', { name: 'home.motivationLabel' });
    expect(section.querySelector('video')).toBeNull();
  });

  it('adds the decorative ink-and-wind animation to the motivation card and buttons', () => {
    const { container } = render(<MemoryRouter><HomePage /></MemoryRouter>);

    const section = screen.getByRole('region', { name: 'home.motivationLabel' });
    expect(section).toHaveClass('omi-ink-card');
    const scene = section.querySelector('.omi-ink-card__scene');
    expect(scene).toHaveAttribute('aria-hidden', 'true');
    expect(scene.querySelectorAll('.omi-ink-card__stroke')).toHaveLength(6);
    expect(scene.querySelectorAll('.omi-ink-card__petal')).toHaveLength(6);
    section.querySelectorAll('.omi-ink-card__bar').forEach((bar) => expect(bar).toHaveAttribute('aria-hidden', 'true'));
    expect(screen.getByRole('heading', { name: 'home.motivationMotto' })).toHaveClass('omi-ink-card__title');
    expect(section.querySelectorAll('.omi-ink-card__chip')).toHaveLength(4);
    expect(section.querySelector('video, img')).toBeNull();
    expect(container.querySelector('.omi-ink-actions')).toContainElement(screen.getByRole('button', { name: 'home.guestAction' }));
  });

  it('shows the glass tiles when the motivation video cannot load', () => {
    const { container } = render(<MemoryRouter><HomePage /></MemoryRouter>);

    const panel = container.querySelector('.omi-home-hero-animation');
    fireEvent.error(panel.querySelector('video'));

    expect(panel.querySelector('video')).toBeNull();
    expect(panel.querySelectorAll('.omi-glass-showcase__tile')).toHaveLength(10);
  });

  it('shows the requested motivational quote and affirmations', () => {
    const { container } = render(<MemoryRouter><HomePage /></MemoryRouter>);

    expect(document.body).toHaveClass('home-page-active');
    expect(screen.getByRole('heading', { name: 'home.motivationMotto' })).toBeInTheDocument();
    expect(screen.getByText('home.affirmationBest')).toBeInTheDocument();
    expect(screen.getByText('home.affirmationAnything')).toBeInTheDocument();
    expect(screen.getByText('home.affirmationWinner')).toBeInTheDocument();
    expect(screen.getByText('home.affirmationToday')).toBeInTheDocument();
    expect(container.querySelector('.home-page__photo-effect')).toHaveAttribute('aria-hidden', 'true');
    const animation = container.querySelector('.omi-home-hero-animation');
    expect(animation).toHaveAttribute('aria-hidden', 'true');
    expect(animation.textContent).toBe('');
    expect(animation.querySelector('img, svg')).toBeNull();
  });

  it('opens the guest dashboard when continuing as a guest', () => {
    render(<MemoryRouter><HomePage /></MemoryRouter>);

    fireEvent.click(screen.getByRole('button', { name: 'home.guestAction' }));

    expect(mocks.auth.continueAsGuest).toHaveBeenCalledOnce();
    expect(mocks.navigate).toHaveBeenCalledWith(ROUTES.DASHBOARD);
  });

  it('offers the dashboard link to a guest who returns to the homepage', () => {
    mocks.auth.isGuest = true;
    render(<MemoryRouter><HomePage /></MemoryRouter>);

    expect(screen.getByRole('link', { name: 'layout.dashboard' })).toHaveAttribute('href', ROUTES.DASHBOARD);
  });

  it('shows the sign-in buttons, with no welcome line or dashboard link, to a signed-in user', () => {
    mocks.auth.isAuthenticated = true;
    mocks.auth.user = { name: 'Bala' };
    render(<MemoryRouter><HomePage /></MemoryRouter>);

    expect(screen.getByRole('link', { name: /home.primaryAction/ })).toHaveAttribute('href', ROUTES.REGISTER);
    expect(screen.getByRole('link', { name: 'home.secondaryAction' })).toHaveAttribute('href', ROUTES.LOGIN);
    expect(screen.getByRole('button', { name: 'home.guestAction' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'layout.dashboard' })).not.toBeInTheDocument();
    expect(screen.queryByText(/home.welcome/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Bala/)).not.toBeInTheDocument();
  });

  it('signs a signed-in user out before opening create account', async () => {
    mocks.auth.isAuthenticated = true;
    render(<MemoryRouter><HomePage /></MemoryRouter>);

    fireEvent.click(screen.getByRole('link', { name: /home.primaryAction/ }));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith(ROUTES.REGISTER, { replace: true }));
    expect(mocks.auth.logout).toHaveBeenCalledOnce();
  });

  it('signs a signed-in user out before continuing as a guest', async () => {
    mocks.auth.isAuthenticated = true;
    render(<MemoryRouter><HomePage /></MemoryRouter>);

    fireEvent.click(screen.getByRole('button', { name: 'home.guestAction' }));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith(ROUTES.DASHBOARD));
    expect(mocks.auth.logout).toHaveBeenCalledOnce();
    expect(mocks.auth.continueAsGuest).toHaveBeenCalledOnce();
  });
});

describe('IntroScreen', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('plays the bundled intro video and continues when it ends', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const onComplete = vi.fn();
    render(<IntroScreen onComplete={onComplete} />);

    const video = screen.getByLabelText('home.welcomeToOmi');
    expect(video).toHaveAttribute('src', '/omi-intro.mp4');
    expect(video).toHaveProperty('controls', true);
    expect(video).toHaveProperty('playsInline', true);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'home.introSkip' })).not.toBeInTheDocument();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();

    fireEvent.ended(video);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('shows a message when the intro video cannot load', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    render(<IntroScreen onComplete={vi.fn()} />);

    fireEvent.error(screen.getByLabelText('home.welcomeToOmi'));

    expect(screen.getByRole('alert')).toHaveTextContent('home.introVideoError');
  });
});
