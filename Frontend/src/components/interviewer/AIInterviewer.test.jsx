import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AIInterviewer } from './AIInterviewer';

const mocks = vi.hoisted(() => {
  const sendMessage = vi.fn();
  const interviewer = {
    session: null,
    messages: [],
    loading: false,
    sending: false,
    mode: 'interview',
    skill: '',
    role: 'All roles',
    difficulty: 'medium',
    language: 'English',
    models: [],
    visionModel: null,
    model: '',
    warmingModel: '',
    modelError: null,
    error: null,
    status: '',
    timings: null,
    notices: [],
    setMode: vi.fn(),
    setSkill: vi.fn(),
    setRole: vi.fn(),
    setDifficulty: vi.fn(),
    setLanguage: vi.fn(),
    startSession: vi.fn(),
    resumeSession: vi.fn(),
    stop: vi.fn(),
    sendMessage,
  };
  return {
    interviewer,
    sendMessage,
    listLocalDocuments: vi.fn(),
    uploadLocalDocument: vi.fn(),
    openInterviewer: vi.fn(),
    closeInterviewer: vi.fn(),
    panelOpen: true,
    useSpeechRecognition: vi.fn(() => ({
      supported: true,
      listening: false,
      transcribing: false,
      errorMessage: '',
      start: vi.fn(),
      stop: vi.fn(async () => ({ transcript: '' })),
      reset: vi.fn(),
    })),
  };
});

vi.mock('../../context/LanguageContext', () => ({
  useTranslation: () => ({
    t: (key) => ({
      'aiInterviewer.open': 'Ask OMI AI',
      'aiInterviewer.mode': 'Mode',
      'aiInterviewer.skill': 'Skill or topic',
      'aiInterviewer.role': 'Role',
      'aiInterviewer.difficulty': 'Difficulty',
      'aiInterviewer.language': 'Language',
      'aiInterviewer.pdfContext': 'Use a local PDF',
      'aiInterviewer.uploadPdf': 'Upload a PDF',
      'aiInterviewer.choosePdfFile': 'Choose a PDF file',
      'aiInterviewer.modes.interview': 'Interview',
      'aiInterviewer.modes.teach': 'Teach / class',
      'aiInterviewer.modes.friendly': 'Friendly conversation',
      'aiInterviewer.modes.ask': 'Ask me questions',
      'aiInterviewer.modes.doubt': 'Clear a doubt',
      'aiInterviewer.anySkill': 'Any skill',
      'aiInterviewer.allRoles': 'All roles',
      'aiInterviewer.languages.English': 'English',
      'aiInterviewer.languages.Telugu': 'Telugu',
      'aiInterviewer.languages.Hindi': 'Hindi',
      'questionBank.difficulties.easy': 'Easy',
      'questionBank.difficulties.medium': 'Medium',
      'questionBank.difficulties.hard': 'Hard',
    }[key] || key),
  }),
}));
vi.mock('../../context/AIInterviewerContext', () => ({
  useAIInterviewerPanel: () => ({
    open: mocks.panelOpen,
    launchOptions: { id: 0 },
    openInterviewer: mocks.openInterviewer,
    closeInterviewer: mocks.closeInterviewer,
  }),
}));
vi.mock('../../hooks/useInterviewer', () => ({ useInterviewer: () => mocks.interviewer }));
vi.mock('../../hooks/useSpeechRecognition', () => ({ useSpeechRecognition: mocks.useSpeechRecognition }));
vi.mock('../../hooks/useSpeechSynthesis', () => ({
  useSpeechSynthesis: () => ({
    voiceAvailable: false,
    speaking: false,
    preparing: false,
    audioLevel: 0,
    amplitudeAvailable: false,
    errorMessage: '',
    speak: vi.fn(async () => true),
    cancel: vi.fn(),
  }),
}));
vi.mock('../../services/localDocumentsApi', () => ({
  listLocalDocuments: mocks.listLocalDocuments,
  uploadLocalDocument: mocks.uploadLocalDocument,
}));

function renderInterviewer() {
  return render(<MemoryRouter><AIInterviewer /></MemoryRouter>);
}

async function loadStage(container) {
  const videos = container.querySelectorAll('video[src="/omi-character/character.mp4"]');
  await act(async () => {
    videos.forEach((video) => fireEvent.loadedData(video));
  });
  await waitFor(() => expect(container.querySelector('.avik-wave')).toBeInTheDocument());
}

describe('AIInterviewer stage selections', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.panelOpen = true;
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    mocks.interviewer.messages = [];
    mocks.interviewer.session = null;
    mocks.interviewer.sending = false;
    mocks.interviewer.skill = '';
    mocks.interviewer.role = 'All roles';
    mocks.interviewer.language = 'English';
    mocks.listLocalDocuments.mockResolvedValue([]);
    mocks.uploadLocalDocument.mockResolvedValue({ id: 'pdf-1', name: 'guide.pdf', ready: true });
    mocks.sendMessage.mockImplementation(async (_message, _context, { onSentence }) => {
      onSentence('Here is what will happen next.');
    });
  });

  it('keeps the launcher fixed to the viewport outside scrolling containers', () => {
    mocks.panelOpen = false;
    renderInterviewer();

    const launcher = screen.getByRole('button', { name: 'Ask OMI AI' });
    expect(launcher).toHaveClass('ai-interviewer-launcher');
    expect(launcher.parentElement).toBe(document.body);
    const minion = launcher.querySelector('img.ai-interviewer-launcher__minion');
    expect(minion).toHaveAttribute('src', '/omi-minion.png');
    expect(minion).toHaveAttribute('aria-hidden', 'true');
  });

  it('shows the OMI character video inside the panel', () => {
    const { container } = renderInterviewer();

    const videos = container.querySelectorAll('video[src="/omi-character/character.mp4"]');
    expect(videos).toHaveLength(1);
    expect(videos[0]).toHaveAttribute('poster', '/omi-character/character.jpg');
    expect(container.querySelectorAll('video[src^="/avik/"]')).toHaveLength(0);
    expect(document.querySelector('.omi-minion__image')).toBeNull();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes the selected language and programming vocabulary into voice recognition', () => {
    mocks.interviewer.skill = 'JavaScript';
    mocks.interviewer.language = 'Telugu';

    renderInterviewer();

    expect(mocks.useSpeechRecognition).toHaveBeenCalledWith(expect.objectContaining({
      language: 'te-IN',
      prompt: expect.stringContaining('array methods'),
    }));
  });

  it('keeps the selected mode when describing it through the local interviewer stream', async () => {
    const { container } = renderInterviewer();
    await loadStage(container);

    fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'friendly' } });

    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalled());
    expect(mocks.interviewer.setMode).toHaveBeenCalledWith('friendly');
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.stringContaining('Briefly describe in English'),
      expect.objectContaining({ page: '/', documentId: '' }),
      expect.objectContaining({ settings: expect.objectContaining({ mode: 'friendly' }), hidden: true }),
    );
  });

  it('never shows the hidden setting instruction as a chat bubble', () => {
    mocks.interviewer.messages = [
      { id: 'old', role: 'user', content: 'You are OMI 9999, the OMI interviewer. The user selected skill: "SQL".' },
      { id: 'new', role: 'user', hidden: true, content: 'Describe this setting.' },
      { id: 'reply', role: 'assistant', content: 'You will be asked SQL questions.' },
      { id: 'mine', role: 'user', content: 'What is a JOIN?' },
    ];
    renderInterviewer();

    expect(screen.queryByText(/the OMI interviewer\. The user selected/)).toBeNull();
    expect(screen.queryByText('Describe this setting.')).toBeNull();
    expect(screen.getByText('You will be asked SQL questions.')).toBeInTheDocument();
    expect(screen.getByText('What is a JOIN?')).toBeInTheDocument();
  });

  it('uploads a PDF to the local service and explains its use', async () => {
    const { container } = renderInterviewer();
    await loadStage(container);
    const file = new File(['%PDF-1.4 local'], 'guide.pdf', { type: 'application/pdf' });

    fireEvent.change(screen.getByLabelText('Choose a PDF file'), { target: { files: [file] } });

    await waitFor(() => expect(mocks.uploadLocalDocument).toHaveBeenCalledWith(file));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.stringContaining('The user selected pdf'),
      expect.objectContaining({ documentId: 'pdf-1' }),
      expect.objectContaining({ settings: expect.any(Object) }),
    ));
  });
});
