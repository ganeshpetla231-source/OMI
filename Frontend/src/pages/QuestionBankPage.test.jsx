import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../context/LanguageContext';
import { questionsApi } from '../services/api/questionsApi';
import QuestionBankPage from './QuestionBankPage';

vi.mock('../hooks/useQuestionOptions', () => ({
  useQuestionOptions: () => ({
    categories: { items: ['coding', 'general'], loading: false, error: null, offline: true },
    roles: { items: ['Backend Developer', { key: 'web-developer', label: 'Web Developer' }], loading: false, error: null, offline: true },
    skills: { items: ['Arrays', { key: 'javascript', label: 'JavaScript' }], loading: false, error: null, offline: true },
    retry: vi.fn(),
  }),
}));

vi.mock('../services/api/questionsApi', () => ({
  questionsApi: {
    list: vi.fn(),
    getById: vi.fn(),
    random: vi.fn(),
  },
}));

const question = {
  id: 'question-1',
  text: 'How do hash maps work?',
  category: 'coding',
  jobRole: 'Backend Developer',
  difficulty: 'beginner',
  language: 'en',
  skill: 'Arrays',
  tags: ['data structures'],
};

function LocationOutput() {
  const location = useLocation();
  return <output data-testid="setup-state">{JSON.stringify(location.state)}</output>;
}

function renderQuestionBank() {
  return render(
    <LanguageProvider>
      <MemoryRouter initialEntries={['/questions']}>
        <Routes>
          <Route path="/questions" element={<QuestionBankPage />} />
          <Route path="/interview/setup" element={<LocationOutput />} />
        </Routes>
      </MemoryRouter>
    </LanguageProvider>,
  );
}

describe('QuestionBankPage', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    questionsApi.list.mockResolvedValue({
      items: [question],
      pagination: { page: 1, limit: 8, total: 1, pages: 1 },
      offline: true,
    });
    questionsApi.getById.mockResolvedValue({
      item: { ...question, expectedAnswer: 'Use a hash function to map keys to buckets.', keywords: ['key', 'bucket'], timeLimitSeconds: 60 },
      offline: true,
    });
    questionsApi.random.mockResolvedValue({ items: [question], offline: true });
  });

  it('shows cached questions, details, and an unscored random practice prompt', async () => {
    renderQuestionBank();

    expect(await screen.findByText(question.text)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Offline – showing saved questions');
    fireEvent.click(screen.getByRole('button', { name: 'View details' }));
    expect(await screen.findByText('Use a hash function to map keys to buckets.')).toBeInTheDocument();
    expect(screen.getByText('key')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Random question' }));

    expect(await screen.findByLabelText('Your practice notes')).toBeInTheDocument();
    expect(screen.getByText('This practice question is not scored.')).toBeInTheDocument();
    expect(questionsApi.random).toHaveBeenCalledWith(expect.objectContaining({ count: 1 }));
  });

  it('renders sample answers, interviewer key points, and follow-up prompts', async () => {
    questionsApi.getById.mockResolvedValueOnce({
      item: {
        ...question,
        sampleAnswer: 'I clarified the goal, tested a small change, and shared the result.',
        keyPoints: ['Clarify the goal', 'Test the approach', 'Explain the outcome'],
        followUps: ['What would you improve next time?'],
      },
      offline: true,
    });

    renderQuestionBank();
    await screen.findByText(question.text);
    fireEvent.click(screen.getByRole('button', { name: 'View details' }));

    expect(await screen.findByText(/I clarified the goal/)).toBeInTheDocument();
    expect(screen.getByText('Key points')).toBeInTheDocument();
    expect(screen.getByText('Test the approach')).toBeInTheDocument();
    expect(screen.getByText('Follow-up questions')).toBeInTheDocument();
    expect(screen.getByText('What would you improve next time?')).toBeInTheDocument();
  });

  it('shows the API failure cause when saved questions are used as fallback', async () => {
    questionsApi.list.mockResolvedValue({
      items: [question],
      pagination: { page: 1, limit: 8, total: 1, pages: 1 },
      offline: true,
      apiError: new Error('Backend laptop is unreachable.'),
    });

    renderQuestionBank();

    expect(await screen.findByText(/The API could not be reached/)).toHaveTextContent(
      'The API could not be reached; showing saved data instead: Backend laptop is unreachable.',
    );
  });

  it('maps category filters into question requests and forwards them to interview setup', async () => {
    renderQuestionBank();
    await screen.findByText(question.text);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'coding' } });

    await waitFor(() => {
      expect(questionsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
        category: 'coding',
        page: 1,
        limit: 8,
      }));
    });
    fireEvent.change(screen.getByLabelText('Skill'), { target: { value: 'Arrays' } });
    fireEvent.click(screen.getByRole('button', { name: 'Practice these filters' }));

    expect(await screen.findByTestId('setup-state')).toHaveTextContent(JSON.stringify({
      category: 'coding',
      jobRole: '',
      skill: 'Arrays',
      difficulty: '',
      language: '',
      skills: ['Arrays'],
    }));
  });

  it('uses the role and skill labels as filter values and shows translated difficulty labels', async () => {
    renderQuestionBank();
    await screen.findByText(question.text);

    fireEvent.change(screen.getByLabelText('Job role'), { target: { value: 'Web Developer' } });
    fireEvent.change(screen.getByLabelText('Skill'), { target: { value: 'JavaScript' } });
    fireEvent.change(screen.getByLabelText('Difficulty'), { target: { value: 'medium' } });
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'en' } });

    await waitFor(() => {
      expect(questionsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
        jobRole: 'Web Developer',
        skill: 'JavaScript',
        difficulty: 'medium',
        language: 'en',
      }));
    });
    expect(screen.getByRole('option', { name: 'Easy' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Medium' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Hard' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Random question' }));
    await waitFor(() => {
      expect(questionsApi.random).toHaveBeenLastCalledWith(expect.objectContaining({
        jobRole: 'Web Developer',
        skill: 'JavaScript',
        difficulty: 'medium',
        language: 'en',
        count: 1,
      }));
    });

    fireEvent.click(screen.getByRole('button', { name: 'Practice these filters' }));
    expect(await screen.findByTestId('setup-state')).toHaveTextContent('"skill":"JavaScript"');
    expect(screen.getByTestId('setup-state')).toHaveTextContent('"jobRole":"Web Developer"');
    expect(screen.getByTestId('setup-state')).toHaveTextContent('"difficulty":"medium"');
  });
});
