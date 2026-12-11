import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchInterviewerAudio } from '../../services/api/interviewerApi';

const MOUTH_SHAPES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'X'];
const MOUTH_IMAGE = (shape) => `/avatar/mouth_${shape}.png`;
const FULL_FRAME_POSITION = { inset: 0, width: '100%', height: '100%', objectFit: 'contain' };
const BLINK_INTERVAL_MIN = 3000;
const BLINK_INTERVAL_MAX = 6000;

export function OmiAvatar({
  imageSrc = '/avatar/head.png',
  mouthPosition = FULL_FRAME_POSITION,
  blinkPosition = FULL_FRAME_POSITION,
  blinkOverlaySrc = '/avatar/blink.png',
  speechQueue = [],
  playbackGeneration = 0,
  onSpeechComplete,
  onSpeakingChange,
  onAudioError,
  onLevel,
}) {
  const [mouthShape, setMouthShape] = useState('X');
  const [blinking, setBlinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const queueRef = useRef(speechQueue);
  const generationRef = useRef(playbackGeneration);
  const processedRef = useRef(new Set());
  const processingRef = useRef(false);
  const activeAudioRef = useRef(null);
  const abortRef = useRef(null);
  const animationRef = useRef(0);
  const contextRef = useRef(null);
  const callbacksRef = useRef({});
  callbacksRef.current = { onSpeechComplete, onSpeakingChange, onAudioError, onLevel };
  queueRef.current = speechQueue;

  const finishSegment = useCallback((audio, source, analyser, context, objectUrl, failed) => {
    if (animationRef.current) cancelAnimationFrame(animationRef.current);
    animationRef.current = 0;
    audio.onended = null;
    audio.onpause = null;
    audio.onerror = null;
    if (source) source.disconnect();
    if (analyser) analyser.disconnect();
    if (context && context.state !== 'closed') void context.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    if (activeAudioRef.current === audio) activeAudioRef.current = null;
    if (contextRef.current === context) contextRef.current = null;
    setSpeaking(false);
    setMouthShape('X');
    callbacksRef.current.onSpeakingChange?.(false);
    callbacksRef.current.onLevel?.(0);
    if (failed) callbacksRef.current.onAudioError?.(failed);
  }, []);

  const playSegment = useCallback(async (segment, generation) => {
    const controller = new AbortController();
    abortRef.current = controller;
    let objectUrl = '';
    let audio;
    let source;
    let analyser;
    let context;
    try {
      const blob = await fetchInterviewerAudio(segment.audioUrl, controller.signal);
      if (generationRef.current !== generation) return;
      objectUrl = URL.createObjectURL(blob);
      audio = new Audio(objectUrl);
      audio.preload = 'auto';
      activeAudioRef.current = audio;
      let failed;
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        finishSegment(audio, source, analyser, context, objectUrl, error);
        callbacksRef.current.onSpeechComplete?.(segment.audioUrl);
        if (abortRef.current === controller) abortRef.current = null;
        resolvePlayback();
      };
      let resolvePlayback;
      const playbackFinished = new Promise((resolve) => { resolvePlayback = resolve; });

      try {
        const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
        if (AudioContextConstructor) {
          context = new AudioContextConstructor();
          source = context.createMediaElementSource(audio);
          analyser = context.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          analyser.connect(context.destination);
          contextRef.current = context;
          await context.resume();
        }
      } catch {
        analyser = null;
        source = null;
        context = null;
      }

      const cues = Array.isArray(segment.mouthCues) ? segment.mouthCues : [];
      const samples = analyser ? new Uint8Array(analyser.fftSize) : null;
      const animate = () => {
        if (generationRef.current !== generation || activeAudioRef.current !== audio) return;
        let shape = 'X';
        if (cues.length) {
          const cue = cues.find((item) => audio.currentTime >= item.start && audio.currentTime < item.end);
          if (cue && MOUTH_SHAPES.includes(cue.value)) shape = cue.value;
        } else if (analyser && samples) {
          analyser.getByteTimeDomainData(samples);
          const rms = Math.sqrt(samples.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / samples.length);
          shape = rms < 0.025 ? 'X' : rms < 0.08 ? 'B' : rms < 0.16 ? 'C' : 'D';
          callbacksRef.current.onLevel?.(Math.min(1, rms * 4));
        }
        setMouthShape(shape);
        animationRef.current = requestAnimationFrame(animate);
      };

      audio.onended = () => finish();
      audio.onpause = () => {
        if (!audio.ended && audio.currentTime < audio.duration) finish();
      };
      audio.onerror = () => finish(new Error('The local speech audio could not be played.'));
      audio.onplay = () => {
        if (segment.timingRequestId) {
          const elapsed = Number.isFinite(segment.timingStartedAt)
            ? ` +${Date.now() - segment.timingStartedAt}ms`
            : '';
          console.info(`[ask-omi-timing] request=${segment.timingRequestId} audio playback started sentence=${segment.sentenceNumber}${elapsed}`);
        }
        setSpeaking(true);
        callbacksRef.current.onSpeakingChange?.(true);
      };
      animationRef.current = requestAnimationFrame(animate);
      try {
        await audio.play();
      } catch (error) {
        failed = error;
        finish(new Error(`The local speech audio could not start: ${error.message}`));
      }
      if (failed) return;
      await playbackFinished;
    } catch (error) {
      if (error.name !== 'AbortError') callbacksRef.current.onAudioError?.(error);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (activeAudioRef.current === audio) activeAudioRef.current = null;
      if (abortRef.current === controller) abortRef.current = null;
      setSpeaking(false);
      setMouthShape('X');
      callbacksRef.current.onSpeakingChange?.(false);
      callbacksRef.current.onSpeechComplete?.(segment.audioUrl);
    }
  }, [finishSegment]);

  const pumpQueue = useCallback(async (generation) => {
    if (processingRef.current) return;
    processingRef.current = true;
    try {
      while (generationRef.current === generation) {
        const next = queueRef.current.find((item) => item?.audioUrl && !processedRef.current.has(item.audioUrl));
        if (!next) break;
        processedRef.current.add(next.audioUrl);
        await playSegment(next, generation);
      }
    } finally {
      processingRef.current = false;
      if (generationRef.current !== generation) {
        queueMicrotask(() => { void pumpQueue(generationRef.current); });
      }
    }
  }, [playSegment]);

  useEffect(() => {
    void pumpQueue(generationRef.current);
  }, [pumpQueue, speechQueue]);

  useEffect(() => {
    generationRef.current = playbackGeneration;
    processedRef.current.clear();
    abortRef.current?.abort();
    const audio = activeAudioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    setSpeaking(false);
    setMouthShape('X');
    callbacksRef.current.onSpeakingChange?.(false);
    void pumpQueue(playbackGeneration);
  }, [playbackGeneration, pumpQueue]);

  useEffect(() => {
    [imageSrc, ...MOUTH_SHAPES.map(MOUTH_IMAGE), blinkOverlaySrc].forEach((src) => {
      const image = new Image();
      image.src = src;
    });
  }, [blinkOverlaySrc, imageSrc]);

  useEffect(() => {
    if (speaking) {
      setBlinking(false);
      return undefined;
    }
    let timer;
    let closeTimer;
    const scheduleBlink = () => {
      const delay = BLINK_INTERVAL_MIN + Math.random() * (BLINK_INTERVAL_MAX - BLINK_INTERVAL_MIN);
      timer = window.setTimeout(() => {
        setBlinking(true);
        closeTimer = window.setTimeout(() => {
          setBlinking(false);
          scheduleBlink();
        }, 130);
      }, delay);
    };
    scheduleBlink();
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(closeTimer);
    };
  }, [speaking]);

  useEffect(() => () => {
    abortRef.current?.abort();
    const audio = activeAudioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    if (animationRef.current) cancelAnimationFrame(animationRef.current);
    if (contextRef.current && contextRef.current.state !== 'closed') void contextRef.current.close();
  }, []);

  return (
    <div className="omi-avatar-canvas" data-speaking={speaking ? 'true' : 'false'}>
      <div className="omi-avatar-art">
        <img
          className="omi-avatar-base"
          src={imageSrc}
          alt=""
          draggable="false"
          style={FULL_FRAME_POSITION}
        />
        <img
          className="omi-avatar-mouth"
          src={MOUTH_IMAGE(mouthShape)}
          alt=""
          aria-hidden="true"
          draggable="false"
          style={{ ...FULL_FRAME_POSITION, ...mouthPosition }}
        />
        <img
          className="omi-avatar-blink"
          src={blinkOverlaySrc}
          alt=""
          aria-hidden="true"
          draggable="false"
          style={{ ...FULL_FRAME_POSITION, ...blinkPosition, visibility: blinking ? 'visible' : 'hidden' }}
        />
      </div>
    </div>
  );
}
