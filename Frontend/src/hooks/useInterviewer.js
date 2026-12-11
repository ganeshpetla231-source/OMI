import { useCallback, useEffect, useRef, useState } from 'react';
import { getInterviewerModels, prepareInterviewerModel, streamInterviewerChat } from '../services/api/interviewerApi';
import {
  getInterviewerModelPreference,
  listInterviewerSessions,
  saveInterviewerModelPreference,
  saveInterviewerSession,
} from '../services/offline/localInterviewerSessions';

const MODES = ['interview', 'teach', 'friendly', 'ask', 'doubt'];
const DIFFICULTIES = ['easy', 'medium', 'hard'];
const LANGUAGES = ['English', 'Telugu', 'Hindi'];
const LANGUAGE_PREFERENCE_KEY = 'omi_ai_interviewer_language';
const LANGUAGE_NAMES = { en: 'English', te: 'Telugu', hi: 'Hindi' };
const LANGUAGE_CODES = { English: 'en', Telugu: 'te', Hindi: 'hi' };

function languageName(value) {
  return LANGUAGES.includes(value) ? value : LANGUAGE_NAMES[value] || 'English';
}

function savedLanguagePreference() {
  if (typeof localStorage === 'undefined') return null;
  const saved = localStorage.getItem(LANGUAGE_PREFERENCE_KEY);
  return LANGUAGES.includes(saved) ? saved : null;
}

function newId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function newSession(mode, difficulty, model, skill, role, language) {
  const now = new Date().toISOString();
  return {
    id: newId(),
    title: 'AI Interviewer practice',
    mode,
    skill,
    role,
    language,
    difficulty,
    model: model || '',
    status: 'active',
    createdAt: now,
    updatedAt: now,
    summary: '',
    summaryMessageCount: 0,
    askedQuestions: [],
    scores: [],
    messages: [],
  };
}

function findScore(text) {
  const match = String(text || '').match(/\bscore\s*[:：-]?\s*(10|[0-9])\s*(?:\/\s*10|out of 10)\b/iu);
  return match ? Number(match[1]) : null;
}

function questionsIn(text) {
  return String(text || '')
    .split(/\n/u)
    .map((line) => line.replace(/^\s*(?:[-*]\s*)?(?:question\s*:)?\s*/iu, '').trim())
    .filter((line) => line.length > 10 && line.endsWith('?'));
}

function difficultyAfterScore(difficulty, score) {
  const current = DIFFICULTIES.indexOf(difficulty);
  if (current < 0 || score === null) return difficulty;
  if (score >= 8) return DIFFICULTIES[Math.min(DIFFICULTIES.length - 1, current + 1)];
  if (score <= 4) return DIFFICULTIES[Math.max(0, current - 1)];
  return difficulty;
}

function explicitlyRequestsDifficulty(message) {
  const text = message.toLocaleLowerCase();
  return /\b(easier|make it easy|lower the difficulty|simpler questions|harder|make it hard|raise the difficulty|more difficult)\b/iu.test(text)
    || ['సులభం చేయి', 'ఇంకా సులభంగా', 'కష్టం చేయి', 'ఇంకా కఠినంగా', 'आसान करो', 'और आसान', 'मुश्किल करो', 'और कठिन']
      .some((phrase) => text.includes(phrase));
}

function updateSummary(session, messages) {
  const summaryMessageCount = Number.isInteger(session.summaryMessageCount)
    ? session.summaryMessageCount
    : Math.max(0, messages.length - 20);
  const nextSummaryMessageCount = Math.max(0, messages.length - 20);
  if (nextSummaryMessageCount <= summaryMessageCount) {
    return { summary: session.summary || '', summaryMessageCount };
  }
  const removed = messages.slice(summaryMessageCount, nextSummaryMessageCount)
    .map((message) => `${message.role}: ${message.content}`)
    .join('\n');
  return {
    summary: [session.summary, removed].filter(Boolean).join('\n').slice(-2000),
    summaryMessageCount: nextSummaryMessageCount,
  };
}

export function useInterviewer() {
  const [session, setSession] = useState(null);
  const sessionRef = useRef(null);
  const controllerRef = useRef(null);
  const warmupRequestRef = useRef(0);
  const assistantTextRef = useRef('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [mode, setModeState] = useState('interview');
  const [skill, setSkillState] = useState('');
  const [role, setRoleState] = useState('All roles');
  const [difficulty, setDifficultyState] = useState('medium');
  const [language, setLanguageState] = useState('English');
  const [models, setModels] = useState([]);
  const [visionModel, setVisionModel] = useState(null);
  const [model, setModelState] = useState('');
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [modelPreferenceLoaded, setModelPreferenceLoaded] = useState(false);
  const [warmingModel, setWarmingModel] = useState('');
  const [modelError, setModelError] = useState(null);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('');
  const [timings, setTimings] = useState(null);
  const [notices, setNotices] = useState([]);

  const commitSession = useCallback(async (nextSession) => {
    sessionRef.current = nextSession;
    setSession(nextSession);
    await saveInterviewerSession(nextSession);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      listInterviewerSessions(),
      getInterviewerModelPreference(),
    ]).then(([sessions, savedModel]) => {
      if (!active) return;
      const current = sessions.find((item) => item.status === 'active' || item.status === 'paused') || null;
      const selectedLanguage = languageName(savedLanguagePreference() || current?.language || 'English');
      if (current) {
        sessionRef.current = current;
        setSession(current);
        setModeState(MODES.includes(current.mode) ? current.mode : 'interview');
        setSkillState(current.skill || '');
        setRoleState(current.role || 'All roles');
        setLanguageState(selectedLanguage);
        setDifficultyState(DIFFICULTIES.includes(current.difficulty) ? current.difficulty : 'medium');
      } else setLanguageState(selectedLanguage);
      if (savedModel) setModelState(savedModel);
    }).catch((loadError) => {
      if (active) setError(loadError);
    }).finally(() => {
      if (active) {
        setLoading(false);
        setModelPreferenceLoaded(true);
      }
    });

    getInterviewerModels().then((result) => {
      if (!active) return;
      setModels(result.models);
      setVisionModel(result.visionModel || null);
      setModelState((current) => current || result.recommendedModel || '');
      setModelError(null);
    }).catch((loadError) => {
      if (active) setModelError(loadError);
    }).finally(() => {
      if (active) setModelsLoaded(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!model || !modelsLoaded || !modelPreferenceLoaded) return;
    const requestId = (warmupRequestRef.current || 0) + 1;
    warmupRequestRef.current = requestId;
    setWarmingModel(model);
    prepareInterviewerModel(model).then(() => {
      if (requestId === warmupRequestRef.current) setModelError(null);
    }).catch((warmupError) => {
      if (requestId === warmupRequestRef.current) setModelError(warmupError);
    }).finally(() => {
      if (requestId === warmupRequestRef.current) setWarmingModel('');
    });
    return () => {
      if (requestId === warmupRequestRef.current) warmupRequestRef.current += 1;
    };
  }, [model, modelPreferenceLoaded, modelsLoaded]);

  useEffect(() => {
    const handleModelChange = (event) => {
      if (typeof event.detail === 'string') setModelState(event.detail);
    };
    window.addEventListener('omi:interviewer-model-change', handleModelChange);
    return () => window.removeEventListener('omi:interviewer-model-change', handleModelChange);
  }, []);

  const setModel = useCallback(async (value) => {
    setModelState(value);
    setModelError(null);
    try {
      await saveInterviewerModelPreference(value);
    } catch (saveError) {
      setModelError(saveError);
    }
  }, []);

  const setMode = useCallback((value) => {
    if (!MODES.includes(value)) return;
    setModeState(value);
    const current = sessionRef.current;
    if (current) void commitSession({ ...current, mode: value, updatedAt: new Date().toISOString() }).catch(setError);
  }, [commitSession]);

  const setDifficulty = useCallback((value) => {
    if (!DIFFICULTIES.includes(value)) return;
    setDifficultyState(value);
    const current = sessionRef.current;
    if (current) void commitSession({ ...current, difficulty: value, updatedAt: new Date().toISOString() }).catch(setError);
  }, [commitSession]);

  const setSkill = useCallback((value) => {
    setSkillState(value);
    const current = sessionRef.current;
    if (current) void commitSession({ ...current, skill: value, updatedAt: new Date().toISOString() }).catch(setError);
  }, [commitSession]);

  const setRole = useCallback((value) => {
    setRoleState(value);
    const current = sessionRef.current;
    if (current) void commitSession({ ...current, role: value, updatedAt: new Date().toISOString() }).catch(setError);
  }, [commitSession]);

  const setLanguage = useCallback((value) => {
    if (!LANGUAGES.includes(value)) return;
    setLanguageState(value);
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(LANGUAGE_PREFERENCE_KEY, value);
    } catch (saveError) {
      setError(saveError);
    }
    const current = sessionRef.current;
    if (current) void commitSession({ ...current, language: value, updatedAt: new Date().toISOString() }).catch(setError);
  }, [commitSession]);

  const startSession = useCallback(async () => {
    controllerRef.current?.abort();
    try {
      const previous = sessionRef.current;
      if (previous) await commitSession({ ...previous, status: 'paused', updatedAt: new Date().toISOString() });
      const created = newSession(mode, difficulty, model, skill, role, language);
      setError(null);
      setStatus('');
      setTimings(null);
      setNotices([]);
      await commitSession(created);
      return created;
    } catch (startError) {
      setError(startError);
      return null;
    }
  }, [commitSession, difficulty, language, mode, model, role, skill]);

  const resumeSession = useCallback(async () => {
    try {
      const current = sessionRef.current;
      if (!current) return startSession();
      await commitSession({ ...current, status: 'active', updatedAt: new Date().toISOString() });
      setError(null);
    } catch (resumeError) {
      setError(resumeError);
    }
  }, [commitSession, startSession]);

  const stop = useCallback(async () => {
    controllerRef.current?.abort();
    try {
      const current = sessionRef.current;
      if (current) {
        await commitSession({ ...current, status: 'paused', updatedAt: new Date().toISOString() });
      }
    } catch (stopError) {
      setError(stopError);
    } finally {
      setSending(false);
      setStatus('');
    }
  }, [commitSession]);

  const sendMessage = useCallback(async (rawText, context = {}, {
    onSentence,
    onSpeech,
    onSpeechError,
    speechEnabled = true,
    settings = {},
    hidden = false
  } = {}) => {
    const message = String(rawText || '').trim();
    if (!message || sending) return;
    const timingRequestId = newId();
    const timingStarted = performance.now();
    const timingStartedAt = Date.now();
    let firstVisibleTokenLogged = false;
    let firstSentenceLogged = false;
    const requestMode = MODES.includes(settings.mode) ? settings.mode : mode;
    const requestSkill = typeof settings.skill === 'string' ? settings.skill : skill;
    const requestRole = typeof settings.role === 'string' ? settings.role : role;
    const requestDifficulty = DIFFICULTIES.includes(settings.difficulty) ? settings.difficulty : difficulty;
    const requestLanguageName = languageName(settings.language || language);
    const requestLanguage = LANGUAGE_CODES[requestLanguageName];
    console.info(`[ask-omi-timing] request=${timingRequestId} request sent language=${requestLanguage}`);
    setError(null);
    setTimings(null);
    setNotices([]);
    setStatus('Connecting to local Ollama…');

    let current = sessionRef.current;
    if (!current) current = newSession(requestMode, requestDifficulty, model, requestSkill, requestRole, requestLanguageName);
    const userMessage = { id: newId(), role: 'user', content: message, createdAt: new Date().toISOString(), ...(hidden ? { hidden: true } : {}) };
    const userMessages = [...current.messages, userMessage];
    current = {
      ...current,
      mode: requestMode,
      skill: requestSkill,
      role: requestRole,
      language: requestLanguageName,
      difficulty: requestDifficulty,
      model: model || current.model,
      status: 'active',
      messages: userMessages,
      updatedAt: new Date().toISOString(),
    };
    try {
      await commitSession(current);
    } catch (saveError) {
      setError(saveError);
      return;
    }

    const assistantMessageId = newId();
    assistantTextRef.current = '';
    let speechBuffer = '';
    const controller = new AbortController();
    controllerRef.current = controller;
    setSending(true);

    const promptHistory = userMessages.slice(0, -1).slice(-6).map(({ role: messageRole, content }) => ({
      role: messageRole,
      content,
    }));

    try {
      await streamInterviewerChat({
        message,
        timingRequestId,
        timingStartedAt,
        mode: requestMode,
        skill: requestSkill,
        role: requestRole,
        difficulty: requestDifficulty,
        language: requestLanguage,
        model,
        speechEnabled,
        summary: current.summary,
        askedQuestions: current.askedQuestions.slice(-6),
        history: promptHistory,
        context,
      }, {
        signal: controller.signal,
        onEvent: ({ type, data }) => {
          if (type === 'meta') {
            if (MODES.includes(data.mode)) {
              setModeState(data.mode);
              current = { ...current, mode: data.mode };
            }
            if (DIFFICULTIES.includes(data.difficulty)) {
              setDifficultyState(data.difficulty);
              current = { ...current, difficulty: data.difficulty };
            }
            setStatus('Thinking locally…');
          } else if (type === 'status') {
            setStatus(data.text || '');
          } else if (type === 'ready') {
            current = { ...current, model: data.model || current.model };
            setStatus('');
          } else if (type === 'fallback') {
            setNotices((items) => [...items, data.message]);
          } else if (type === 'token') {
            const tokenText = data.text || '';
            if (!firstVisibleTokenLogged && tokenText) {
              firstVisibleTokenLogged = true;
              setStatus('');
              console.info(`[ask-omi-timing] request=${timingRequestId} first text visible +${Math.round(performance.now() - timingStarted)}ms`);
            }
            assistantTextRef.current += tokenText;
            speechBuffer += tokenText;
            let sentenceBoundary = speechBuffer.search(/[.!?।！？](?=\s)/u);
            while (sentenceBoundary >= 0) {
              const end = sentenceBoundary + 1;
              const sentence = speechBuffer.slice(0, end).trim();
              speechBuffer = speechBuffer.slice(end).trimStart();
              if (sentence) {
                if (!firstSentenceLogged) {
                  firstSentenceLogged = true;
                  console.info(`[ask-omi-timing] request=${timingRequestId} first complete sentence visible +${Math.round(performance.now() - timingStarted)}ms`);
                }
                onSentence?.(sentence);
              }
              sentenceBoundary = speechBuffer.search(/[.!?।！？](?=\s)/u);
            }
            const assistantMessage = {
              id: assistantMessageId,
              role: 'assistant',
              content: assistantTextRef.current,
              createdAt: new Date().toISOString(),
              streaming: true,
            };
            const next = {
              ...current,
              messages: [...userMessages, assistantMessage],
              updatedAt: new Date().toISOString(),
            };
            sessionRef.current = next;
            setSession(next);
          } else if (type === 'speech') {
            onSpeech?.(data);
          } else if (type === 'speechError') {
            onSpeechError?.(data.message || 'Local speech synthesis failed.');
          } else if (type === 'timings') {
            setTimings(data);
          } else if (type === 'done') {
            console.info(`[ask-omi-timing] request=${timingRequestId} stream done +${Math.round(performance.now() - timingStarted)}ms`);
          }
        },
      });

      const assistantText = assistantTextRef.current.trim();
      if (speechBuffer.trim()) {
        if (!firstSentenceLogged) {
          firstSentenceLogged = true;
          console.info(`[ask-omi-timing] request=${timingRequestId} first complete sentence visible +${Math.round(performance.now() - timingStarted)}ms`);
        }
        onSentence?.(speechBuffer.trim());
      }
      speechBuffer = '';
      const score = current.mode === 'interview' ? findScore(assistantText) : null;
      const nextDifficulty = current.mode === 'interview' && !explicitlyRequestsDifficulty(message)
        ? difficultyAfterScore(current.difficulty, score)
        : current.difficulty;
      const assistantMessage = {
        id: assistantMessageId,
        role: 'assistant',
        content: assistantText,
        score,
        createdAt: new Date().toISOString(),
      };
      const allMessages = [...userMessages, assistantMessage];
      const rollingSummary = updateSummary(current, allMessages);
      const nextQuestions = [...new Set([...current.askedQuestions, ...questionsIn(assistantText)])];
      const nextScores = score === null ? current.scores : [...current.scores, score];
      const next = {
        ...current,
        difficulty: nextDifficulty,
        messages: allMessages,
        askedQuestions: nextQuestions,
        scores: nextScores,
        averageScore: nextScores.length
          ? Math.round(nextScores.reduce((total, value) => total + value, 0) / nextScores.length * 10) / 10
          : null,
        ...rollingSummary,
        status: 'active',
        updatedAt: new Date().toISOString(),
      };
      setDifficultyState(nextDifficulty);
      await commitSession(next);
    } catch (sendError) {
      const partial = assistantTextRef.current.trim();
      if (speechBuffer.trim()) {
        if (!firstSentenceLogged) {
          firstSentenceLogged = true;
          console.info(`[ask-omi-timing] request=${timingRequestId} first complete sentence visible +${Math.round(performance.now() - timingStarted)}ms`);
        }
        onSentence?.(speechBuffer.trim());
      }
      if (partial) {
        const assistantMessage = {
          id: assistantMessageId,
          role: 'assistant',
          content: partial,
          createdAt: new Date().toISOString(),
        };
        const next = { ...current, messages: [...userMessages, assistantMessage], updatedAt: new Date().toISOString() };
        try {
          await commitSession(next);
        } catch (saveError) {
          setError(saveError);
        }
      }
      if (!controller.signal.aborted) setError(sendError);
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      setSending(false);
      setStatus('');
    }
  }, [commitSession, difficulty, language, model, mode, role, sending, skill]);

  return {
    session,
    messages: session?.messages || [],
    loading,
    sending,
    mode,
    setMode,
    skill,
    setSkill,
    role,
    setRole,
    difficulty,
    setDifficulty,
    language,
    setLanguage,
    models,
    visionModel,
    model,
    setModel,
    warmingModel,
    modelError,
    error,
    status,
    timings,
    notices,
    startSession,
    resumeSession,
    stop,
    sendMessage,
  };
}
