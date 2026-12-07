import { describe, expect, it } from 'vitest';
import { encodePcmToWav } from './recordedAudio';

function readBlob(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

describe('recorded audio conversion', () => {
  it('encodes one second of microphone PCM as 16 kHz mono WAV', async () => {
    const samples = new Float32Array(48_000).fill(0.25);
    const wav = encodePcmToWav(samples, 48_000);
    const arrayBuffer = await readBlob(wav);
    const bytes = new DataView(arrayBuffer);

    expect(wav.type).toBe('audio/wav');
    expect(wav.size).toBe(44 + 16_000 * 2);
    expect(String.fromCharCode(...new Uint8Array(arrayBuffer).slice(0, 4))).toBe('RIFF');
    expect(bytes.getUint32(24, true)).toBe(16_000);
    expect(bytes.getUint16(22, true)).toBe(1);
    expect(bytes.getUint16(34, true)).toBe(16);
  });

  it('rejects empty or unsupported sample input with a clear message', () => {
    expect(() => encodePcmToWav(new Float32Array(), 48_000))
      .toThrow('No audio was captured');
    expect(() => encodePcmToWav(new Float32Array(100), 8_000))
      .toThrow('unsupported audio sample rate');
  });
});
