import { useCallback, useEffect, useRef, useState } from 'react';
import { transcribeRecordedAudio } from '../services/localSpeechApi';
import { calculateVoiceMetrics } from '../utils/voiceMetrics';
import { encodePcmToWav } from '../utils/recordedAudio';
import { supportsSpeechRecognition } from '../utils/speechCapabilities';

const SEGMENT_DURATION_MS = 30_000;
const AUTO_STOP_SILENCE_MS = 1_500;
const VOICE_ACTIVITY_RMS_THRESHOLD = 0.012;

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

function disconnectNode(node) {
  try {
    node?.disconnect();
  } catch (error) {
    console.warn('Could not disconnect an audio capture node:', error);
  }
}

export function mapSpeechRecognitionError(error) {
  return SPEECH_ERRORS[error] || 'unknown';
}

export function useSpeechRecognition({
  language = 'auto',
  prompt = '',
  sessionKey = '',
  initialTranscript = '',
  initialMetrics = null,
  autoStopOnSilence = false,
  onAutoStop,
} = {}) {
  const streamRef = useRef(null);
  const audioContextRef = useRef(null);
  const sourceRef = useRef(null);
  const processorRef = useRef(null);
  const silentGainRef = useRef(null);
  const pcmChunksRef = useRef([]);
  const sampleRateRef = useRef(0);
  const shouldListenRef = useRef(false);
  const captureIdRef = useRef(0);
  const finishSegmentRef = useRef(null);
  const stopRef = useRef(null);
  const onAutoStopRef = useRef(onAutoStop);
  const autoStopTimerRef = useRef(null);
  const hasVoiceActivityRef = useRef(false);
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
  onAutoStopRef.current = onAutoStop;

  const clearAutoStopTimer = useCallback(() => {
    if (autoStopTimerRef.current) window.clearTimeout(autoStopTimerRef.current);
    autoStopTimerRef.current = null;
  }, []);

  const cleanupAudioNodes = useCallback(() => {
    if (processorRef.current) processorRef.current.onaudioprocess = null;
    disconnectNode(processorRef.current);
    disconnectNode(sourceRef.current);
    disconnectNode(silentGainRef.current);
    processorRef.current = null;
    sourceRef.current = null;
    silentGainRef.current = null;
    const context = audioContextRef.current;
    audioContextRef.current = null;
    sampleRateRef.current = 0;
    if (context && context.state !== 'closed') {
      void context.close().catch((closeError) => {
        console.warn('Could not close the audio capture context:', closeError);
      });
    }
  }, []);

  const cancelCapture = useCallback(() => {
    shouldListenRef.current = false;
    hasVoiceActivityRef.current = false;
    captureIdRef.current += 1;
    if (segmentTimerRef.current) window.clearTimeout(segmentTimerRef.current);
    segmentTimerRef.current = null;
    clearAutoStopTimer();
    segmentStartedAtRef.current = null;
    pcmChunksRef.current = [];
    stopTracks(streamRef.current);
    streamRef.current = null;
    cleanupAudioNodes();
  }, [cleanupAudioNodes, clearAutoStopTimer]);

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
      const phrase = await transcribeRecordedAudio(blob, { language, prompt });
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
  }, [language, prompt, refreshMetrics]);

  const startSegment = useCallback((captureId) => {
    if (captureId !== captureIdRef.current || !shouldListenRef.current) return;
    pcmChunksRef.current = [];
    segmentStartedAtRef.current = Date.now();
    segmentTimerRef.current = window.setTimeout(() => {
      finishSegmentRef.current?.(captureId);
    }, SEGMENT_DURATION_MS);
  }, []);

  const finishSegment = useCallback((captureId) => {
    const segmentStartedAt = segmentStartedAtRef.current;
    if (captureId !== captureIdRef.current || segmentStartedAt === null) return;
    if (segmentTimerRef.current) window.clearTimeout(segmentTimerRef.current);
    segmentTimerRef.current = null;
    totalDurationMsRef.current += Math.max(0, Date.now() - segmentStartedAt);
    segmentStartedAtRef.current = null;

    const chunks = pcmChunksRef.current;
    pcmChunksRef.current = [];
    const sampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
    if (sampleCount) {
      const samples = new Float32Array(sampleCount);
      let offset = 0;
      for (const chunk of chunks) {
        samples.set(chunk, offset);
        offset += chunk.length;
      }
      try {
        void enqueueTranscription(encodePcmToWav(samples, sampleRateRef.current), captureId);
      } catch (recordingError) {
        setError('transcription');
        setErrorMessage(recordingError.message || 'Could not prepare microphone audio for transcription.');
      }
    } else {
      setError('transcription');
      setErrorMessage('No audio was captured. Speak for a moment and try again.');
    }

    if (shouldListenRef.current && captureId === captureIdRef.current) {
      startSegment(captureId);
    }
    refreshMetrics();
  }, [enqueueTranscription, refreshMetrics, startSegment]);

  finishSegmentRef.current = finishSegment;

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
    hasVoiceActivityRef.current = false;
    clearAutoStopTimer();
    const captureId = captureIdRef.current;
    let stream = null;
    try {
      const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
      const context = new AudioContextConstructor();
      audioContextRef.current = context;
      if (context.state === 'suspended') await context.resume();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: { ideal: true },
          noiseSuppression: { ideal: true },
          autoGainControl: { ideal: true },
        },
      });
      if (!shouldListenRef.current || captureId !== captureIdRef.current) {
        stopTracks(stream);
        cleanupAudioNodes();
        return false;
      }

      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(4096, 1, 1);
      const silentGain = context.createGain();
      silentGain.gain.value = 0;
      processor.onaudioprocess = (event) => {
        if (!shouldListenRef.current || captureId !== captureIdRef.current || segmentStartedAtRef.current === null) return;
        const input = event.inputBuffer.getChannelData(0);
        if (input.length) {
          pcmChunksRef.current.push(new Float32Array(input));
          if (autoStopOnSilence) {
            let squaredTotal = 0;
            for (const sample of input) squaredTotal += sample * sample;
            const rms = Math.sqrt(squaredTotal / input.length);
            if (rms >= VOICE_ACTIVITY_RMS_THRESHOLD) {
              hasVoiceActivityRef.current = true;
              clearAutoStopTimer();
            } else if (hasVoiceActivityRef.current && !autoStopTimerRef.current) {
              autoStopTimerRef.current = window.setTimeout(async () => {
                autoStopTimerRef.current = null;
                if (!shouldListenRef.current) return;
                const result = await stopRef.current?.();
                if (result) onAutoStopRef.current?.(result);
              }, AUTO_STOP_SILENCE_MS);
            }
          }
        }
        event.outputBuffer.getChannelData(0).fill(0);
      };
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(context.destination);
      sourceRef.current = source;
      processorRef.current = processor;
      silentGainRef.current = silentGain;
      streamRef.current = stream;
      sampleRateRef.current = context.sampleRate;
      startedAtRef.current ||= Date.now();
      startSegment(captureId);
      setListening(true);
      return true;
    } catch (startError) {
      shouldListenRef.current = false;
      setListening(false);
      stopTracks(stream);
      streamRef.current = null;
      cleanupAudioNodes();
      const errorKey = startError?.name === 'NotAllowedError' || startError?.name === 'SecurityError'
        ? 'notAllowed'
        : startError?.name === 'NotFoundError' || startError?.name === 'DevicesNotFoundError'
          ? 'audioCapture'
          : mapSpeechRecognitionError(startError?.name);
      setError(errorKey);
      setErrorMessage(startError.message || 'Could not access the microphone.');
      return false;
    }
  }, [autoStopOnSilence, clearAutoStopTimer, cleanupAudioNodes, startSegment, supported]);

  const stop = useCallback(async () => {
    shouldListenRef.current = false;
    if (segmentTimerRef.current) window.clearTimeout(segmentTimerRef.current);
    segmentTimerRef.current = null;
    clearAutoStopTimer();
    const captureId = captureIdRef.current;
    finishSegment(captureId);
    stopTracks(streamRef.current);
    streamRef.current = null;
    cleanupAudioNodes();
    setListening(false);
    await transcriptionQueueRef.current;
    const metrics = refreshMetrics();
    return { transcript: transcriptRef.current, voiceMetrics: metrics };
  }, [cleanupAudioNodes, clearAutoStopTimer, finishSegment, refreshMetrics]);

  stopRef.current = stop;

  const reset = useCallback(() => {
    cancelCapture();
    startedAtRef.current = null;
    totalDurationMsRef.current = 0;
    timestampsRef.current = [];
    hasVoiceActivityRef.current = false;
    finalTranscriptRef.current = '';
    transcriptRef.current = '';
    setTranscriptState('');
    setListening(false);
    setError(null);
    setErrorMessage('');
    setVoiceMetrics(null);
  }, [cancelCapture]);

  useEffect(() => {
    return () => {
      cancelCapture();
    };
  }, [cancelCapture]);

  useEffect(() => {
    cancelCapture();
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
  }, [cancelCapture, sessionKey]);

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
