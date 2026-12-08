import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
    continueAsGuest: vi.fn()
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
    expect(container.querySelector('video')).toBeNull();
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
    expect(animation.querySelector('img, video, svg')).toBeNull();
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
