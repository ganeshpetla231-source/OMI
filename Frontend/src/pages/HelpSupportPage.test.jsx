import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '../context/LanguageContext';
import HelpSupportPage from './HelpSupportPage';

describe('HelpSupportPage', () => {
  it('provides guidance links to the existing app features and identifies unavailable support contact', () => {
    render(
      <MemoryRouter>
        <LanguageProvider><HelpSupportPage /></LanguageProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'Open interview setup' })).toHaveAttribute('href', '/interview/setup');
    expect(screen.getByRole('link', { name: 'Open communication practice' })).toHaveAttribute('href', '/practice');
    expect(screen.getByRole('link', { name: 'Review offline settings' })).toHaveAttribute('href', '/settings');
    expect(screen.getByText(/support email or contact form is not configured/i)).toBeInTheDocument();
  });
});
