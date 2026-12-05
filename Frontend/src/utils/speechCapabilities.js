export function supportsSpeechRecognition(scope = globalThis) {
  return Boolean(
    scope.MediaRecorder
    && typeof scope.navigator?.mediaDevices?.getUserMedia === 'function'
    && (scope.AudioContext || scope.webkitAudioContext),
  );
}

export function supportsSpeechSynthesis(scope = globalThis) {
  return Boolean(scope.Audio && typeof scope.URL?.createObjectURL === 'function');
}

export function supportsMicrophone(scope = globalThis) {
  return typeof scope.navigator?.mediaDevices?.getUserMedia === 'function';
}

export function isOnline(scope = globalThis) {
  return scope.navigator?.onLine !== false;
}

export function getSpeechCapabilities(scope = globalThis) {
  const recognition = supportsSpeechRecognition(scope);
  const synthesis = supportsSpeechSynthesis(scope);
  const microphone = supportsMicrophone(scope);
  const online = isOnline(scope);
  return {
    recognition,
    synthesis,
    microphone,
    online,
    voice: recognition && synthesis && microphone,
  };
}
