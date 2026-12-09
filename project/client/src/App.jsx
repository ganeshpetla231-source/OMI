import { useCallback, useEffect, useRef, useState } from 'react';
import { uploadPdf } from './uploadPdf.js';

async function api(path, options) {
  const response = await fetch(`/api${path}`, options);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error?.message || `Request failed (${response.status}).`);
  }
  return data;
}

function documentProgress(document) {
  if (document.status === 'failed') {
    return document.ready
      ? `Stopped after page ${document.processedPages} · partial content available · ${document.error}`
      : `Processing failed · ${document.error}`;
  }
  if (document.status === 'queued') return 'Queued for local processing…';
  if (document.status === 'processing') {
    const total = document.pageCount || '…';
    return `${document.processedPages} / ${total} pages · ${document.ready ? 'Ready to use while processing continues' : 'Waiting for first searchable chunks'}`;
  }
  return `${document.pageCount} pages · ${document.chunkCount} searchable chunks`;
}

function writeWaveText(view, offset, value) {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

const MAX_SPEECH_SEGMENT_BYTES = 100 * 1024 * 1024;

async function convertAudioBlobToWav(blob) {
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) throw new Error('This browser cannot convert recorded audio for local transcription.');
  const context = new AudioContextConstructor();
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer());
    const targetSampleRate = 16000;
    const sampleCount = Math.floor(audio.length * targetSampleRate / audio.sampleRate);
    if (!sampleCount) throw new Error('The recorded audio is too short to transcribe.');
    const pcm = new Int16Array(sampleCount);
    const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));

    for (let index = 0; index < sampleCount; index += 1) {
      const start = Math.floor(index * audio.sampleRate / targetSampleRate);
      const end = Math.min(audio.length, Math.floor((index + 1) * audio.sampleRate / targetSampleRate));
      let total = 0;
      let count = 0;
      for (let sample = start; sample < end; sample += 1) {
        for (const channel of channels) {
          total += channel[sample];
          count += 1;
        }
      }
      const value = Math.max(-1, Math.min(1, count ? total / count : 0));
      pcm[index] = value < 0 ? value * 0x8000 : value * 0x7fff;
    }

    const dataLength = pcm.length * 2;
    const wave = new ArrayBuffer(44 + dataLength);
    const view = new DataView(wave);
    writeWaveText(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataLength, true);
    writeWaveText(view, 8, 'WAVE');
    writeWaveText(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, targetSampleRate, true);
    view.setUint32(28, targetSampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeWaveText(view, 36, 'data');
    view.setUint32(40, dataLength, true);
    pcm.forEach((value, index) => view.setInt16(44 + index * 2, value, true));
    return new Blob([wave], { type: 'audio/wav' });
  } finally {
    await context.close();
  }
}

export default function App() {
  const inputRef = useRef(null);
  const [language, setLanguage] = useState(() => {
    const queryLanguage = new URLSearchParams(window.location.search).get('language');
    const storedLanguage = localStorage.getItem('talkready_language');
    return ['en', 'te', 'hi'].includes(queryLanguage) ? queryLanguage
      : ['en', 'te', 'hi'].includes(storedLanguage) ? storedLanguage : 'en';
  });
  const [health, setHealth] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [interviews, setInterviews] = useState([]);
  const [selectedDocument, setSelectedDocument] = useState('');
  const [selectedInterviewDocument, setSelectedInterviewDocument] = useState('');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [answerPages, setAnswerPages] = useState([]);
  const [asking, setAsking] = useState(false);
  const [topic, setTopic] = useState('');
  const [difficulty, setDifficulty] = useState('medium');
  const [interview, setInterview] = useState(null);
  const [interviewAnswer, setInterviewAnswer] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [report, setReport] = useState(null);
  const [interviewBusy, setInterviewBusy] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [uploadProgress, setUploadProgress] = useState(null);
  const [deletingDocumentId, setDeletingDocumentId] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const changeLanguage = useCallback(async (nextLanguage) => {
    if (!['en', 'te', 'hi'].includes(nextLanguage) || nextLanguage === language) return;
    setError('');
    try {
      if (interview) {
        const translatedSession = await api(`/interviews/${interview.id}/language`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ language: nextLanguage })
        });
        setInterview(translatedSession);
        setSuccess(translatedSession.notice || '');
        const lastTurn = translatedSession.turns?.at(-1);
        setFeedback(lastTurn ? { ...lastTurn.feedback, responseTimeMs: lastTurn.responseTimeMs } : null);
        if (translatedSession.status === 'completed') {
          setReport(await api(`/interviews/${interview.id}/report`));
        }
      }
      setLanguage(nextLanguage);
      localStorage.setItem('talkready_language', nextLanguage);
      if (window.parent !== window) {
        window.parent.postMessage({ type: 'omi-language-changed', language: nextLanguage }, '*');
      }
    } catch (cause) {
      setError(cause.message);
    }
  }, [interview, language]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  useEffect(() => {
    function receiveLanguage(event) {
      if (event.source !== window.parent || event.data?.type !== 'omi-language') return;
      void changeLanguage(event.data.language);
    }
    window.addEventListener('message', receiveLanguage);
    return () => window.removeEventListener('message', receiveLanguage);
  }, [changeLanguage]);

  async function refresh() {
    const [status, library, history] = await Promise.all([
      api('/health'),
      api('/documents'),
      api('/interviews')
    ]);
    setHealth(status);
    setDocuments(library);
    setInterviews(history);
  }

  useEffect(() => {
    refresh().catch((cause) => setError(cause.message));
  }, []);

  const hasProcessingDocuments = documents.some((document) => (
    document.status === 'queued' || document.status === 'processing'
  ));
  useEffect(() => {
    if (!hasProcessingDocuments) return undefined;
    const timer = setInterval(() => {
      api('/documents')
        .then(setDocuments)
        .catch((cause) => setError(cause.message));
    }, 1000);
    return () => clearInterval(timer);
  }, [hasProcessingDocuments]);

  async function handleUpload(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError('');
    setSuccess('');
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setError('Please choose a PDF file.');
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    if (file.size > 500 * 1024 * 1024) {
      setError('PDF is too large. Maximum file size is 500 MB.');
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    setBusy(true);
    setUploadProgress(0);
    setProgress('Uploading PDF to local disk…');
    try {
      const form = new FormData();
      form.append('pdf', file, file.name);
      const document = await uploadPdf(form, (percentage) => {
        setUploadProgress(percentage);
        setProgress(`Uploading PDF to local disk… ${percentage}%`);
      });
      setSuccess(`Uploaded “${document.name}”. Local page processing has started; it becomes usable as soon as the first searchable chunks are ready.`);
      await refresh();
    } catch (cause) {
      setError(cause.message);
    } finally {
      setBusy(false);
      setProgress('');
      setUploadProgress(null);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function handleDeleteDocument(document) {
    if (deletingDocumentId || !window.confirm(`Permanently delete "${document.name}" and its local search index?`)) return;
    setError('');
    setSuccess('');
    setDeletingDocumentId(document.id);
    setDocuments((current) => current.filter((item) => item.id !== document.id));
    if (selectedDocument === document.id) {
      setSelectedDocument('');
      setAnswer('');
      setAnswerPages([]);
    }
    if (selectedInterviewDocument === document.id) setSelectedInterviewDocument('');
    try {
      await api(`/documents/${encodeURIComponent(document.id)}`, { method: 'DELETE' });
      setSuccess(`Deleted "${document.name}" from the local library.`);
    } catch (cause) {
      setError(cause.message);
      try {
        await refresh();
      } catch (refreshError) {
        setError(`${cause.message} The library could not be refreshed: ${refreshError.message}`);
      }
    } finally {
      setDeletingDocumentId('');
    }
  }

  async function handleAsk(event) {
    event.preventDefault();
    if (!question.trim() || asking) return;
    setError('');
    setAnswer('');
    setAnswerPages([]);
    setAsking(true);
    try {
      const response = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          question: question.trim(),
          language,
          ...(selectedDocument ? { documentId: selectedDocument } : {})
        })
      });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error?.message || `Request failed (${response.status}).`);
      }
      if (!response.body) throw new Error('The local server did not start a response stream.');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      while (true) {
        const { done, value } = await reader.read();
        pending += decoder.decode(value || new Uint8Array(), { stream: !done });
        const events = pending.split('\n\n');
        pending = events.pop() || '';
        for (const block of events) {
          const eventName = block.match(/^event:\s*(.+)$/mu)?.[1];
          const dataLine = block.match(/^data:\s*(.+)$/mu)?.[1];
          if (!eventName || !dataLine) continue;
          const data = JSON.parse(dataLine);
          if (eventName === 'token') setAnswer((current) => current + data.text);
          if (eventName === 'notice') setSuccess(data.text || '');
          if (eventName === 'sources') setAnswerPages(data.pages || []);
          if (eventName === 'error') throw new Error(data.message);
        }
        if (done) break;
      }
    } catch (cause) {
      setError(cause.message);
    } finally {
      setAsking(false);
    }
  }

  async function handleStartInterview(event) {
    event.preventDefault();
    setError('');
    setInterviewBusy(true);
    setFeedback(null);
    setReport(null);
    try {
      const session = await api('/interviews', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          topic,
          difficulty,
          language,
          ...(selectedInterviewDocument ? { documentId: selectedInterviewDocument } : {})
        })
      });
      setInterview(session);
      setInterviewAnswer('');
      setSuccess(session.notice || '');
      await refresh();
    } catch (cause) {
      setError(cause.message);
    } finally {
      setInterviewBusy(false);
    }
  }

  async function handleSubmitInterviewAnswer(event) {
    event.preventDefault();
    if (!interviewAnswer.trim() || interviewBusy || voiceBusy) return;
    setError('');
    setInterviewBusy(true);
    try {
      const result = await api(`/interviews/${interview.id}/answer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          answer: interviewAnswer,
          questionIndex: interview.questionIndex
        })
      });
      setFeedback({ ...result.feedback, responseTimeMs: result.responseTimeMs });
      setSuccess(result.notice || '');
      setInterviewAnswer('');
      if (result.finished) {
        setInterview((current) => ({ ...current, status: 'completed', currentQuestion: '' }));
        setReport(await api(`/interviews/${interview.id}/report`));
      } else {
        setInterview((current) => ({
          ...current,
          questionIndex: result.nextQuestionIndex,
          currentQuestion: result.nextQuestion,
          round: result.round,
          coverageComplete: result.coverageComplete
        }));
      }
      await refresh();
    } catch (cause) {
      setError(cause.message);
    } finally {
      setInterviewBusy(false);
    }
  }

  async function handleSkipQuestion() {
    if (!interview || interviewBusy || voiceBusy) return;
    setError('');
    setInterviewBusy(true);
    try {
      const result = await api(`/interviews/${interview.id}/skip`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ questionIndex: interview.questionIndex })
      });
      setInterview((current) => ({
        ...current,
        questionIndex: result.nextQuestionIndex,
        currentQuestion: result.nextQuestion,
        round: result.round
      }));
      setInterviewAnswer('');
      setSuccess(result.notice || '');
      await refresh();
    } catch (cause) {
      setError(cause.message);
      try {
        setInterview(await api(`/interviews/${interview.id}`));
        await refresh();
      } catch (refreshCause) {
        setError(`${cause.message} Session state could not be refreshed: ${refreshCause.message}`);
      }
    } finally {
      setInterviewBusy(false);
    }
  }

  async function handleEndInterview() {
    if (!interview || interviewBusy || voiceBusy) return;
    setError('');
    setInterviewBusy(true);
    try {
      const result = await api(`/interviews/${interview.id}/end`, { method: 'POST' });
      setInterview((current) => ({ ...current, status: 'completed', currentQuestion: '' }));
      setReport(result.report);
      await refresh();
    } catch (cause) {
      setError(cause.message);
    } finally {
      setInterviewBusy(false);
    }
  }

  function handlePauseInterview() {
    setError('');
    setInterview(null);
    setInterviewAnswer('');
    setFeedback(null);
    setReport(null);
    setSuccess('Session saved. Resume it from Recent sessions whenever you are ready.');
  }

  async function openInterview(id) {
    setError('');
    try {
      const session = await api(`/interviews/${id}`);
      setInterview(session);
      setInterviewAnswer(session.pendingTurn?.answer || '');
      const lastTurn = session.turns?.at(-1);
      setFeedback(lastTurn
        ? { ...lastTurn.feedback, responseTimeMs: lastTurn.responseTimeMs }
        : null);
      setReport(session.status === 'completed' ? await api(`/interviews/${id}/report`) : null);
    } catch (cause) {
      setError(cause.message);
    }
  }

  const ollamaReady = health?.ollama === 'online'
    && health.chatModel?.available
    && health.embeddingModel?.available;
  const readyDocuments = documents.filter((document) => document.ready);

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="OMI home">
          <span className="brand-mark">O</span>
          <span>omi<span className="brand-light">/coach</span></span>
        </a>
        <div className={`connection ${ollamaReady ? 'online' : 'offline'}`}>
          <span className="status-dot" />
          {health?.ollama === 'offline' ? 'Ollama offline' : ollamaReady ? 'Local models ready' : 'Checking local models'}
        </div>
        <label className="language-choice">
          <span className="visually-hidden">Language</span>
          <select
            aria-label="Language"
            value={language}
            onChange={(event) => { void changeLanguage(event.target.value); }}
          >
            <option value="en">English</option>
            <option value="te">తెలుగు</option>
            <option value="hi">हिन्दी</option>
          </select>
        </label>
      </header>

      <div className="page">
        <section className="intro">
          <p className="eyebrow">PRIVATE BY DESIGN · RUNS LOCALLY</p>
          <h1>Practice with <span>your material.</span></h1>
          <p className="subtitle">Upload a PDF to build a private, searchable interview reference on this computer.</p>
        </section>

        {error && <div className="notice error" role="alert">{error}</div>}
        {success && <div className="notice success" role="status">{success}</div>}

        <section className="upload-card">
          <div className="card-heading">
            <div>
              <p className="eyebrow">STEP 01</p>
              <h2>Add a reference PDF</h2>
            </div>
            <span className="local-tag">Stored on this device</span>
          </div>
          <button
            className="dropzone"
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (!busy && event.dataTransfer.files[0]) {
                const transfer = new DataTransfer();
                transfer.items.add(event.dataTransfer.files[0]);
                inputRef.current.files = transfer.files;
                inputRef.current.dispatchEvent(new Event('change', { bubbles: true }));
              }
            }}
          >
            <span className="upload-icon" aria-hidden="true">↑</span>
            <strong>{busy ? progress : 'Choose a PDF or drop it here'}</strong>
            <span>PDF only · Up to 500 MB · 2,000 pages</span>
          </button>
          <input
            ref={inputRef}
            className="visually-hidden"
            type="file"
            accept="application/pdf,.pdf"
            onChange={handleUpload}
            disabled={busy}
          />
          {busy && (
            <div
              className="progress-track"
              role="progressbar"
              aria-label="PDF upload progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={uploadProgress ?? 0}
              aria-valuetext={uploadProgress === null ? progress : `${uploadProgress}% uploaded`}
            >
              <span style={{ width: `${uploadProgress ?? 0}%` }} />
            </div>
          )}
          <p className="privacy-note">
            The upload streams to local disk. Pages are processed and saved one at a time; English and Telugu OCR and embeddings run locally.
            Processing resumes after a server restart, and the PDF becomes usable as soon as its first chunks are ready.
          </p>
        </section>

        <section className="library">
          <div className="section-heading">
            <div>
              <p className="eyebrow">YOUR LIBRARY</p>
              <h2>Reference documents</h2>
            </div>
            <span className="count">{documents.length}</span>
          </div>
          {documents.length === 0 ? (
            <div className="empty-state">
              <span className="empty-icon" aria-hidden="true">▤</span>
              <p>No PDFs yet</p>
              <span>Your local documents will appear here.</span>
            </div>
          ) : (
            <ul className="document-list">
              {documents.map((document) => (
                <li className="document-row" key={document.id}>
                  <span className="file-icon">PDF</span>
                  <span className="document-name">{document.name}</span>
                  <span
                    className="document-meta"
                    title={documentProgress(document)}
                    aria-live={document.status === 'queued' || document.status === 'processing' ? 'polite' : undefined}
                  >
                    {documentProgress(document)}
                  </span>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => { void handleDeleteDocument(document); }}
                    disabled={Boolean(deletingDocumentId)}
                    aria-label={`Delete ${document.name}`}
                  >
                    {deletingDocumentId === document.id ? 'Deleting…' : 'Delete'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="qa-card">
          <div className="section-heading">
            <div>
              <p className="eyebrow">ASK YOUR MATERIAL</p>
              <h2>Get a grounded answer</h2>
            </div>
          </div>
          <form onSubmit={handleAsk}>
            <label className="field-label" htmlFor="document-choice">Answer using</label>
            <select
              id="document-choice"
              value={selectedDocument}
              onChange={(event) => setSelectedDocument(event.target.value)}
            >
              <option value="">General knowledge (no PDF)</option>
              {readyDocuments.map((document) => (
                <option key={document.id} value={document.id}>{document.name}</option>
              ))}
            </select>
            <label className="field-label" htmlFor="question">Your question</label>
            <textarea
              id="question"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Ask about a concept, skill, or detail in your PDF…"
              maxLength={2000}
              rows={3}
            />
            <button className="primary-button" type="submit" disabled={asking || !question.trim()}>
              {asking ? 'Thinking locally…' : 'Ask question'}
            </button>
          </form>
          {answer && (
            <div className="answer-panel" aria-live="polite">
              <h3>Answer</h3>
              <div className="answer-text">{answer}</div>
              {answerPages.length > 0 && (
                <p className="source-pages">PDF pages used: {answerPages.join(', ')}</p>
              )}
            </div>
          )}
        </section>

        <section className="interview-card">
          <div className="section-heading">
            <div>
              <p className="eyebrow">MOCK INTERVIEW</p>
              <h2>One question at a time</h2>
              <p className="interview-hint">Unlimited questions · End the session whenever you are ready.</p>
            </div>
          </div>

          {!interview ? (
            <form onSubmit={handleStartInterview}>
              <label className="field-label" htmlFor="topic">Interview topic</label>
              <input
                id="topic"
                value={topic}
                onChange={(event) => setTopic(event.target.value)}
                placeholder="e.g. React performance"
                maxLength={160}
                required
              />
              <label className="field-label" htmlFor="difficulty">Difficulty</label>
              <select id="difficulty" value={difficulty} onChange={(event) => setDifficulty(event.target.value)}>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
              <label className="field-label" htmlFor="interview-document">Question source</label>
              <select
                id="interview-document"
                value={selectedInterviewDocument}
                onChange={(event) => setSelectedInterviewDocument(event.target.value)}
              >
                <option value="">Use the topic only</option>
                {readyDocuments.map((document) => (
                  <option key={document.id} value={document.id}>{document.name}</option>
                ))}
              </select>
              <button className="primary-button" type="submit" disabled={interviewBusy || !topic.trim()}>
                {interviewBusy ? 'Preparing locally…' : 'Start interview'}
              </button>
            </form>
          ) : (
            <div className="session">
              <div className="session-topline">
                <span>{interview.topic} · {interview.difficulty}</span>
                {interview.status === 'active' && <span>Round {interview.round || 1} · Question {interview.questionIndex} · Unlimited</span>}
                {interview.status === 'completed' && <span>Interview complete</span>}
              </div>
              {interview.status === 'active' && (
                <>
                  <div className="interview-question">{interview.currentQuestion}</div>
                  <QuestionAudio
                    key={`${interview.questionIndex}-${interview.language || language}`}
                    text={interview.currentQuestion}
                    language={interview.language || language}
                    disabled={interviewBusy || voiceBusy}
                  />
                  {feedback && <Feedback feedback={feedback} sourcePages={interview.sourcePages} />}
                  {interview.pendingSkip ? (
                    <p className="voice-hint">This skipped question is saved. Resume the skip to continue.</p>
                  ) : (
                    <form onSubmit={handleSubmitInterviewAnswer}>
                      <label className="field-label" htmlFor="interview-answer">Your answer</label>
                      {!interview.pendingTurn && (
                        <VoiceControls
                          language={interview.language || language}
                          disabled={interviewBusy}
                          onBusyChange={setVoiceBusy}
                          onTranscript={setInterviewAnswer}
                        />
                      )}
                      <textarea
                        id="interview-answer"
                        value={interviewAnswer}
                        onChange={(event) => setInterviewAnswer(event.target.value)}
                        placeholder="Speak or type your answer…"
                        maxLength={5000}
                        rows={5}
                        readOnly={Boolean(interview.pendingTurn)}
                        required
                      />
                      <button
                        className="primary-button"
                        type="submit"
                        disabled={interviewBusy || voiceBusy || !interviewAnswer.trim()}
                      >
                        {interviewBusy ? 'Evaluating locally…' : interview.pendingTurn ? 'Resume saved answer' : 'Submit answer'}
                      </button>
                    </form>
                  )}
                  <div className="session-actions">
                    <button className="secondary-button" type="button" onClick={handlePauseInterview} disabled={interviewBusy || voiceBusy}>
                      Pause and save
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={handleSkipQuestion}
                      disabled={interviewBusy || voiceBusy || Boolean(interview.pendingTurn)}
                    >
                      {interview.pendingSkip ? 'Resume saved skip' : 'Skip question'}
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={handleEndInterview}
                      disabled={interviewBusy || voiceBusy || Boolean(interview.pendingTurn || interview.pendingSkip)}
                    >
                      End interview
                    </button>
                  </div>
                </>
              )}
              {interview.status === 'completed' && feedback && <Feedback feedback={feedback} sourcePages={interview.sourcePages} />}
              {report && <InterviewReport report={report} />}
              {interview.status === 'completed' && (
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => {
                    setInterview(null);
                    setFeedback(null);
                    setReport(null);
                    setInterviewAnswer('');
                  }}
                >
                  Start a new interview
                </button>
              )}
            </div>
          )}

          {interviews.length > 0 && (
            <div className="history">
              <p className="field-label">Recent sessions</p>
              {interviews.slice(0, 5).map((item) => (
                <button className="history-row" type="button" key={item.id} onClick={() => openInterview(item.id)}>
                  <span>{item.topic}</span>
                  <span>{item.status === 'completed'
                    ? 'Report'
                    : `${item.completedQuestions} answered · ${item.pendingAction === 'answer'
                      ? 'Resume saved answer'
                      : item.pendingAction === 'skip' ? 'Resume saved skip' : 'Resume'}`}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <footer className="footer">
          <span>OMI local coach</span>
          <span>No cloud calls · No analytics · No external assets</span>
        </footer>
      </div>
    </main>
  );
}

function Feedback({ feedback, sourcePages = [] }) {
  return (
    <div className="feedback-panel">
      <div className="score-pill">{feedback.score}<span>/10</span></div>
      <div className="feedback-columns">
        <div>
          <h3>What went well</h3>
          {feedback.good.length ? <ul>{feedback.good.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul> : <p>Keep building on your answer.</p>}
        </div>
        <div>
          <h3>Could improve</h3>
          {feedback.missing.length ? <ul>{feedback.missing.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul> : <p>No major gaps identified.</p>}
        </div>
      </div>
      <h3>Stronger example answer</h3>
      <p className="better-answer">{feedback.better_answer}</p>
      {Number.isFinite(feedback.responseTimeMs) && (
        <p className="source-pages">Local model response: {(feedback.responseTimeMs / 1000).toFixed(1)} seconds</p>
      )}
      {sourcePages.length > 0 && (
        <p className="source-pages">PDF pages used: {sourcePages.join(', ')}</p>
      )}
    </div>
  );
}

function InterviewReport({ report }) {
  return (
    <div className="report-panel">
      <p className="eyebrow">FINAL REPORT</p>
      <div className="report-score">{report.averageScore}<span>/10 average</span></div>
      <p className="report-caption">
        {report.questionCount} answered · {report.skippedQuestionCount || 0} skipped · {report.topic}
      </p>
      {Number.isFinite(report.averageResponseTimeMs) && (
        <p className="report-caption">Average local response: {(report.averageResponseTimeMs / 1000).toFixed(1)} seconds</p>
      )}
      <h3>Weak topics</h3>
      {report.weakTopics.length
        ? <ul>{report.weakTopics.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul>
        : <p>No repeated weak topics. Keep practicing to reinforce your answers.</p>}
      <h3>What to study next</h3>
      <ul>{report.whatToStudyNext.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul>
    </div>
  );
}

function VoiceControls({ language = 'en', disabled, onBusyChange, onTranscript }) {
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const intervalRef = useRef(null);
  const elapsedRef = useRef(0);
  const disposedRef = useRef(false);
  const [recording, setRecording] = useState(false);
  const [paused, setPaused] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [secondsRemaining, setSecondsRemaining] = useState(30);
  const [voiceError, setVoiceError] = useState('');

  function clearTimer() {
    if (intervalRef.current) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }

  function stopTracks() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }

  function startTimer(recorder) {
    clearTimer();
    intervalRef.current = window.setInterval(() => {
      elapsedRef.current += 1;
      const remaining = Math.max(0, 30 - elapsedRef.current);
      setSecondsRemaining(remaining);
      if (remaining === 0) {
        clearTimer();
        if (recorder.state !== 'inactive') recorder.stop();
      }
    }, 1000);
  }

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      clearTimer();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      stopTracks();
      onBusyChange(false);
    };
  }, [onBusyChange]);

  async function transcribeSegment(blob) {
    const wav = await convertAudioBlobToWav(blob);
    if (wav.size > MAX_SPEECH_SEGMENT_BYTES) {
      throw new Error('This voice segment is too large. Maximum size is 100 MB.');
    }
    const form = new FormData();
    form.append('audio', wav, 'voice-segment.wav');
    form.append('language', language);
    const response = await fetch('/api/speech/transcribe', { method: 'POST', body: form });
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error('The local transcription server returned an invalid response.');
    }
    if (!response.ok) {
      throw new Error(data.error?.message || `Transcription failed (${response.status}).`);
    }
    const transcript = typeof data.transcript === 'string' ? data.transcript.trim() : '';
    if (!transcript) throw new Error('No speech was recognized. Record again or type your answer.');
    onTranscript((current) => [current.trim(), transcript].filter(Boolean).join('\n'));
  }

  async function startRecording() {
    setVoiceError('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceError('This browser does not support local microphone recording. Type your answer instead.');
      return;
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus']
        .find((candidate) => MediaRecorder.isTypeSupported(candidate));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      streamRef.current = stream;
      recorderRef.current = recorder;
      chunksRef.current = [];
      elapsedRef.current = 0;
      setSecondsRemaining(30);
      recorder.addEventListener('dataavailable', (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      });
      recorder.addEventListener('stop', async () => {
        clearTimer();
        stopTracks();
        recorderRef.current = null;
        if (disposedRef.current) return;
        setRecording(false);
        setPaused(false);
        setTranscribing(true);
        try {
          const recorded = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
          chunksRef.current = [];
          await transcribeSegment(recorded);
        } catch (cause) {
          setVoiceError(cause.message);
        } finally {
          if (!disposedRef.current) {
            setTranscribing(false);
            onBusyChange(false);
          }
        }
      });
      recorder.start();
      setRecording(true);
      setPaused(false);
      onBusyChange(true);
      startTimer(recorder);
    } catch (cause) {
      stream?.getTracks().forEach((track) => track.stop());
      setVoiceError(`Could not access the microphone: ${cause.message}`);
      onBusyChange(false);
    }
  }

  function pauseRecording() {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'recording') return;
    recorder.pause();
    clearTimer();
    setRecording(false);
    setPaused(true);
  }

  function resumeRecording() {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'paused') return;
    recorder.resume();
    setPaused(false);
    setRecording(true);
    startTimer(recorder);
  }

  function stopRecording() {
    const recorder = recorderRef.current;
    clearTimer();
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }

  return (
    <div className="voice-controls">
      <div className="voice-buttons">
        {!recording && !paused && (
          <button className="secondary-button" type="button" onClick={startRecording} disabled={disabled || transcribing}>
            {transcribing ? 'Transcribing locally…' : 'Record voice segment'}
          </button>
        )}
        {recording && (
          <button className="secondary-button" type="button" onClick={pauseRecording}>
            Pause recording
          </button>
        )}
        {paused && (
          <button className="secondary-button" type="button" onClick={resumeRecording}>
            Resume recording
          </button>
        )}
        {(recording || paused) && (
          <button className="secondary-button" type="button" onClick={stopRecording}>
            Stop and transcribe
          </button>
        )}
        {(recording || paused) && <span className="voice-countdown">{secondsRemaining}s left in this segment</span>}
      </div>
      <p className="voice-hint">Up to 30 seconds per clip. Add more clips, edit the transcript, or type instead.</p>
      {voiceError && <p className="voice-error" role="alert">{voiceError}</p>}
    </div>
  );
}

function QuestionAudio({ text, language = 'en', disabled }) {
  const audioRef = useRef(null);
  const audioUrlRef = useRef('');
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [hasPlayed, setHasPlayed] = useState(false);
  const [speechError, setSpeechError] = useState('');

  useEffect(() => () => {
    audioRef.current?.pause();
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
  }, []);

  async function playQuestion() {
    if (loading || disabled) return;
    setSpeechError('');
    let audio = audioRef.current;
    if (audio && !audio.paused) {
      audio.pause();
      return;
    }
    if (!audio) {
      setLoading(true);
      try {
        const response = await fetch('/api/speech/synthesize', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text, language })
        });
        if (!response.ok) {
          let data;
          try {
            data = await response.json();
          } catch {
            throw new Error('The local speech service returned an invalid response.');
          }
          throw new Error(data.error?.message || `Speech synthesis failed (${response.status}).`);
        }
        const audioBlob = await response.blob();
        audioUrlRef.current = URL.createObjectURL(audioBlob);
        audio = new Audio(audioUrlRef.current);
        audio.addEventListener('play', () => {
          setPlaying(true);
          setHasPlayed(true);
        });
        audio.addEventListener('pause', () => setPlaying(false));
        audio.addEventListener('ended', () => setPlaying(false));
        audioRef.current = audio;
      } catch (cause) {
        setSpeechError(cause.message);
        setLoading(false);
        return;
      }
      setLoading(false);
    }

    if (audio.ended) audio.currentTime = 0;
    try {
      await audio.play();
    } catch (cause) {
      setSpeechError(`Could not play the local question audio: ${cause.message}`);
    }
  }

  const buttonText = loading
    ? 'Preparing local voice…'
    : playing
      ? 'Pause question audio'
      : hasPlayed
        ? (audioRef.current?.ended ? 'Repeat question' : 'Resume question audio')
        : 'Hear question';

  return (
    <div className="question-audio">
      <button className="secondary-button" type="button" onClick={playQuestion} disabled={disabled || loading}>
        {buttonText}
      </button>
      {speechError && <p className="voice-error" role="alert">{speechError}</p>}
    </div>
  );
}
