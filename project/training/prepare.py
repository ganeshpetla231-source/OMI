import argparse
import json
import random
import re
from collections import Counter, defaultdict
from pathlib import Path


TRAINING_DIR = Path(__file__).resolve().parent
PROJECT_DIR = TRAINING_DIR.parent
DATA_DIR = PROJECT_DIR / "data"
RAW_DIR = DATA_DIR / "raw"
OUTPUT_DIR = DATA_DIR / "processed"
SYSTEM_MESSAGE = (
    "You are a clear, supportive interview coach. Give concise, structured answers. "
    "Training examples teach response style only; they are not evidence about facts in a user's PDF."
)
MAX_USER_CHARS = 3000
MAX_ASSISTANT_CHARS = 6000
MAX_TOTAL_CHARS = 8000


def read_jsonl(path):
    with path.open(encoding="utf-8") as source_file:
        for line_number, line in enumerate(source_file, start=1):
            if not line.strip():
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(f"{path.name}:{line_number} is not valid JSON: {error}") from error


def clean_text(value):
    if not isinstance(value, str):
        return ""
    return " ".join(value.split()).strip()


def pair_from_record(source, row):
    expected = source.get("required_fields", [])
    missing_columns = [column for column in expected if column not in row]
    if missing_columns:
        raise ValueError(
            f'{source["name"]} row is missing configured column(s): {", ".join(missing_columns)}. '
            f'Observed columns: {", ".join(sorted(row))}'
        )

    if source.get("parser") == "instruction_response_markers":
        text = row.get(source["required_fields"][0], "")
        question_marker = re.escape(source["question_marker"])
        answer_marker = re.escape(source["answer_marker"])
        match = re.search(
            rf"{question_marker}\s*(.*?)\s*{answer_marker}\s*(.*)",
            text,
            flags=re.IGNORECASE | re.DOTALL,
        )
        if not match:
            return "", ""
        return clean_text(match.group(1)), clean_text(match.group(2))

    fields = source["fields"]
    question = clean_text(row.get(fields["question"]))
    answer = clean_text(row.get(fields["answer"]))
    context_field = fields.get("context")
    context = clean_text(row.get(context_field)) if context_field else ""
    if context:
        question = f'{source.get("context_label", "Context")}: {context}\nQuestion: {question}'
    return question, answer


def dataset_messages(question, answer):
    return [
        {"role": "system", "content": SYSTEM_MESSAGE},
        {"role": "user", "content": question},
        {"role": "assistant", "content": answer},
    ]


def load_mine_examples(path, stats, seen):
    if not path.exists():
        return []
    examples = []
    for row in read_jsonl(path):
        messages = row.get("messages") if isinstance(row, dict) else None
        if not isinstance(messages, list) or len(messages) != 3:
            stats["mine"]["empty"] += 1
            continue
        roles = [message.get("role") for message in messages if isinstance(message, dict)]
        if roles != ["system", "user", "assistant"]:
            stats["mine"]["empty"] += 1
            continue
        normalized = [
            {"role": message["role"], "content": clean_text(message.get("content"))}
            for message in messages
        ]
        user_text = normalized[1]["content"]
        answer_text = normalized[2]["content"]
        if not user_text or not answer_text:
            stats["mine"]["empty"] += 1
            continue
        if len(user_text) > MAX_USER_CHARS or len(answer_text) > MAX_ASSISTANT_CHARS or len(user_text) + len(answer_text) > MAX_TOTAL_CHARS:
            stats["mine"]["too_long"] += 1
            continue
        key = f"{user_text.casefold()}\n{answer_text.casefold()}"
        if key in seen:
            stats["mine"]["duplicate"] += 1
            continue
        seen.add(key)
        examples.append({"messages": normalized, "source": "mine"})
        stats["mine"]["accepted"] += 1
    return examples


def write_split(path, examples):
    with path.open("w", encoding="utf-8", newline="\n") as output_file:
        for example in examples:
            output_file.write(json.dumps({"messages": example["messages"]}, ensure_ascii=False) + "\n")


def main():
    parser = argparse.ArgumentParser(description="Prepare and split chat-style training examples.")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--approve-unlicensed", action="store_true")
    args = parser.parse_args()

    with (TRAINING_DIR / "sources.json").open(encoding="utf-8") as source_file:
        sources = json.load(source_file)["datasets"]

    examples = []
    stats = defaultdict(Counter)
    seen = set()
    for source in sources:
        name = source["name"]
        if not source.get("license") and not args.approve_unlicensed:
            print(f"{name}: skipped because sources.json declares no license.")
            stats[name]["unlicensed"] += 1
            continue
        raw_file = RAW_DIR / f"{name}.jsonl"
        if not raw_file.exists():
            print(f"{name}: skipped because {raw_file.name} is not present.")
            stats[name]["missing_file"] += 1
            continue

        for row in read_jsonl(raw_file):
            stats[name]["read"] += 1
            question, answer = pair_from_record(source, row)
            if not question or not answer:
                stats[name]["empty"] += 1
                continue
            if len(question) > MAX_USER_CHARS or len(answer) > MAX_ASSISTANT_CHARS or len(question) + len(answer) > MAX_TOTAL_CHARS:
                stats[name]["too_long"] += 1
                continue

            key = f"{question.casefold()}\n{answer.casefold()}"
            if key in seen:
                stats[name]["duplicate"] += 1
                continue
            seen.add(key)
            examples.append({"messages": dataset_messages(question, answer), "source": name})
            stats[name]["accepted"] += 1

    mine_path = DATA_DIR / "mine.jsonl"
    examples.extend(load_mine_examples(mine_path, stats, seen))

    if len(examples) < 20:
        raise ValueError(f"Only {len(examples)} usable examples; at least 20 are required for a meaningful split.")

    random.Random(args.seed).shuffle(examples)
    train_end = int(len(examples) * 0.90)
    validation_end = train_end + int(len(examples) * 0.05)
    splits = {
        "train": examples[:train_end],
        "validation": examples[train_end:validation_end],
        "test": examples[validation_end:],
    }
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    for split_name, split_examples in splits.items():
        write_split(OUTPUT_DIR / f"{split_name}.jsonl", split_examples)

    split_counts = {split_name: Counter(item["source"] for item in split_examples) for split_name, split_examples in splits.items()}
    print(f"\nSeed: {args.seed}; total accepted: {len(examples)}")
    print("Source counts (accepted / train / validation / test):")
    for source_name in [item["name"] for item in sources] + ["mine"]:
        print(
            f"  {source_name}: {stats[source_name]['accepted']} / "
            f"{split_counts['train'][source_name]} / "
            f"{split_counts['validation'][source_name]} / "
            f"{split_counts['test'][source_name]}"
        )
    for split_name, split_examples in splits.items():
        print(f"  {split_name}: {len(split_examples)} examples")


if __name__ == "__main__":
    main()
