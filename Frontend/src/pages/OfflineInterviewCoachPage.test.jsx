import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../context/LanguageContext';
import OfflineInterviewCoachPage, { coachUrlForPage } from './OfflineInterviewCoachPage';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: false }),
}));
vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ error: vi.fn() }),
}));

describe('OfflineInterviewCoachPage', () => {
  it('loads the coach from the same loopback host as the page so its saved PDFs stay with the visitor', () => {
    expect(coachUrlForPage('http://127.0.0.1:4174/', 'http://localhost:5173/interview/offline-coach'))
      .toBe('http://localhost:4174/');
    expect(coachUrlForPage('http://localhost:4174/', 'http://127.0.0.1:5173/interview/offline-coach'))
      .toBe('http://127.0.0.1:4174/');
    expect(coachUrlForPage('http://127.0.0.1:4174/', 'http://127.0.0.1:5173/'))
      .toBe('http://127.0.0.1:4174/');
  });

  it('embeds the local PDF coach and links back to regular interview setup', () => {
    render(
      <LanguageProvider>
        <MemoryRouter>
          <OfflineInterviewCoachPage />
        </MemoryRouter>
      </LanguageProvider>,
    );

    expect(screen.getByTitle('Offline PDF interview coach')).toHaveAttribute('src', 'http://localhost:4174/?theme=light');
    expect(screen.getByRole('link', { name: 'Back to interview setup' })).toHaveAttribute('href', '/interview/setup');
  });

  it('passes the current theme to the coach and sends theme switches without reloading it', async () => {
    document.documentElement.classList.add('dark');
    try {
      render(
        <LanguageProvider>
          <MemoryRouter>
            <OfflineInterviewCoachPage />
          </MemoryRouter>
        </LanguageProvider>,
      );
      const frame = screen.getByTitle('Offline PDF interview coach');
      expect(frame).toHaveAttribute('src', 'http://localhost:4174/?theme=dark');
      expect(frame).toHaveClass('bg-transparent');

      const postMessage = vi.fn();
      Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage } });
      document.documentElement.classList.remove('dark');

      await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: 'omi-theme', theme: 'light' }, 'http://localhost:4174'));
      expect(frame).toHaveAttribute('src', 'http://localhost:4174/?theme=dark');
    } finally {
      document.documentElement.classList.remove('dark');
    }
  });
});
