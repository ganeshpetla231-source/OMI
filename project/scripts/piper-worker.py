import base64
import io
import json
import sys
import wave

from piper import PiperVoice


def send(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=True) + "\n")
    sys.stdout.flush()


def synthesize(voice, text):
    chunks = list(voice.synthesize(text))
    if not chunks:
        raise ValueError("Piper returned no audio chunks for the requested text.")
    output = io.BytesIO()
    with wave.open(output, "wb") as wav_file:
        first_chunk = chunks[0]
        wav_file.setframerate(first_chunk.sample_rate)
        wav_file.setsampwidth(first_chunk.sample_width)
        wav_file.setnchannels(first_chunk.sample_channels)
        for chunk in chunks:
            wav_file.writeframes(chunk.audio_int16_bytes)
    return base64.b64encode(output.getvalue()).decode("ascii")


try:
    model_path, config_path, language = sys.argv[1:4]
    warmup_text = {
        "en": "Hi.",
        "te": "నమస్కారం.",
        "hi": "नमस्ते।",
    }.get(language, "Hi.")
    voice = PiperVoice.load(model_path, config_path=config_path)
    synthesize(voice, warmup_text)
    send({"ready": True})
except Exception as error:
    send({"ready": False, "error": str(error)})
    raise

for line in sys.stdin:
    request = {}
    try:
        request = json.loads(line)
        audio = synthesize(voice, request["text"])
        send({"id": request["id"], "audio": audio})
    except Exception as error:
        send({"id": request.get("id"), "error": str(error)})
