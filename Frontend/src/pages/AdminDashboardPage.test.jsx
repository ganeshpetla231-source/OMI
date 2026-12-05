import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../context/LanguageContext';
import { adminApi } from '../services/api/adminApi';
import AdminDashboardPage from './AdminDashboardPage';

vi.mock('../services/api/adminApi', () => ({
  adminApi: { getDashboard: vi.fn() },
}));

function renderDashboard() {
  return render(
    <LanguageProvider>
      <MemoryRouter><AdminDashboardPage /></MemoryRouter>
    </LanguageProvider>,
  );
}

describe('AdminDashboardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    adminApi.getDashboard.mockResolvedValue({
      total: 60,
      active: 48,
      inactive: 12,
      byCategory: { technical: 20, hr: 10 },
      byDifficulty: { beginner: 25, intermediate: 20, advanced: 15 },
    });
  });

  it('maps the contract dashboard response and marks unsupported totals as unavailable', async () => {
    renderDashboard();
    expect(await screen.findByText('Admin dashboard')).toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.getByText('48')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'technical: 20 questions' })).toBeInTheDocument();
    expect(screen.getByText('No users yet')).toBeInTheDocument();
    expect(screen.getByText('No interviews yet')).toBeInTheDocument();
  });
});
