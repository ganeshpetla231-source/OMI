import argparse
import json
import os
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen


TRAINING_DIR = Path(__file__).resolve().parent
PROJECT_DIR = TRAINING_DIR.parent
TEST_FILE = PROJECT_DIR / "data" / "processed" / "test.jsonl"
OUTPUT_FILE = TRAINING_DIR / "evaluation-results.jsonl"


def read_project_env():
    values = {}
    env_file = PROJECT_DIR / ".env"
    if not env_file.exists():
        return values
    for line in env_file.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        values[key.strip()] = value.strip().strip("\"'")
    return values


def local_url(env):
    base_url = os.environ.get("OLLAMA_BASE_URL", env.get("OLLAMA_BASE_URL", "http://127.0.0.1:11434"))
    parsed = urlparse(base_url)
    if parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("OLLAMA_BASE_URL must point to a local Ollama server.")
    return base_url.rstrip("/")


def request_json(url, payload=None):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = Request(url, data=data, headers={"Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=300) as response:
            return json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError) as error:
        raise RuntimeError(f"Local Ollama request failed: {error}") from error


def read_examples(path, limit):
    examples = []
    with path.open(encoding="utf-8") as source_file:
        for line_number, line in enumerate(source_file, start=1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(f"{path.name}:{line_number} is invalid JSON: {error}") from error
            messages = row.get("messages")
            if not isinstance(messages, list) or len(messages) != 3:
                raise ValueError(f"{path.name}:{line_number} must contain system, user, and assistant messages.")
            examples.append(messages)
            if len(examples) == limit:
                break
    if len(examples) < limit:
        raise ValueError(f"Expected {limit} held-out questions, found {len(examples)} in {path}.")
    return examples


def main():
    parser = argparse.ArgumentParser(description="Compare base and fine-tuned local Ollama models.")
    parser.add_argument("--limit", type=int, default=30)
    parser.add_argument("--test-file", type=Path, default=TEST_FILE)
    parser.add_argument("--output", type=Path, default=OUTPUT_FILE)
    args = parser.parse_args()
    if args.limit != 30:
        raise ValueError("The evaluation set must contain exactly 30 held-out questions.")

    env = read_project_env()
    base_url = local_url(env)
    base_model = os.environ.get("OLLAMA_CHAT_MODEL", env.get("OLLAMA_CHAT_MODEL", "qwen3:4b"))
    tuned_model = os.environ.get("OLLAMA_FINETUNED_MODEL", env.get("OLLAMA_FINETUNED_MODEL", "omi-qwen3-interview:finetuned"))
    examples = read_examples(args.test_file, args.limit)
    models = {item["name"] for item in request_json(f"{base_url}/api/tags").get("models", [])}
    for model in (base_model, tuned_model):
        if model not in models and f"{model}:latest" not in models:
            raise RuntimeError(f"Model {model!r} is missing. Install it with `ollama pull` or `ollama create` first.")

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8", newline="\n") as output_file:
        for index, messages in enumerate(examples, start=1):
            row = {
                "index": index,
                "question": messages[1]["content"],
                "reference_answer": messages[2]["content"],
                "base_answer": request_json(f"{base_url}/api/chat", {
                    "model": base_model,
                    "messages": messages[:2],
                    "stream": False,
                    "think": False
                })["message"]["content"],
                "finetuned_answer": request_json(f"{base_url}/api/chat", {
                    "model": tuned_model,
                    "messages": messages[:2],
                    "stream": False,
                    "think": False
                })["message"]["content"]
            }
            output_file.write(json.dumps(row, ensure_ascii=False) + "\n")
            print(f"Compared {index}/{args.limit}")
    print(f"Side-by-side output: {args.output}")


if __name__ == "__main__":
    main()
