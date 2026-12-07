import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HomePage from './HomePage';
import { IntroScreen } from './IntroScreen';

vi.mock('../context/LanguageContext', () => ({
  useTranslation: () => ({ t: (key) => key })
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    isAuthenticated: false,
    isGuest: false,
    user: null,
    continueAsGuest: vi.fn()
  })
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() })
}));

describe('HomePage', () => {
  it('keeps the introduction video out of the landing page', () => {
    const { container } = render(<MemoryRouter><HomePage /></MemoryRouter>);

    expect(screen.getByRole('heading', { name: 'home.title' })).toBeInTheDocument();
    expect(container.querySelector('video')).toBeNull();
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
