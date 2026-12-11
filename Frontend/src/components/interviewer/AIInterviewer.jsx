import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bot, FileUp, Mic, Plus, Send, Square, Video, Volume2, VolumeX, X } from 'lucide-react';
import questionBank from '../../assets/seed/questions.bank.en.json';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import { useTranslation } from '../../context/LanguageContext';
import { useAIInterviewerPanel } from '../../context/AIInterviewerContext';
import { useInterviewer } from '../../hooks/useInterviewer';
import { useSpeechRecognition } from '../../hooks/useSpeechRecognition';
import { listLocalDocuments, uploadLocalDocument } from '../../services/localDocumentsApi';
import { synthesizeInterviewerSpeech } from '../../services/api/interviewerApi';
import { extractVideoFrames } from '../../utils/videoFrames';
import { useLocation } from 'react-router-dom';
import { INTERVIEWER_NAME, InterviewerStage } from './InterviewerStage';
import english from '../../i18n/en.json';
import hindi from '../../i18n/hi.json';
import telugu from '../../i18n/te.json';

const MAX_VIDEO_FILE_BYTES = 100 * 1024 * 1024;
const interviewerTranslations = { English: english, Hindi: hindi, Telugu: telugu };
const skills = [...new Set(questionBank.map((question) => question.skill).filter(Boolean))].sort();
const roles = [...new Set([
  'All roles',
  'Frontend Developer',
  'Backend Developer',
  'Full Stack Developer',
  'Software Engineer',
  ...questionBank.map((question) => question.jobRole || question.role).filter(Boolean),
])].sort((left, right) => left === 'All roles' ? -1 : right === 'All roles' ? 1 : left.localeCompare(right));

function languageCode(language) {
  if (language === 'Telugu') return 'te-IN';
  if (language === 'Hindi') return 'hi-IN';
  return 'en-IN';
}

function speechLanguageCode(language) {
  return languageCode(language).split('-')[0];
}

function localizedText(language, key, values = {}) {
  const dictionary = interviewerTranslations[language] || english;
  const text = key.split('.').reduce((value, part) => value?.[part], dictionary)
    ?? key.split('.').reduce((value, part) => value?.[part], english)
    ?? key;
  if (typeof text !== 'string') return key;
  return text.replace(/\{(\w+)\}/gu, (placeholder, name) => (
    values[name] === undefined ? placeholder : String(values[name])
  ));
}

function modelTimingLabel(timings) {
  if (!Number.isFinite(timings?.totalRequestMs)) return '';
  return `${(timings.totalRequestMs / 1000).toFixed(1)}s`;
}

// In Telugu and Hindi mode Whisper writes the spoken "Hello OMI 9999" in that script, so the
// English pattern alone left the wake phrase inside the question sent to the model.
const NATIVE_WAKE_PHRASE = /^(?:హలో|హల్లో|హాలో|हेलो|हैलो|हलो|हेल्लो)[\s,.!।-]*(?:ఓమి|ఓమీ|ఒమి|ओमी|ओमि|ओम)(?:[\s,.!।-]*[0-9०-९]+)?(?=[\s,.:;!?।-]|$)[\s,.:;!?।-]*/u;

function removeWakePhrase(transcript, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return String(transcript || '')
    .replace(new RegExp(`^hello\\s+${escapedName}\\b[\\s,.:;!?-]*`, 'iu'), '')
    .trim()
    .replace(NATIVE_WAKE_PHRASE, '')
    .trim();
}

function gestureForSentence(sentence) {
  const text = sentence.toLocaleLowerCase();
  if (/\b(welcome|good morning|good afternoon|good evening|hello)\b/u.test(text)) return 'greeting';
  const escapedName = INTERVIEWER_NAME.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  if (new RegExp(`\\b(i am|i'm)\\s+${escapedName}\\b`, 'iu').test(text)) return 'introducing';
  if (/\b(great|well done|nice work|excellent|wonderful)\b/u.test(text)) return 'friendly';
  return 'talking';
}

function greetingLines(language, name) {
  const hour = new Date().getHours();
  const timeGreeting = hour < 12
    ? 'greetingMorning'
    : hour < 17
      ? 'greetingAfternoon'
      : 'greetingEvening';
  return [
    localizedText(language, `aiInterviewer.${timeGreeting}`, { name }),
    localizedText(language, 'aiInterviewer.greetingTogether'),
    localizedText(language, 'aiInterviewer.greetingStart'),
  ];
}

export function AIInterviewer() {
  const { t } = useTranslation();
  const location = useLocation();
  const { open, launchOptions, openInterviewer, closeInterviewer } = useAIInterviewerPanel();
  const interviewer = useInterviewer();
  const [input, setInput] = useState('');
  const [contextText, setContextText] = useState('');
  const [pdfs, setPdfs] = useState([]);
  const [pdfId, setPdfId] = useState('');
  const [pdfError, setPdfError] = useState('');
  const [pdfUploading, setPdfUploading] = useState(false);
  const [videoFile, setVideoFile] = useState(null);
  const [videoFrames, setVideoFrames] = useState([]);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoError, setVideoError] = useState('');
  const [extractingVideo, setExtractingVideo] = useState(false);
  const [speakerEnabled, setSpeakerEnabled] = useState(true);
  const [speechError, setSpeechError] = useState('');
  const [avatarSpeaking, setAvatarSpeaking] = useState(false);
  const [speechQueue, setSpeechQueue] = useState([]);
  const [playbackGeneration, setPlaybackGeneration] = useState(0);
  const [speakerState, setSpeakerState] = useState('ready');
  const [caption, setCaption] = useState('');
  const [gesture, setGesture] = useState('idle');
  const [stageReady, setStageReady] = useState(false);
  const [introIndex, setIntroIndex] = useState(-1);
  const [introLines, setIntroLines] = useState([]);
  const videoJobRef = useRef(0);
  const videoUrlRef = useRef('');
  const pdfInputRef = useRef(null);
  const scrollRef = useRef(null);
  const sentenceQueueRef = useRef(Promise.resolve());
  const speechGenerationRef = useRef(0);
  const speakerEnabledRef = useRef(true);
  const greetingStartedRef = useRef(false);
  const explanationTimerRef = useRef(null);

  const cancelSpeech = useCallback(() => {
    speechGenerationRef.current += 1;
    sentenceQueueRef.current = Promise.resolve();
    setSpeechQueue([]);
    setPlaybackGeneration((generation) => generation + 1);
  }, []);

  const enqueueSpeech = useCallback((segment) => {
    if (!speakerEnabledRef.current || !segment?.audioUrl) return;
    if (segment.text) {
      setCaption(segment.text);
      setGesture(gestureForSentence(segment.text));
    }
    setSpeechQueue((current) => [...current, segment]);
  }, []);

  const completeSpeech = useCallback((audioUrl) => {
    setSpeechQueue((current) => current.filter((segment) => segment.audioUrl !== audioUrl));
  }, []);

  const queueSpeech = useCallback((sentence, { language = interviewer.language, gesture: requestedGesture } = {}) => {
    const text = String(sentence || '').trim();
    if (!text || !speakerEnabledRef.current) return Promise.resolve(false);
    const generation = speechGenerationRef.current;
    sentenceQueueRef.current = sentenceQueueRef.current.catch(() => false).then(async () => {
      if (generation !== speechGenerationRef.current || !speakerEnabledRef.current) return false;
      setSpeechError('');
      setCaption(text);
      setGesture(requestedGesture || gestureForSentence(text));
      try {
        const speech = await synthesizeInterviewerSpeech(text, speechLanguageCode(language));
        if (generation !== speechGenerationRef.current || !speakerEnabledRef.current) return false;
        enqueueSpeech(speech);
        return true;
      } catch (error) {
        if (generation === speechGenerationRef.current) setSpeechError(error.message);
        return false;
      }
    });
    return sentenceQueueRef.current;
  }, [enqueueSpeech, interviewer.language]);

  const refreshPdfs = useCallback(async () => {
    const items = await listLocalDocuments();
    setPdfs(items);
    setPdfError('');
    return items;
  }, []);

  // Setting explanations send an instruction to the model; it is never shown as a chat bubble.
  // Older saved sessions have no `hidden` flag, so they are recognised by the instruction's opening.
  const visibleMessages = useMemo(
    () => interviewer.messages.filter((message) => !(message.role === 'user'
      && (message.hidden || message.content?.startsWith(`You are ${INTERVIEWER_NAME}, the OMI interviewer.`)))),
    [interviewer.messages],
  );

  const sendMessageText = useCallback(async (rawText) => {
    const message = String(rawText || '').trim();
    if (!message || interviewer.sending) return;
    cancelSpeech();
    setIntroIndex(-1);
    greetingStartedRef.current = true;
    setInput('');
    await interviewer.sendMessage(message, {
      page: location.pathname,
      text: contextText,
      documentId: pdfId,
      videoFrames,
    }, {
      onSentence: (sentence) => {
        setCaption(sentence);
        setGesture(gestureForSentence(sentence));
      },
      speechEnabled: speakerEnabledRef.current,
      onSpeech: enqueueSpeech,
      onSpeechError: setSpeechError,
    });
  }, [cancelSpeech, contextText, enqueueSpeech, interviewer.sendMessage, interviewer.sending, location.pathname, pdfId, videoFrames]);

  const handleVoiceAutoSend = useCallback((result) => {
    const transcript = removeWakePhrase(result.transcript, INTERVIEWER_NAME);
    if (transcript) void sendMessageText(transcript);
    else setCaption(t('aiInterviewer.wakePhraseOnly'));
  }, [sendMessageText, t]);

  // Telugu and Hindi get no Whisper vocabulary prompt: an English keyword list makes the
  // model copy or loop on the prompt instead of decoding the audio. English keeps the
  // existing prompt behavior unchanged.
  const speechPrompt = useMemo(() => (['Telugu', 'Hindi'].includes(interviewer.language) ? '' : [
    interviewer.skill,
    interviewer.role === 'All roles' ? '' : interviewer.role,
    'JavaScript',
    'array methods',
    'for loop',
    'programming code',
  ].filter(Boolean).join(', ')), [interviewer.language, interviewer.role, interviewer.skill]);
  const voice = useSpeechRecognition({
    language: languageCode(interviewer.language),
    prompt: speechPrompt,
    sessionKey: interviewer.session?.id || 'new',
    autoStopOnSilence: true,
    onAutoStop: handleVoiceAutoSend,
  });

  const modeOptions = useMemo(() => [
    { value: 'interview', label: t('aiInterviewer.modes.interview') },
    { value: 'teach', label: t('aiInterviewer.modes.teach') },
    { value: 'friendly', label: t('aiInterviewer.modes.friendly') },
    { value: 'ask', label: t('aiInterviewer.modes.ask') },
    { value: 'doubt', label: t('aiInterviewer.modes.doubt') },
  ], [t]);
  const skillOptions = useMemo(() => [
    { value: '', label: t('aiInterviewer.anySkill') },
    ...skills.map((skill) => ({ value: skill, label: skill })),
  ], [t]);
  const roleOptions = useMemo(() => roles.map((role) => ({
    value: role,
    label: role === 'All roles' ? t('aiInterviewer.allRoles') : role,
  })), [t]);
  const difficultyOptions = useMemo(() => [
    { value: 'easy', label: t('questionBank.difficulties.easy') },
    { value: 'medium', label: t('questionBank.difficulties.medium') },
    { value: 'hard', label: t('questionBank.difficulties.hard') },
  ], [t]);
  const languageOptions = useMemo(() => [
    { value: 'English', label: t('aiInterviewer.languages.English') },
    { value: 'Telugu', label: t('aiInterviewer.languages.Telugu') },
    { value: 'Hindi', label: t('aiInterviewer.languages.Hindi') },
  ], [t]);
  const selectedPdf = pdfs.find((pdf) => pdf.id === pdfId);
  const selectedPdfReady = !pdfId || Boolean(selectedPdf?.ready);
  const hasProcessingPdfs = pdfs.some((pdf) => !pdf.ready && !pdf.error);

  useEffect(() => {
    if (!open || !launchOptions.id) return;
    if (launchOptions.mode) interviewer.setMode(launchOptions.mode);
    if (launchOptions.skill) interviewer.setSkill(launchOptions.skill);
    if (launchOptions.role) interviewer.setRole(launchOptions.role);
    setContextText(launchOptions.contextText || '');
    setPdfId(launchOptions.documentId || '');
    setInput(launchOptions.message || '');
  }, [interviewer.setMode, interviewer.setRole, interviewer.setSkill, launchOptions, open]);

  useEffect(() => {
    if (!open) return undefined;
    void refreshPdfs().catch((error) => setPdfError(error.message));
    return undefined;
  }, [open, refreshPdfs]);

  useEffect(() => {
    if (!open || !hasProcessingPdfs) return undefined;
    const timer = window.setInterval(() => {
      void refreshPdfs().catch((error) => setPdfError(error.message));
    }, 2000);
    return () => window.clearInterval(timer);
  }, [hasProcessingPdfs, open, refreshPdfs]);

  useEffect(() => {
    scrollRef.current?.scrollIntoView?.({ block: 'end' });
  }, [interviewer.messages, interviewer.sending]);

  useEffect(() => {
    speakerEnabledRef.current = speakerEnabled;
    if (!speakerEnabled) cancelSpeech();
  }, [cancelSpeech, speakerEnabled]);

  useEffect(() => {
    if (avatarSpeaking) setSpeakerState('speaking');
    else if (voice.listening) setSpeakerState('listening');
    else if (interviewer.sending) setSpeakerState('thinking');
    else setSpeakerState('ready');
  }, [avatarSpeaking, interviewer.sending, voice.listening]);

  const onStageReady = useCallback(() => setStageReady(true), []);

  useEffect(() => {
    if (!open || !stageReady || interviewer.loading || greetingStartedRef.current) return;
    greetingStartedRef.current = true;
    const lines = greetingLines(interviewer.language, INTERVIEWER_NAME);
    setIntroLines(lines);
    setIntroIndex(0);
    void queueSpeech(lines[0], { gesture: 'greeting' });
  }, [interviewer.language, interviewer.loading, open, queueSpeech, stageReady]);

  useEffect(() => {
    if (open || !voice.listening) return;
    void voice.stop();
  }, [open, voice.listening, voice.stop]);

  useEffect(() => () => {
    videoJobRef.current += 1;
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    if (explanationTimerRef.current) window.clearTimeout(explanationTimerRef.current);
  }, []);

  useEffect(() => {
    if (open) return;
    cancelSpeech();
    if (explanationTimerRef.current) window.clearTimeout(explanationTimerRef.current);
  }, [cancelSpeech, open]);

  const settingsFor = useCallback((overrides = {}) => ({
    mode: overrides.mode || interviewer.mode,
    skill: overrides.skill ?? interviewer.skill,
    role: overrides.role || interviewer.role,
    difficulty: overrides.difficulty || interviewer.difficulty,
    language: overrides.language || interviewer.language,
  }), [interviewer.difficulty, interviewer.language, interviewer.mode, interviewer.role, interviewer.skill]);

  const explainSelection = useCallback((kind, value, label, overrides = {}, extraContext = {}) => {
    const settings = settingsFor(overrides);
    const key = `aiInterviewer.selectionFallbacks.${kind}`;
    const modeLabel = modeOptions.find((option) => option.value === settings.mode)?.label || settings.mode;
    const roleLabel = roleOptions.find((option) => option.value === settings.role)?.label || settings.role;
    const topicLabel = skillOptions.find((option) => option.value === settings.skill)?.label || settings.skill;
    const difficultyLabel = difficultyOptions.find((option) => option.value === settings.difficulty)?.label || settings.difficulty;
    const languageLabel = languageOptions.find((option) => option.value === settings.language)?.label || settings.language;
    const localized = (translationKey, values = {}) => localizedText(settings.language, translationKey, values);
    const fallback = localized(key, {
      value: label,
      detail: localized(`aiInterviewer.modeActivities.${settings.mode}`),
      role: roleLabel,
      topic: topicLabel || localized('aiInterviewer.anySkill'),
      difficulty: difficultyLabel,
      language: languageLabel,
    });
    const noVideoAnalysis = kind === 'videoUnavailable';
    const selectionDescription = noVideoAnalysis
      ? `The user selected a video, but no local vision model is installed. Describe this limitation and offer to continue without video.`
      : `The user selected ${kind}: "${label}".`;
    const prompt = [
      `You are ${INTERVIEWER_NAME}, the OMI interviewer.`,
      selectionDescription,
      `Briefly describe in ${settings.language} what this option means, what happens next, and what the user should do.`,
      `Use the current settings: mode ${modeLabel}, role ${roleLabel}, topic ${topicLabel || t('aiInterviewer.anySkill')}, difficulty ${difficultyLabel}, language ${languageLabel}.`,
      'There is no fixed time or question limit. Be concise, use one or two short sentences, and do not invent unsupported capabilities.',
    ].join(' ');
    setCaption(fallback);
    setGesture('talking');
    let receivedSentence = false;
    let fallbackSpoken = false;
    const speakFallback = () => {
      if (receivedSentence || fallbackSpoken) return;
      fallbackSpoken = true;
      void queueSpeech(fallback, { gesture: 'talking', language: settings.language });
    };
    if (explanationTimerRef.current) window.clearTimeout(explanationTimerRef.current);
    explanationTimerRef.current = window.setTimeout(speakFallback, 4500);
    const requestContext = {
      page: location.pathname,
      text: contextText,
      documentId: extraContext.documentId ?? (kind === 'pdf' ? value : pdfId),
      videoFrames: noVideoAnalysis ? [] : (extraContext.videoFrames || videoFrames),
    };
    void interviewer.sendMessage(prompt, requestContext, {
      settings,
      hidden: true,
      onSentence: () => {
        receivedSentence = true;
        if (explanationTimerRef.current) window.clearTimeout(explanationTimerRef.current);
      },
      speechEnabled: speakerEnabledRef.current,
      onSpeech: enqueueSpeech,
      onSpeechError: setSpeechError,
    }).then(() => {
      if (explanationTimerRef.current) window.clearTimeout(explanationTimerRef.current);
      if (!receivedSentence) speakFallback();
    });
  }, [
    contextText,
    enqueueSpeech,
    difficultyOptions,
    interviewer.sendMessage,
    languageOptions,
    location.pathname,
    modeOptions,
    pdfId,
    queueSpeech,
    roleOptions,
    settingsFor,
    skillOptions,
    t,
    videoFrames,
  ]);

  const stopSpeech = () => {
    cancelSpeech();
    setAvatarSpeaking(false);
  };

  const continueIntro = () => {
    if (introIndex < 0) return;
    cancelSpeech();
    const nextIndex = introIndex + 1;
    if (nextIndex >= introLines.length) {
      setIntroIndex(-1);
      return;
    }
    setIntroIndex(nextIndex);
    void queueSpeech(introLines[nextIndex], { gesture: nextIndex === 2 ? 'friendly' : 'talking' });
  };

  const handleSend = async (event) => {
    event.preventDefault();
    await sendMessageText(input);
  };

  const clearVideo = () => {
    videoJobRef.current += 1;
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    videoUrlRef.current = '';
    setVideoUrl('');
    setVideoFile(null);
    setVideoFrames([]);
    setVideoError('');
    setExtractingVideo(false);
  };

  const handleVideoChange = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    clearVideo();
    if (!file.type.startsWith('video/')) {
      setVideoError(t('aiInterviewer.invalidVideo'));
      return;
    }
    if (file.size > MAX_VIDEO_FILE_BYTES) {
      setVideoError(t('aiInterviewer.videoTooLarge'));
      return;
    }
    const jobId = ++videoJobRef.current;
    const objectUrl = URL.createObjectURL(file);
    videoUrlRef.current = objectUrl;
    setVideoUrl(objectUrl);
    setVideoFile(file);
    setVideoError('');
    setExtractingVideo(true);
    try {
      const frames = await extractVideoFrames(file);
      if (jobId !== videoJobRef.current) return;
      setVideoFrames(frames);
      explainSelection(
        interviewer.visionModel ? 'video' : 'videoUnavailable',
        file.name,
        file.name,
        {},
        { videoFrames: frames },
      );
    } catch (error) {
      if (jobId === videoJobRef.current) setVideoError(error.message || t('aiInterviewer.videoReadError'));
    } finally {
      if (jobId === videoJobRef.current) setExtractingVideo(false);
    }
  };

  const handlePdfChange = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setPdfError(t('aiInterviewer.invalidPdf'));
      return;
    }
    setPdfUploading(true);
    setPdfError('');
    try {
      const uploaded = await uploadLocalDocument(file);
      const items = await refreshPdfs();
      setPdfId(uploaded.id);
      if (!items.some((item) => item.id === uploaded.id)) setPdfs((current) => [uploaded, ...current]);
      explainSelection('pdf', uploaded.id, uploaded.name, {}, { documentId: uploaded.ready ? uploaded.id : '' });
    } catch (error) {
      setPdfError(error.message || t('aiInterviewer.pdfUploadError'));
    } finally {
      setPdfUploading(false);
    }
  };

  const toggleMicrophone = async () => {
    setSpeechError('');
    if (voice.listening) {
      const result = await voice.stop();
      const transcript = removeWakePhrase(result.transcript, INTERVIEWER_NAME);
      if (transcript) await sendMessageText(transcript);
      return;
    }
    cancelSpeech();
    voice.reset();
    speakerEnabledRef.current = true;
    setSpeakerEnabled(true);
    await voice.start();
  };

  const startNewSession = async () => {
    cancelSpeech();
    await interviewer.startSession();
    setInput('');
    setCaption(t('aiInterviewer.welcome'));
  };

  const closeStage = () => {
    cancelSpeech();
    if (voice.listening) void voice.stop();
    closeInterviewer();
  };

  const sessionIsPaused = interviewer.session?.status === 'paused';
  const canSend = Boolean(input.trim()) && !interviewer.sending && !interviewer.loading && selectedPdfReady;

  if (!open) {
    return createPortal(
      <Button
        className="ai-interviewer-launcher shadow-lg"
        aria-label={t('aiInterviewer.open')}
        onClick={() => openInterviewer()}
      >
        <img
          src="/omi-minion.png"
          alt=""
          aria-hidden="true"
          draggable="false"
          className="ai-interviewer-launcher__minion -my-3 -ml-1 h-12 w-auto shrink-0"
        />
        {t('aiInterviewer.open')}
      </Button>,
      document.body,
    );
  }

  return (
    <aside
      role="dialog"
      aria-modal="true"
      aria-label={t('aiInterviewer.title')}
      className="fixed inset-0 z-50 flex flex-col bg-[#201b18] text-white"
    >
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-white/10 bg-[#211b17] px-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <Bot aria-hidden="true" className="h-5 w-5 shrink-0 text-amber-300" />
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold sm:text-base">{INTERVIEWER_NAME} · {t('aiInterviewer.title')}</h2>
            <p className="truncate text-[11px] text-white/60">{t('aiInterviewer.localOnly')}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {(avatarSpeaking || speechQueue.length > 0) && (
            <Button
              variant="ghost"
              size="icon"
              className="text-white hover:bg-white/10 hover:text-white"
              aria-label={t('aiInterviewer.stop')}
              onClick={stopSpeech}
            >
              <Square aria-hidden="true" className="h-4 w-4" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="text-white hover:bg-white/10 hover:text-white"
            aria-label={speakerEnabled ? t('aiInterviewer.disableSpeaker') : t('aiInterviewer.enableSpeaker')}
            aria-pressed={speakerEnabled}
            onClick={() => setSpeakerEnabled((enabled) => !enabled)}
          >
            {speakerEnabled ? <Volume2 aria-hidden="true" className="h-4 w-4" /> : <VolumeX aria-hidden="true" className="h-4 w-4" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={`text-white hover:bg-white/10 hover:text-white ${voice.listening ? 'bg-amber-400/20 text-amber-200' : ''}`}
            aria-label={voice.listening ? t('aiInterviewer.stopMic') : t('aiInterviewer.startMic')}
            aria-pressed={voice.listening}
            disabled={!voice.supported || interviewer.sending || interviewer.loading}
            onClick={() => { void toggleMicrophone(); }}
          >
            <Mic aria-hidden="true" className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" className="text-white hover:bg-white/10 hover:text-white" aria-label={t('common.close')} onClick={closeStage}>
            <X aria-hidden="true" className="h-4 w-4" />
          </Button>
        </div>
      </header>

      <main className="grid min-h-0 flex-1 grid-rows-[minmax(15rem,45vh)_minmax(0,1fr)] gap-2 p-2 sm:gap-3 sm:p-3 md:grid-cols-[minmax(0,1.08fr)_minmax(20rem,0.92fr)] md:grid-rows-1">
        <InterviewerStage
          name={INTERVIEWER_NAME}
          state={speakerState}
          gesture={gesture}
          caption={caption || t('aiInterviewer.welcome')}
          onContinue={introIndex >= 0 ? continueIntro : undefined}
          continueLabel={t('aiInterviewer.continueIntro')}
          wakePhraseLabel={t('aiInterviewer.stageWakePhrase', { name: INTERVIEWER_NAME })}
          speechQueue={speechQueue}
          playbackGeneration={playbackGeneration}
          onSpeechComplete={completeSpeech}
          onSpeakingChange={setAvatarSpeaking}
          onAudioError={(error) => setSpeechError(error.message)}
          onReady={onStageReady}
        />

        <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#29231f]">
          <div className="grid grid-cols-2 gap-2 overflow-y-auto border-b border-white/10 p-3">
            <Select
              label={t('aiInterviewer.mode')}
                  labelClassName="text-white/85"
              options={modeOptions}
              value={interviewer.mode}
              disabled={interviewer.sending || interviewer.loading}
              onChange={(event) => {
                const value = event.target.value;
                interviewer.setMode(value);
                void explainSelection('mode', value, modeOptions.find((option) => option.value === value)?.label || value, { mode: value });
              }}
            />
            <Select
              label={t('aiInterviewer.skill')}
              labelClassName="text-white/85"
              options={skillOptions}
              value={interviewer.skill}
              disabled={interviewer.sending || interviewer.loading}
              onChange={(event) => {
                const value = event.target.value;
                interviewer.setSkill(value);
                void explainSelection('skill', value || t('aiInterviewer.anySkill'), skillOptions.find((option) => option.value === value)?.label || t('aiInterviewer.anySkill'), { skill: value });
              }}
            />
            <Select
              label={t('aiInterviewer.role')}
              labelClassName="text-white/85"
              options={roleOptions}
              value={interviewer.role}
              disabled={interviewer.sending || interviewer.loading}
              onChange={(event) => {
                const value = event.target.value;
                interviewer.setRole(value);
                void explainSelection('role', value, roleOptions.find((option) => option.value === value)?.label || value, { role: value });
              }}
            />
            <Select
              label={t('aiInterviewer.difficulty')}
              labelClassName="text-white/85"
              options={difficultyOptions}
              value={interviewer.difficulty}
              disabled={interviewer.sending || interviewer.loading}
              onChange={(event) => {
                const value = event.target.value;
                interviewer.setDifficulty(value);
                void explainSelection('difficulty', value, difficultyOptions.find((option) => option.value === value)?.label || value, { difficulty: value });
              }}
            />
            <Select
              label={t('aiInterviewer.language')}
              labelClassName="text-white/85"
              options={languageOptions}
              value={interviewer.language}
              disabled={interviewer.sending || interviewer.loading}
              onChange={(event) => {
                const value = event.target.value;
                interviewer.setLanguage(value);
                void explainSelection('language', value, languageOptions.find((option) => option.value === value)?.label || value, { language: value });
              }}
            />
            <Select
              label={t('aiInterviewer.pdfContext')}
              labelClassName="text-white/85"
              value={pdfId}
              disabled={interviewer.sending || interviewer.loading}
              onChange={(event) => {
                const value = event.target.value;
                setPdfId(value);
                const document = pdfs.find((item) => item.id === value);
                const label = document?.name || t('aiInterviewer.noPdf');
                void explainSelection('pdf', value, label, {}, { documentId: value });
              }}
              options={[
                { value: '', label: t('aiInterviewer.noPdf') },
                ...pdfs.map((pdf) => ({
                  value: pdf.id,
                  label: pdf.ready ? pdf.name : `${pdf.name} (${t('aiInterviewer.processing')})`,
                  disabled: !pdf.ready,
                })),
              ]}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2">
            <input
              ref={pdfInputRef}
              className="hidden"
              type="file"
              accept="application/pdf,.pdf"
              aria-label={t('aiInterviewer.choosePdfFile')}
              onChange={(event) => { void handlePdfChange(event); }}
            />
            <Button size="sm" variant="secondary" disabled={pdfUploading || interviewer.sending} onClick={() => pdfInputRef.current?.click()}>
              <FileUp aria-hidden="true" className="h-4 w-4" />
              {pdfUploading ? t('aiInterviewer.pdfUploading') : t('aiInterviewer.uploadPdf')}
            </Button>
            <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-white/20 px-3 text-sm text-white/90 hover:bg-white/5">
              <Video aria-hidden="true" className="h-4 w-4" />
              {t('aiInterviewer.addVideo')}
              <input className="sr-only" type="file" accept="video/*" aria-label={t('aiInterviewer.addVideo')} onChange={(event) => { void handleVideoChange(event); }} />
            </label>
            {videoFile && (
              <>
                <span className="min-w-0 flex-1 truncate text-xs text-white/65">{videoFile.name}</span>
                <Button size="sm" variant="ghost" className="text-white hover:bg-white/10 hover:text-white" onClick={clearVideo}>{t('aiInterviewer.removeVideo')}</Button>
              </>
            )}
          </div>

          {videoUrl && <video className="max-h-32 w-full bg-black object-contain" controls muted src={videoUrl} aria-label={t('aiInterviewer.videoPreview')} />}

          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2">
            {!interviewer.session && (
              <Button size="sm" disabled={interviewer.loading || interviewer.sending} onClick={() => { void interviewer.startSession(); }}>{t('aiInterviewer.start')}</Button>
            )}
            {sessionIsPaused && (
              <Button size="sm" disabled={interviewer.loading || interviewer.sending} onClick={() => { void interviewer.resumeSession(); }}>{t('aiInterviewer.start')}</Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              aria-label={t('aiInterviewer.newSession')}
              disabled={interviewer.loading || interviewer.sending}
              onClick={() => { void startNewSession(); }}
            >
              <Plus aria-hidden="true" className="h-4 w-4" />{t('aiInterviewer.newSession')}
            </Button>
            {interviewer.sending && <Button size="sm" variant="secondary" onClick={() => { void interviewer.stop(); cancelSpeech(); }}>{t('aiInterviewer.stop')}</Button>}
            {interviewer.session?.averageScore !== null && interviewer.session?.averageScore !== undefined && (
              <span className="ml-auto text-xs text-white/65">{t('aiInterviewer.averageScore', { score: interviewer.session.averageScore })}</span>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3" aria-live="polite">
            {!visibleMessages.length && (
              <p className="rounded-lg bg-white/5 p-3 text-sm text-white/65">{t('aiInterviewer.welcome')}</p>
            )}
            <div className="space-y-3">
              {visibleMessages.map((message) => (
                <article key={message.id} className={`rounded-xl p-3 text-sm ${message.role === 'user' ? 'ml-8 bg-amber-700 text-white' : 'mr-4 bg-white/10 text-white/95'}`}>
                  <p className="whitespace-pre-wrap">{message.content || (message.streaming ? t('aiInterviewer.thinking') : '')}</p>
                  {message.role === 'assistant' && !message.streaming && message.content && (
                    <Button className="mt-2 text-white hover:bg-white/10 hover:text-white" size="sm" variant="ghost" onClick={() => { void queueSpeech(message.content); }}>
                      <Volume2 aria-hidden="true" className="h-3.5 w-3.5" />{t('aiInterviewer.play')}
                    </Button>
                  )}
                </article>
              ))}
              <div ref={scrollRef} />
            </div>
          </div>

          <footer className="shrink-0 border-t border-white/10 p-3">
            {interviewer.status && <p role="status" className="mb-2 text-xs text-white/65">{interviewer.status}</p>}
            {interviewer.warmingModel && <p role="status" className="mb-2 text-xs text-white/65">{t('aiInterviewer.preparingModel', { model: interviewer.warmingModel })}</p>}
            {interviewer.timings && <p className="mb-2 text-xs text-white/65">{t('aiInterviewer.responseTime', { time: modelTimingLabel(interviewer.timings) })}</p>}
            {interviewer.notices.map((notice, index) => <p key={`${notice}-${index}`} role="status" className="mb-2 text-xs text-amber-200">{notice}</p>)}
            {interviewer.modelError && <p role="alert" className="mb-2 text-xs text-red-200">{interviewer.modelError.message}</p>}
            {interviewer.error && <p role="alert" className="mb-2 text-xs text-red-200">{interviewer.error.message}</p>}
            {pdfError && <p role="alert" className="mb-2 text-xs text-red-200">{pdfError}</p>}
            {!selectedPdfReady && <p role="status" className="mb-2 text-xs text-amber-200">{t('aiInterviewer.pdfProcessing')}</p>}
            {(voice.errorMessage || speechError) && (
              <p role="status" className="mb-2 text-xs text-amber-200">{speechError || voice.errorMessage}</p>
            )}
            {voice.transcribing && <p role="status" className="mb-2 text-xs text-white/65">{t('aiInterviewer.transcribing')}</p>}
            {videoError && <p role="alert" className="mb-2 text-xs text-red-200">{videoError}</p>}
            {videoFile && !interviewer.visionModel && !interviewer.loading && (
              <p role="status" className="mb-2 text-xs text-amber-200">{t('aiInterviewer.visionModelUnavailable')}</p>
            )}
            {extractingVideo && <p role="status" className="mb-2 text-xs text-white/65">{t('aiInterviewer.processingVideo')}</p>}
            {videoFrames.length > 0 && <p role="status" className="mb-2 text-xs text-white/65">{t('aiInterviewer.videoReady', { count: videoFrames.length })}</p>}
            <form className="flex items-end gap-2" onSubmit={(event) => { void handleSend(event); }}>
              <textarea
                aria-label={t('aiInterviewer.message')}
                className="min-h-12 max-h-28 flex-1 resize-y rounded-lg border border-white/15 bg-[#1f1b18] p-3 text-sm text-white placeholder:text-white/40 focus:border-amber-300 focus:outline-none focus:ring-2 focus:ring-amber-300/20"
                maxLength={4000}
                placeholder={t('aiInterviewer.messagePlaceholder')}
                value={input}
                onChange={(event) => setInput(event.target.value)}
              />
              <Button type="submit" size="icon" disabled={!canSend || extractingVideo} aria-label={t('aiInterviewer.send')}>
                <Send aria-hidden="true" className="h-4 w-4" />
              </Button>
            </form>
            <p className="mt-2 text-[10px] text-white/45">{t('aiInterviewer.savedLocally')}</p>
          </footer>
        </section>
      </main>
    </aside>
  );
}
