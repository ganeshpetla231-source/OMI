import { useCallback, useEffect, useRef, useState } from 'react';
import { transcribeRecordedAudio } from '../services/localSpeechApi';
import { calculateVoiceMetrics } from '../utils/voiceMetrics';
import { supportsSpeechRecognition } from '../utils/speechCapabilities';

const SEGMENT_DURATION_MS = 30_000;

const SPEECH_ERRORS = {
  'not-allowed': 'notAllowed',
  'service-not-allowed': 'notAllowed',
  'no-speech': 'noSpeech',
  'audio-capture': 'audioCapture',
  'language-not-supported': 'languageNotSupported',
  aborted: 'aborted',
};

function elapsedDuration(totalMilliseconds, segmentStartedAt, now) {
  const currentSegment = segmentStartedAt ? Math.max(0, now - segmentStartedAt) : 0;
  return (totalMilliseconds + currentSegment) / 1000;
}

function stopTracks(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}

export function mapSpeechRecognitionError(error) {
  return SPEECH_ERRORS[error] || 'unknown';
}

export function useSpeechRecognition({
  sessionKey = '',
  initialTranscript = '',
  initialMetrics = null,
} = {}) {
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const shouldListenRef = useRef(false);
  const captureIdRef = useRef(0);
  const stopResolveRef = useRef(null);
  const segmentTimerRef = useRef(null);
  const transcriptionQueueRef = useRef(Promise.resolve());
  const pendingTranscriptionsRef = useRef(0);
  const finalTranscriptRef = useRef('');
  const transcriptRef = useRef('');
  const startedAtRef = useRef(null);
  const segmentStartedAtRef = useRef(null);
  const totalDurationMsRef = useRef(0);
  const timestampsRef = useRef([]);
  const initialTranscriptRef = useRef(initialTranscript);
  const initialMetricsRef = useRef(initialMetrics);
  const [transcript, setTranscriptState] = useState(initialTranscript);
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [voiceMetrics, setVoiceMetrics] = useState(null);
  const supported = supportsSpeechRecognition();

  initialTranscriptRef.current = initialTranscript;
  initialMetricsRef.current = initialMetrics;

  const refreshMetrics = useCallback((at = Date.now()) => {
    const duration = elapsedDuration(totalDurationMsRef.current, segmentStartedAtRef.current, at);
    const metrics = calculateVoiceMetrics(transcriptRef.current, {
      startedAt: startedAtRef.current ? new Date(startedAtRef.current).toISOString() : null,
      endedAt: new Date(at).toISOString(),
      timestamps: timestampsRef.current,
      speakingDurationSeconds: duration,
    });
    setVoiceMetrics(metrics);
    return metrics;
  }, []);

  const enqueueTranscription = useCallback((blob, captureId) => {
    if (!blob.size) return Promise.resolve();
    pendingTranscriptionsRef.current += 1;
    setTranscribing(true);
    const task = transcriptionQueueRef.current.then(async () => {
      const phrase = await transcribeRecordedAudio(blob);
      if (captureId !== captureIdRef.current || !phrase) return;
      finalTranscriptRef.current = `${finalTranscriptRef.current} ${phrase}`.trim();
      transcriptRef.current = finalTranscriptRef.current;
      timestampsRef.current.push(Date.now());
      setTranscriptState(finalTranscriptRef.current);
      setError(null);
      setErrorMessage('');
      refreshMetrics();
    }).catch((transcriptionError) => {
      if (captureId !== captureIdRef.current) return;
      setError('transcription');
      setErrorMessage(transcriptionError.message || 'Local speech transcription failed.');
    }).finally(() => {
      pendingTranscriptionsRef.current = Math.max(0, pendingTranscriptionsRef.current - 1);
      setTranscribing(pendingTranscriptionsRef.current > 0);
    });
    transcriptionQueueRef.current = task;
    return task;
  }, [refreshMetrics]);

  const startSegment = useCallback((stream, captureId) => {
    const Recorder = globalThis.MediaRecorder;
    const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
      .find((type) => Recorder.isTypeSupported?.(type));
    const recorder = new Recorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    recorderRef.current = recorder;
    recorder.ondataavailable = (event) => {
      if (event.data?.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      if (segmentTimerRef.current) window.clearTimeout(segmentTimerRef.current);
      segmentTimerRef.current = null;
      if (segmentStartedAtRef.current) {
        totalDurationMsRef.current += Math.max(0, Date.now() - segmentStartedAtRef.current);
        segmentStartedAtRef.current = null;
      }
      const audio = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
      void enqueueTranscription(audio, captureId);
      if (shouldListenRef.current && captureId === captureIdRef.current) {
        try {
          startSegment(stream, captureId);
        } catch (startError) {
          shouldListenRef.current = false;
          setListening(false);
          setError('audioCapture');
          setErrorMessage(startError.message || 'Could not continue microphone recording.');
          stopTracks(stream);
          streamRef.current = null;
        }
      } else {
        recorderRef.current = null;
        stopResolveRef.current?.();
        stopResolveRef.current = null;
      }
      refreshMetrics();
    };
    recorder.onerror = (event) => {
      shouldListenRef.current = false;
      setListening(false);
      setError('audioCapture');
      setErrorMessage(event.error?.message || 'Microphone recording failed.');
    };
    recorder.start();
    segmentStartedAtRef.current = Date.now();
    segmentTimerRef.current = window.setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    }, SEGMENT_DURATION_MS);
  }, [enqueueTranscription, refreshMetrics]);

  const setTranscript = useCallback((value, metrics = null) => {
    const text = String(value || '');
    finalTranscriptRef.current = text;
    transcriptRef.current = text;
    setTranscriptState(text);
    if (metrics) {
      startedAtRef.current = Number.isFinite(Date.parse(metrics.startedAt)) ? Date.parse(metrics.startedAt) : null;
      segmentStartedAtRef.current = null;
      totalDurationMsRef.current = Math.max(0, Number(metrics.speakingDurationSeconds) || 0) * 1000;
      timestampsRef.current = Array.isArray(metrics.speechTimestamps) ? [...metrics.speechTimestamps] : [];
      setVoiceMetrics(metrics);
    } else {
      refreshMetrics();
    }
  }, [refreshMetrics]);

  const start = useCallback(async () => {
    if (!supported) {
      setError('unsupported');
      setErrorMessage('This browser does not support local microphone recording.');
      return false;
    }

    setError(null);
    setErrorMessage('');
    shouldListenRef.current = true;
    captureIdRef.current += 1;
    const captureId = captureIdRef.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!shouldListenRef.current || captureId !== captureIdRef.current) {
        stopTracks(stream);
        return false;
      }
      streamRef.current = stream;
      startedAtRef.current ||= Date.now();
      startSegment(stream, captureId);
      setListening(true);
      return true;
    } catch (startError) {
      shouldListenRef.current = false;
      setListening(false);
      const errorKey = startError?.name === 'NotAllowedError' || startError?.name === 'SecurityError'
        ? 'notAllowed'
        : startError?.name === 'NotFoundError' || startError?.name === 'DevicesNotFoundError'
          ? 'audioCapture'
          : mapSpeechRecognitionError(startError?.name);
      setError(errorKey);
      setErrorMessage(startError.message || 'Could not access the microphone.');
      return false;
    }
  }, [startSegment, supported]);

  const stop = useCallback(async () => {
    shouldListenRef.current = false;
    if (segmentTimerRef.current) window.clearTimeout(segmentTimerRef.current);
    segmentTimerRef.current = null;
    const recorder = recorderRef.current;
    if (recorder?.state === 'recording') {
      await new Promise((resolve) => {
        stopResolveRef.current = resolve;
        try {
          recorder.stop();
        } catch (stopError) {
          stopResolveRef.current = null;
          setError('audioCapture');
          setErrorMessage(stopError.message || 'Could not finish microphone recording.');
          resolve();
        }
      });
    }
    stopTracks(streamRef.current);
    streamRef.current = null;
    setListening(false);
    await transcriptionQueueRef.current;
    const metrics = refreshMetrics();
    return { transcript: transcriptRef.current, voiceMetrics: metrics };
  }, [refreshMetrics]);

  const reset = useCallback(() => {
    shouldListenRef.current = false;
    captureIdRef.current += 1;
    if (segmentTimerRef.current) window.clearTimeout(segmentTimerRef.current);
    segmentTimerRef.current = null;
    try {
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
    } catch (resetError) {
      setError('audioCapture');
      setErrorMessage(resetError.message || 'Could not stop microphone recording.');
    }
    stopTracks(streamRef.current);
    streamRef.current = null;
    recorderRef.current = null;
    segmentStartedAtRef.current = null;
    startedAtRef.current = null;
    totalDurationMsRef.current = 0;
    timestampsRef.current = [];
    finalTranscriptRef.current = '';
    transcriptRef.current = '';
    setTranscriptState('');
    setListening(false);
    setError(null);
    setErrorMessage('');
    setVoiceMetrics(null);
  }, []);

  useEffect(() => {
    return () => {
      shouldListenRef.current = false;
      captureIdRef.current += 1;
      if (segmentTimerRef.current) window.clearTimeout(segmentTimerRef.current);
      stopTracks(streamRef.current);
      try {
        if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
      } catch {
        recorderRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    shouldListenRef.current = false;
    captureIdRef.current += 1;
    if (segmentTimerRef.current) window.clearTimeout(segmentTimerRef.current);
    stopTracks(streamRef.current);
    try {
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
    } catch {
      recorderRef.current = null;
    }
    streamRef.current = null;
    recorderRef.current = null;
    segmentStartedAtRef.current = null;
    startedAtRef.current = null;
    totalDurationMsRef.current = 0;
    timestampsRef.current = [];
    finalTranscriptRef.current = initialTranscriptRef.current || '';
    transcriptRef.current = finalTranscriptRef.current;
    setTranscriptState(finalTranscriptRef.current);
    setListening(false);
    setError(null);
    setErrorMessage('');
    const restoredMetrics = initialMetricsRef.current;
    if (restoredMetrics) {
      startedAtRef.current = Number.isFinite(Date.parse(restoredMetrics.startedAt)) ? Date.parse(restoredMetrics.startedAt) : null;
      totalDurationMsRef.current = Math.max(0, Number(restoredMetrics.speakingDurationSeconds) || 0) * 1000;
      timestampsRef.current = Array.isArray(restoredMetrics.speechTimestamps) ? [...restoredMetrics.speechTimestamps] : [];
      setVoiceMetrics(restoredMetrics);
    } else {
      setVoiceMetrics(null);
    }
  }, [sessionKey]);

  return {
    supported,
    listening,
    transcribing,
    transcript,
    error,
    errorMessage,
    voiceMetrics,
    start,
    stop,
    reset,
    setTranscript,
  };
}
