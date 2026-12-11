import base64
import io
import json
import os
import sys
import wave

import numpy as np
import onnxruntime
from piper import PiperVoice

# Mouth shapes follow Rhubarb/Preston Blair naming (A-H, X) so the avatar artwork is unchanged.
# Piper speaks through eSpeak IPA phonemes for every language, so one table covers English,
# Telugu and Hindi. Modifier symbols (stress, length, aspiration, nasalisation) extend the
# previous sound instead of getting their own shape.
VISEMES = {}
for shape, phonemes in {
    "A": "pbmɓ",
    "B": "kgɡtdʈɖszʃʒʂɕʐcɟjɲnŋɳhɦɹrɾɽiɪᵻθðxɣçʝʔqɢʁχ",
    "C": "eɛæəʌɜɘ",
    "D": "aɑɐɒ",
    "E": "ɔɚɝ",
    "F": "uʊowyʉɵøœɯ",
    "G": "fvʋ",
    "H": "lɭɫʎ",
}.items():
    for phoneme in phonemes:
        VISEMES[phoneme] = shape
MODIFIERS = set("ˈˌːˑ̃ʰʲʷ̩̪̥̬͡‿")
PAUSES = set(".,!?;:—…-\"'()^$_")
MIN_CUE_SECONDS = 0.04
SILENCE_GAP_SECONDS = 0.12


def send(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=True) + "\n")
    sys.stdout.flush()


def piper_threads():
    try:
        return max(1, int(os.environ.get("OMI_PIPER_THREADS", "2")))
    except ValueError:
        return 2


def load_voice(model_path, config_path):
    # onnxruntime uses every CPU core by default. That starves the Ollama model that is still
    # generating the rest of the reply, so the speech worker is limited to a few threads.
    original_options = onnxruntime.SessionOptions

    def limited_options():
        options = original_options()
        options.intra_op_num_threads = piper_threads()
        options.inter_op_num_threads = 1
        return options

    onnxruntime.SessionOptions = limited_options
    try:
        try:
            # Exposes per-phoneme sample counts for exact lip sync (needs the `onnx` package,
            # installed with piper-tts[alignment]). Without it Piper still loads normally.
            return PiperVoice.load(model_path, config_path=config_path, include_alignments=True)
        except TypeError:
            return PiperVoice.load(model_path, config_path=config_path)
    finally:
        onnxruntime.SessionOptions = original_options


def append_cue(cues, start, end, value):
    if end <= start:
        return
    if cues and cues[-1]["value"] == value and abs(cues[-1]["end"] - start) < 1e-6:
        cues[-1]["end"] = end
        return
    cues.append({"start": start, "end": end, "value": value})


def smooth_cues(cues):
    # Very short shapes flicker on screen; fold them into the previous cue.
    smoothed = []
    for cue in cues:
        if smoothed and cue["end"] - cue["start"] < MIN_CUE_SECONDS:
            smoothed[-1]["end"] = cue["end"]
            continue
        if smoothed and smoothed[-1]["value"] == cue["value"]:
            smoothed[-1]["end"] = cue["end"]
            continue
        smoothed.append(dict(cue))
    return [
        {"start": round(cue["start"], 3), "end": round(cue["end"], 3), "value": cue["value"]}
        for cue in smoothed
    ]


def phoneme_cues(alignments, sample_rate, offset_seconds, total_samples):
    counted = sum(max(0, int(item.num_samples)) for item in alignments)
    if counted <= 0:
        return None
    scale = total_samples / counted if total_samples > 0 else 1.0
    cues = []
    position = offset_seconds
    previous = "X"
    for item in alignments:
        duration = max(0, int(item.num_samples)) * scale / sample_rate
        phoneme = item.phoneme
        if phoneme in MODIFIERS:
            value = previous
        elif phoneme == " ":
            # A word gap keeps the mouth moving; only a real pause closes it.
            value = "X" if duration >= SILENCE_GAP_SECONDS else previous
        elif phoneme in PAUSES:
            value = "X"
        else:
            value = VISEMES.get(phoneme, "B")
        append_cue(cues, position, position + duration, value)
        position += duration
        if phoneme not in MODIFIERS:
            previous = value
    return cues


def energy_cues(audio, sample_rate, offset_seconds):
    # Used only when the voice cannot report phoneme timings.
    frame = max(1, int(sample_rate * 0.04))
    cues = []
    for start in range(0, len(audio), frame):
        window = audio[start:start + frame]
        if not len(window):
            continue
        rms = float(np.sqrt(np.mean(np.square(window.astype(np.float32)))))
        value = "X" if rms < 0.02 else "B" if rms < 0.07 else "C" if rms < 0.15 else "D"
        begin = offset_seconds + start / sample_rate
        append_cue(cues, begin, begin + len(window) / sample_rate, value)
    return cues


def synthesize(voice, text):
    try:
        chunks = list(voice.synthesize(text, include_alignments=True))
    except TypeError:
        chunks = list(voice.synthesize(text))
    if not chunks:
        raise ValueError("Piper returned no audio chunks for the requested text.")
    output = io.BytesIO()
    cues = []
    source = "phonemes"
    offset_samples = 0
    with wave.open(output, "wb") as wav_file:
        first_chunk = chunks[0]
        sample_rate = first_chunk.sample_rate
        wav_file.setframerate(sample_rate)
        wav_file.setsampwidth(first_chunk.sample_width)
        wav_file.setnchannels(first_chunk.sample_channels)
        for chunk in chunks:
            wav_file.writeframes(chunk.audio_int16_bytes)
            samples = len(chunk.audio_float_array)
            offset = offset_samples / sample_rate
            chunk_cues = None
            alignments = getattr(chunk, "phoneme_alignments", None)
            if alignments:
                chunk_cues = phoneme_cues(alignments, sample_rate, offset, samples)
            if chunk_cues is None:
                source = "energy"
                chunk_cues = energy_cues(chunk.audio_float_array, sample_rate, offset)
            for cue in chunk_cues:
                append_cue(cues, cue["start"], cue["end"], cue["value"])
            offset_samples += samples
    return (
        base64.b64encode(output.getvalue()).decode("ascii"),
        smooth_cues(cues),
        source,
    )


if __name__ == "__main__":
    try:
        model_path, config_path, language = sys.argv[1:4]
        warmup_text = {
            "en": "Hi.",
            "te": "నమస్కారం.",
            "hi": "नमस्ते।",
        }.get(language, "Hi.")
        voice = load_voice(model_path, config_path)
        _, _, warmup_source = synthesize(voice, warmup_text)
        send({"ready": True, "lipSync": warmup_source})
    except Exception as error:
        send({"ready": False, "error": str(error)})
        raise

    for line in sys.stdin:
        request = {}
        try:
            request = json.loads(line)
            audio, mouth_cues, cue_source = synthesize(voice, request["text"])
            send({"id": request["id"], "audio": audio, "mouthCues": mouth_cues, "lipSync": cue_source})
        except Exception as error:
            send({"id": request.get("id"), "error": str(error)})
