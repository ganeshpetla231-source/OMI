import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '../context/LanguageContext';
import { reportsApi } from '../services/api/reportsApi';
import AIFeedbackPage from './AIFeedbackPage';

vi.mock('../services/api/reportsApi', () => ({
  reportsApi: { list: vi.fn() },
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <LanguageProvider><AIFeedbackPage /></LanguageProvider>
    </MemoryRouter>,
  );
}

describe('AIFeedbackPage', () => {
  beforeEach(() => {
    reportsApi.list.mockReset();
  });

  it('renders real report summaries and links to answer-level feedback', async () => {
    reportsApi.list.mockResolvedValue({
      offline: true,
      items: [{
        id: 'report-1',
        title: 'Technical interview',
        category: 'technical',
        createdAt: '2026-12-01T10:00:00.000Z',
        scores: { total: 84 },
        strengths: ['Clear examples'],
        suggestions: ['Add more detail'],
        method: 'local-rule-based-v1',
      }],
    });

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Technical interview' })).toBeInTheDocument();
    expect(screen.getByText('Clear examples')).toBeInTheDocument();
    expect(screen.getByText('Add more detail')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Showing feedback saved on this device.');
    expect(screen.getByRole('link', { name: 'View detailed feedback' })).toHaveAttribute('href', '/reports/report-1');
  });

  it('offers the existing interview setup when no reports are available', async () => {
    reportsApi.list.mockResolvedValue({ items: [], offline: true });

    renderPage();

    expect(await screen.findByRole('heading', { name: 'No feedback yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Begin practice' })).toHaveAttribute('href', '/interview/setup');
  });
});
