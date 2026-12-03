import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { LanguageProvider } from '../context/LanguageContext';
import OfflineInterviewCoachPage from './OfflineInterviewCoachPage';

describe('OfflineInterviewCoachPage', () => {
  it('embeds the local PDF coach and links back to regular interview setup', () => {
    render(
      <LanguageProvider>
        <MemoryRouter>
          <OfflineInterviewCoachPage />
        </MemoryRouter>
      </LanguageProvider>,
    );

    expect(screen.getByTitle('Offline PDF interview coach')).toHaveAttribute('src', 'http://127.0.0.1:4174/');
    expect(screen.getByRole('link', { name: 'Back to interview setup' })).toHaveAttribute('href', '/interview/setup');
  });
});
