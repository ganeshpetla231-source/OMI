import argparse
import json
import os
import uuid
from pathlib import Path

from datasets import load_dataset
from huggingface_hub import HfApi


TRAINING_DIR = Path(__file__).resolve().parent
PROJECT_DIR = TRAINING_DIR.parent
SOURCES_FILE = TRAINING_DIR / "sources.json"
RAW_DIR = PROJECT_DIR / "data" / "raw"


def read_sources():
    with SOURCES_FILE.open(encoding="utf-8") as source_file:
        return json.load(source_file)


def card_license(api, repo):
    info = api.dataset_info(repo, files_metadata=False)
    card = info.card_data
    if not card:
        return None
    return card.get("license")


def main():
    parser = argparse.ArgumentParser(description="Download licensed training datasets.")
    parser.add_argument(
        "--approve-unlicensed",
        action="store_true",
        help="Explicitly allow downloading sources whose cards declare no license.",
    )
    args = parser.parse_args()
    sources = read_sources()
    api = HfApi()
    RAW_DIR.mkdir(parents=True, exist_ok=True)

    for source in sources["datasets"]:
        actual_license = card_license(api, source["repo"])
        print(f'{source["repo"]}: license = {actual_license or "NO LICENSE DECLARED"}')
        if not actual_license and not args.approve_unlicensed:
            print("  Skipped: approval is required for a dataset with no declared license.")
            continue
        if actual_license and source.get("license") and actual_license.lower() != source["license"].lower():
            raise RuntimeError(
                f'{source["repo"]} license changed from {source["license"]} to {actual_license}; '
                "review sources.json before downloading."
            )

        target = RAW_DIR / f'{source["name"]}.jsonl'
        if target.exists():
            print(f"  Kept existing file unchanged: {target}")
            continue

        dataset = load_dataset(source["repo"], split=sources["train_split"])
        temporary = RAW_DIR / f".{source['name']}.{uuid.uuid4().hex}.tmp"
        try:
            dataset.to_json(str(temporary), orient="records", lines=True)
            if target.exists():
                raise FileExistsError(f"Refusing to overwrite an existing dataset: {target}")
            temporary.rename(target)
        finally:
            temporary.unlink(missing_ok=True)
        print(f"  Downloaded {len(dataset)} records to {target}")


if __name__ == "__main__":
    main()
