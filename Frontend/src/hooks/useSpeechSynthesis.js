import { useCallback, useEffect, useRef, useState } from 'react';
import { synthesizeLocalSpeech } from '../services/localSpeechApi';
import { supportsSpeechSynthesis } from '../utils/speechCapabilities';

export function useSpeechSynthesis({ language = 'en', rate = 1 } = {}) {
  const audioRef = useRef(null);
  const objectUrlRef = useRef(null);
  const controllerRef = useRef(null);
  const settleRef = useRef(null);
  const playbackIdRef = useRef(0);
  const audioContextRef = useRef(null);
  const analyserRef = useRef(null);
  const analyserFrameRef = useRef(null);
  const [speaking, setSpeaking] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [amplitudeAvailable, setAmplitudeAvailable] = useState(false);
  const [error, setError] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const supported = supportsSpeechSynthesis();
  const voiceAvailable = supported && ['en', 'te', 'hi'].includes(language);

  const stopAudioMonitor = useCallback(() => {
    if (analyserFrameRef.current !== null) cancelAnimationFrame(analyserFrameRef.current);
    analyserFrameRef.current = null;
    analyserRef.current = null;
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context && context.state !== 'closed') {
      void context.close().catch((closeError) => {
        console.warn('Could not close the local speech audio context:', closeError);
      });
    }
    setAudioLevel(0);
    setAmplitudeAvailable(false);
  }, []);

  const monitorAudio = useCallback(async (audio) => {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) return;
    let context;
    let source;
    try {
      context = new AudioContextConstructor();
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      source = context.createMediaElementSource(audio);
      source.connect(analyser);
      analyser.connect(context.destination);
      audioContextRef.current = context;
      analyserRef.current = analyser;
      if (context.state === 'suspended') await context.resume();
      setAmplitudeAvailable(true);

      const samples = new Uint8Array(analyser.fftSize);
      const sampleAudio = () => {
        if (analyserRef.current !== analyser) return;
        analyser.getByteTimeDomainData(samples);
        let total = 0;
        for (const sample of samples) {
          const normalized = (sample - 128) / 128;
          total += normalized * normalized;
        }
        setAudioLevel(Math.min(1, Math.sqrt(total / samples.length) * 3));
        analyserFrameRef.current = requestAnimationFrame(sampleAudio);
      };
      analyserFrameRef.current = requestAnimationFrame(sampleAudio);
    } catch (monitorError) {
      if (source && context) {
        try {
          source.disconnect();
          source.connect(context.destination);
        } catch {
          setErrorMessage(monitorError.message || 'Audio-level animation is unavailable for local speech.');
        }
      }
      setAmplitudeAvailable(false);
      if (context && context.state !== 'closed') {
        void context.close().catch((closeError) => {
          console.warn('Could not close the local speech audio context:', closeError);
        });
      }
    }
  }, []);

  const cancel = useCallback(() => {
    playbackIdRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
    }
    audioRef.current = null;
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    objectUrlRef.current = null;
    settleRef.current?.(false);
    settleRef.current = null;
    setSpeaking(false);
    setPreparing(false);
    stopAudioMonitor();
  }, [stopAudioMonitor]);

  const speak = useCallback(async (text) => {
    cancel();
    setError(null);
    setErrorMessage('');
    if (!supported) {
      setError('synthesisUnsupported');
      setErrorMessage('This browser cannot play local speech audio.');
      return false;
    }
    if (!voiceAvailable) {
      setError('voiceUnavailable');
      setErrorMessage('A local Piper voice is not installed for the selected language. Use text mode or install its voice.');
      return false;
    }

    const playbackId = playbackIdRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    setPreparing(true);
    try {
      const audioBlob = await synthesizeLocalSpeech(String(text || ''), controller.signal, language);
      if (playbackId !== playbackIdRef.current) return false;
      const objectUrl = URL.createObjectURL(audioBlob);
      objectUrlRef.current = objectUrl;
      const audio = new Audio(objectUrl);
      audio.playbackRate = Math.min(1.5, Math.max(0.7, Number(rate) || 1));
      audioRef.current = audio;
      await monitorAudio(audio);
      const completion = new Promise((resolve) => {
        settleRef.current = resolve;
        audio.onended = () => {
          if (playbackId !== playbackIdRef.current) return;
          URL.revokeObjectURL(objectUrl);
          objectUrlRef.current = null;
          audioRef.current = null;
          settleRef.current = null;
          setSpeaking(false);
          setPreparing(false);
          stopAudioMonitor();
          resolve(true);
        };
        audio.onerror = () => {
          if (playbackId !== playbackIdRef.current) return;
          URL.revokeObjectURL(objectUrl);
          objectUrlRef.current = null;
          audioRef.current = null;
          settleRef.current = null;
          setSpeaking(false);
          setPreparing(false);
          stopAudioMonitor();
          setError('synthesis');
          setErrorMessage('The local speech audio could not be played.');
          resolve(false);
        };
      });
      await audio.play();
      setPreparing(false);
      setSpeaking(true);
      return completion;
    } catch (synthesisError) {
      if (playbackId !== playbackIdRef.current) return false;
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
      audioRef.current = null;
      settleRef.current?.(false);
      settleRef.current = null;
      setSpeaking(false);
      setPreparing(false);
      stopAudioMonitor();
      setError('synthesis');
      setErrorMessage(synthesisError.message || 'Local Piper speech synthesis failed.');
      return false;
    }
  }, [cancel, language, monitorAudio, rate, stopAudioMonitor, supported, voiceAvailable]);

  const pause = useCallback(() => audioRef.current?.pause(), []);
  const resume = useCallback(() => {
    if (audioRef.current?.paused) void audioRef.current.play().catch((resumeError) => {
      setError('synthesis');
      setErrorMessage(resumeError.message || 'Could not resume local speech playback.');
    });
  }, []);

  useEffect(() => () => {
    playbackIdRef.current += 1;
    controllerRef.current?.abort();
    audioRef.current?.pause();
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    settleRef.current?.(false);
    stopAudioMonitor();
  }, [stopAudioMonitor]);

  return {
    supported,
    speaking,
    preparing,
    audioLevel,
    amplitudeAvailable,
    error,
    errorMessage,
    voiceAvailable,
    speak,
    cancel,
    pause,
    resume,
  };
}
