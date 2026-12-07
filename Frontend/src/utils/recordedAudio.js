function writeText(view, offset, value) {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

export function encodePcmToWav(samples, sampleRate, targetSampleRate = 16000) {
  if (!(samples instanceof Float32Array) || !samples.length) {
    throw new Error('No audio was captured. Speak for a moment and try again.');
  }
  if (!Number.isFinite(sampleRate) || sampleRate < targetSampleRate) {
    throw new Error('The microphone returned an unsupported audio sample rate.');
  }

  const sampleCount = Math.floor(samples.length * targetSampleRate / sampleRate);
  if (!sampleCount) throw new Error('The recorded audio is too short to transcribe.');

  const pcm = new Int16Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    const start = Math.floor(index * sampleRate / targetSampleRate);
    const end = Math.min(samples.length, Math.floor((index + 1) * sampleRate / targetSampleRate));
    let total = 0;
    for (let sample = start; sample < end; sample += 1) total += samples[sample];
    const value = Math.max(-1, Math.min(1, total / Math.max(1, end - start)));
    pcm[index] = value < 0 ? value * 0x8000 : value * 0x7fff;
  }

  const dataLength = pcm.length * 2;
  const wave = new ArrayBuffer(44 + dataLength);
  const view = new DataView(wave);
  writeText(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeText(view, 8, 'WAVE');
  writeText(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetSampleRate, true);
  view.setUint32(28, targetSampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(view, 36, 'data');
  view.setUint32(40, dataLength, true);
  pcm.forEach((value, index) => view.setInt16(44 + index * 2, value, true));
  return new Blob([wave], { type: 'audio/wav' });
}

export async function convertRecordedAudioToWav(blob) {
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) {
    throw new Error('This browser cannot convert audio for local transcription.');
  }

  if (!blob?.size) throw new Error('No audio was captured. Speak for a moment and try again.');
  const context = new AudioContextConstructor();
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer());
    const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
    const mono = new Float32Array(audio.length);
    for (let index = 0; index < audio.length; index += 1) {
      for (const channel of channels) mono[index] += channel[index] / channels.length;
    }
    return encodePcmToWav(mono, audio.sampleRate);
  } finally {
    await context.close();
  }
}
