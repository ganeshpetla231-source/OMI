import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from training import evaluate, prepare


class PrepareTests(unittest.TestCase):
    def test_prepare_deduplicates_filters_and_repeats_a_seeded_split(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            training_dir = root / "training"
            raw_dir = root / "data" / "raw"
            output_dir = root / "data" / "processed"
            training_dir.mkdir()
            raw_dir.mkdir(parents=True)

            source_config = {
                "datasets": [
                    {
                        "name": "example",
                        "license": "apache-2.0",
                        "required_fields": ["question", "answer"],
                        "fields": {"question": "question", "answer": "answer"},
                    },
                    {
                        "name": "unlicensed",
                        "license": None,
                        "required_fields": ["question", "answer"],
                        "fields": {"question": "question", "answer": "answer"},
                    },
                ]
            }
            (training_dir / "sources.json").write_text(json.dumps(source_config), encoding="utf-8")
            rows = [
                {"question": f"Question {index}", "answer": f"Answer {index}"}
                for index in range(22)
            ]
            rows.extend([
                {"question": "Question 0", "answer": "Answer 0"},
                {"question": "Missing answer", "answer": ""},
                {"question": "Long answer", "answer": "x" * (prepare.MAX_ASSISTANT_CHARS + 1)},
            ])
            (raw_dir / "example.jsonl").write_text(
                "".join(json.dumps(row) + "\n" for row in rows),
                encoding="utf-8",
            )

            with (
                patch.object(prepare, "TRAINING_DIR", training_dir),
                patch.object(prepare, "RAW_DIR", raw_dir),
                patch.object(prepare, "DATA_DIR", root / "data"),
                patch.object(prepare, "OUTPUT_DIR", output_dir),
                patch.object(sys, "argv", ["prepare.py", "--seed", "7"]),
                contextlib.redirect_stdout(io.StringIO()) as output,
            ):
                prepare.main()
                first_run = {
                    name: (output_dir / f"{name}.jsonl").read_bytes()
                    for name in ("train", "validation", "test")
                }
                prepare.main()
                second_run = {
                    name: (output_dir / f"{name}.jsonl").read_bytes()
                    for name in ("train", "validation", "test")
                }

            self.assertEqual(first_run, second_run)
            self.assertIn("example: 22 / 19 / 1 / 2", output.getvalue())
            self.assertIn("unlicensed: 0 / 0 / 0 / 0", output.getvalue())

            split_rows = [
                json.loads(line)
                for contents in first_run.values()
                for line in contents.decode("utf-8").splitlines()
            ]
            self.assertEqual(len(split_rows), 22)
            self.assertTrue(all(
                [message["role"] for message in row["messages"]] == ["system", "user", "assistant"]
                for row in split_rows
            ))
            questions = [row["messages"][1]["content"] for row in split_rows]
            self.assertEqual(len(questions), len(set(questions)))

    def test_instruction_parser_requires_the_observed_columns(self):
        source = {
            "name": "interview",
            "required_fields": ["text"],
            "parser": "instruction_response_markers",
            "question_marker": "### Instruction:",
            "answer_marker": "### Response:",
        }
        self.assertEqual(
            prepare.pair_from_record(
                source,
                {"text": "### Instruction: Explain state. ### Response: State stores data."},
            ),
            ("Explain state.", "State stores data."),
        )
        with self.assertRaisesRegex(ValueError, "Observed columns: wrong"):
            prepare.pair_from_record(source, {"wrong": "value"})


class EvaluateTests(unittest.TestCase):
    def test_evaluate_fails_clearly_when_a_local_model_is_missing(self):
        messages = [
            {"role": "system", "content": "Coach."},
            {"role": "user", "content": "Question?"},
            {"role": "assistant", "content": "Answer."},
        ]
        with tempfile.TemporaryDirectory() as temporary_directory:
            with (
                patch.object(evaluate, "PROJECT_DIR", Path(temporary_directory)),
                patch.object(evaluate, "read_examples", return_value=[messages] * 30),
                patch.object(evaluate, "request_json", return_value={"models": []}),
                patch.object(
                    sys,
                    "argv",
                    ["evaluate.py", "--output", str(Path(temporary_directory) / "results.jsonl")],
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, "Model 'qwen3:4b' is missing"):
                    evaluate.main()


if __name__ == "__main__":
    unittest.main()
