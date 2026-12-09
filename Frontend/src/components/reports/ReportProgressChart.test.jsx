import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '../../context/LanguageContext';
import { reportsApi } from '../../services/api/reportsApi';
import { ReportProgressChart } from './ReportProgressChart';

vi.mock('../../services/api/reportsApi', () => ({
  reportsApi: { progress: vi.fn() },
}));

function renderChart() {
  return render(
    <MemoryRouter>
      <LanguageProvider><ReportProgressChart /></LanguageProvider>
    </MemoryRouter>,
  );
}

describe('ReportProgressChart improvement percentage', () => {
  beforeEach(() => {
    reportsApi.progress.mockReset();
  });

  it('calculates the percentage change from the previous period score', async () => {
    reportsApi.progress.mockResolvedValue({
      points: [{ label: 'Previous', total: 50 }, { label: 'Current', total: 60 }],
      improvement: 10,
    });

    renderChart();

    expect(await screen.findByText('Overall improvement: +20% from the previous period')).toBeInTheDocument();
  });

  it('does not calculate a percentage when the previous score is zero', async () => {
    reportsApi.progress.mockResolvedValue({
      points: [{ label: 'Previous', total: 0 }, { label: 'Current', total: 60 }],
      improvement: 60,
    });

    renderChart();

    expect(await screen.findByText('Overall improvement percentage will appear after another period with a score.')).toBeInTheDocument();
  });
});
