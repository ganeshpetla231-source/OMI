function writeText(view, offset, value) {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

export async function convertRecordedAudioToWav(blob) {
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) {
    throw new Error('This browser cannot convert audio for local transcription.');
  }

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
  } finally {
    await context.close();
  }
}
