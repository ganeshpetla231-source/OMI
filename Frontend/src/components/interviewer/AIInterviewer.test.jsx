import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AIInterviewer } from './AIInterviewer';
import { synthesizeInterviewerSpeech } from '../../services/api/interviewerApi';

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
    applicationLanguage: 'English',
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
    language: mocks.applicationLanguage,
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
vi.mock('../../services/api/interviewerApi', () => ({
  synthesizeInterviewerSpeech: vi.fn(async (text) => ({
    text,
    audioUrl: '/api/interviewer/audio/00000000-0000-0000-0000-000000000000.wav',
    mouthCues: [],
  })),
  fetchInterviewerAudio: vi.fn(async () => new Blob()),
}));
vi.mock('../../services/localDocumentsApi', () => ({
  listLocalDocuments: mocks.listLocalDocuments,
  uploadLocalDocument: mocks.uploadLocalDocument,
}));

function renderInterviewer() {
  return render(<MemoryRouter><AIInterviewer /></MemoryRouter>);
}

async function loadStage(container) {
  await waitFor(() => expect(container.querySelector('.avik-wave')).toBeInTheDocument());
}

describe('AIInterviewer stage selections', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.panelOpen = true;
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    mocks.interviewer.messages = [];
    mocks.interviewer.session = null;
    mocks.interviewer.sending = false;
    mocks.applicationLanguage = 'English';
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

  it('shows the OMI character with the idle mouth sprite inside the panel', () => {
    const { container } = renderInterviewer();

    expect(container.querySelector('img.omi-avatar-base')).toHaveAttribute('src', '/avatar/head.png');
    expect(container.querySelector('img.omi-avatar-mouth')).toHaveAttribute('src', '/avatar/mouth_X.png');
    expect(container.querySelectorAll('video[src="/omi-character/character.mp4"]')).toHaveLength(0);
    expect(document.querySelector('.omi-minion__image')).toBeNull();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('passes the selected language and programming vocabulary into English voice recognition', () => {
    mocks.interviewer.skill = 'JavaScript';
    mocks.interviewer.language = 'English';

    renderInterviewer();

    expect(mocks.useSpeechRecognition).toHaveBeenLastCalledWith(expect.objectContaining({
      language: 'en-IN',
      prompt: 'JavaScript, JavaScript, array methods, for loop, programming code',
    }));
  });

  it.each([
    ['Telugu', 'te-IN'],
    ['Hindi', 'hi-IN'],
  ])('sends %s voice input to Whisper without the English vocabulary prompt', (language, code) => {
    mocks.interviewer.skill = 'JavaScript';
    mocks.interviewer.language = language;

    renderInterviewer();

    expect(mocks.useSpeechRecognition).toHaveBeenLastCalledWith(expect.objectContaining({
      language: code,
      prompt: '',
    }));
  });

  it.each([
    ['English', 'Hello OMI 9999, what is a for loop?', 'what is a for loop?'],
    ['Telugu', 'హలో ఓమి 9999, జావాస్క్రిప్ట్‌లో ఫర్ లూప్ అంటే ఏమిటి?', 'జావాస్క్రిప్ట్‌లో ఫర్ లూప్ అంటే ఏమిటి?'],
    ['Hindi', 'हेलो ओमी 9999, React में useState क्या है?', 'React में useState क्या है?'],
  ])('removes the spoken wake phrase from a %s voice question', async (language, transcript, question) => {
    mocks.interviewer.language = language;
    mocks.sendMessage.mockResolvedValue(undefined);
    renderInterviewer();

    const { onAutoStop } = mocks.useSpeechRecognition.mock.calls.at(-1)[0];
    onAutoStop({ transcript });

    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledWith(question, expect.anything(), expect.anything()));
  });

  it.each([
    ['English', 'en'],
    ['Telugu', 'te'],
    ['Hindi', 'hi'],
  ])('uses the Piper language code for %s playback', async (language, piperLanguage) => {
    mocks.interviewer.language = language;
    mocks.interviewer.messages = [{ id: 'answer', role: 'assistant', content: 'A spoken answer.' }];
    const { container } = renderInterviewer();
    await loadStage(container);
    await waitFor(() => expect(synthesizeInterviewerSpeech).toHaveBeenCalled());
    synthesizeInterviewerSpeech.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'aiInterviewer.play' }));

    await waitFor(() => {
      expect(synthesizeInterviewerSpeech).toHaveBeenCalledWith('A spoken answer.', piperLanguage);
    });
  });

  it('does not replace the interviewer language with the app-wide language', () => {
    mocks.applicationLanguage = 'Telugu';
    const rendered = renderInterviewer();
    mocks.interviewer.setLanguage.mockClear();
    mocks.interviewer.language = 'Hindi';

    rendered.rerender(<MemoryRouter><AIInterviewer /></MemoryRouter>);

    expect(mocks.interviewer.setLanguage).not.toHaveBeenCalledWith('Telugu');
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
