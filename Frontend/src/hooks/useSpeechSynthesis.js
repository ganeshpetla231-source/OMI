import { useCallback, useEffect, useRef, useState } from 'react';
import { synthesizeLocalSpeech } from '../services/localSpeechApi';
import { supportsSpeechSynthesis } from '../utils/speechCapabilities';

export function useSpeechSynthesis({ language = 'en', rate = 1 } = {}) {
  const audioRef = useRef(null);
  const objectUrlRef = useRef(null);
  const controllerRef = useRef(null);
  const settleRef = useRef(null);
  const playbackIdRef = useRef(0);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const supported = supportsSpeechSynthesis();
  const voiceAvailable = supported && language === 'en';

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
  }, []);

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
      setErrorMessage('The installed local Piper voice is English only. Choose English or use text mode.');
      return false;
    }

    const playbackId = playbackIdRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    setSpeaking(true);
    try {
      const audioBlob = await synthesizeLocalSpeech(String(text || ''), controller.signal);
      if (playbackId !== playbackIdRef.current) return false;
      const objectUrl = URL.createObjectURL(audioBlob);
      objectUrlRef.current = objectUrl;
      const audio = new Audio(objectUrl);
      audio.playbackRate = Math.min(1.5, Math.max(0.7, Number(rate) || 1));
      audioRef.current = audio;
      const completion = new Promise((resolve) => {
        settleRef.current = resolve;
        audio.onended = () => {
          if (playbackId !== playbackIdRef.current) return;
          URL.revokeObjectURL(objectUrl);
          objectUrlRef.current = null;
          audioRef.current = null;
          settleRef.current = null;
          setSpeaking(false);
          resolve(true);
        };
        audio.onerror = () => {
          if (playbackId !== playbackIdRef.current) return;
          URL.revokeObjectURL(objectUrl);
          objectUrlRef.current = null;
          audioRef.current = null;
          settleRef.current = null;
          setSpeaking(false);
          setError('synthesis');
          setErrorMessage('The local speech audio could not be played.');
          resolve(false);
        };
      });
      await audio.play();
      return completion;
    } catch (synthesisError) {
      if (playbackId !== playbackIdRef.current) return false;
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
      audioRef.current = null;
      settleRef.current?.(false);
      settleRef.current = null;
      setSpeaking(false);
      setError('synthesis');
      setErrorMessage(synthesisError.message || 'Local Piper speech synthesis failed.');
      return false;
    }
  }, [cancel, rate, supported, voiceAvailable]);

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
  }, []);

  return {
    supported,
    speaking,
    error,
    errorMessage,
    voiceAvailable,
    speak,
    cancel,
    pause,
    resume,
  };
}
