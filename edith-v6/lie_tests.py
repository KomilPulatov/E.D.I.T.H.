"""Saved lie checks: audio, words, measurements and what was really true. Run this file for a report."""
import json
import os
import re
import secrets
import statistics
import time
from pathlib import Path

LABELS = ("truth", "lie")
NAME = re.compile(r"\d{8}-\d{6}-[0-9a-f]{6}")


def folder():
    return Path(os.getenv("EDITH_LIE_TESTS_DIR") or Path(__file__).resolve().parent / "lie-tests")


def small(value):
    """A small JSON object from the phone, or an empty one."""
    try:
        return value if isinstance(value, dict) and len(json.dumps(value, allow_nan=False)) <= 12000 else {}
    except (ValueError, RecursionError):
        return {}


class SavedTest:
    """One lie check of one person. Every answer is a .json file and a .wav file."""
    def __init__(self):
        self.path = folder() / f"{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}"
        self.answers, self.deleted = {}, False

    def add(self, answer_id, audio, baseline, measured):
        if self.deleted:
            return
        self.path.mkdir(parents=True, exist_ok=True)
        (self.path / f"{answer_id:04}.wav").write_bytes(audio)
        self.answers[answer_id] = {"id": answer_id, "time": time.strftime("%Y-%m-%dT%H:%M:%S"), "baseline": baseline, "measured": small(measured)}
        self.update(answer_id)

    def add_baseline(self, words):
        """The rating of the whole baseline, kept as answer 0."""
        if self.answers:
            self.answers[0] = {"id": 0, "baseline": True}
            self.update(0, words=words)

    def update(self, answer_id, **changes):
        answer = self.answers.get(answer_id)
        if self.deleted or answer is None:
            return False
        answer.update(changes)
        target = self.path / f"{answer_id:04}.json"
        draft = target.with_suffix(".tmp")
        draft.write_text(json.dumps(answer, ensure_ascii=False, indent=1), encoding="utf-8")
        draft.replace(target)
        return True


def saved_answers():
    """Every saved answer that is not part of a baseline."""
    found = []
    for path in sorted(folder().glob("*/*.json")):
        try:
            answer = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if NAME.fullmatch(path.parent.name) and not answer.get("baseline"):
            found.append({**answer, "test": path.parent.name})
    return found


def counts():
    answers = saved_answers()
    return {"answers": len(answers), "labelled": sum(a.get("label") in LABELS for a in answers)}


def clear():
    """Delete all saved tests, and nothing else that may be in the folder."""
    for test in folder().glob("*"):
        if test.is_dir() and NAME.fullmatch(test.name):
            for file in test.iterdir():
                if re.fullmatch(r"\d{4,}\.(wav|json|tmp)", file.name):
                    file.unlink()
            if not any(test.iterdir()):
                test.rmdir()


def report():
    labelled = [a for a in saved_answers() if a.get("label") in LABELS and a.get("score")]
    lies = sum(a["label"] == "lie" for a in labelled)
    lines = [f"{len(labelled)} labelled answers with a score: {lies} lies, {len(labelled) - lies} true, from {len({a['test'] for a in labelled})} tests"]
    if len(labelled) < 50:
        lines.append("Too few to trust: with under 50 answers these numbers are mostly luck.")
    for title, slight in (("Clear leans", False), ("Slight leans", True)):
        leaning = [a for a in labelled if a["score"].get("lean") in LABELS and bool(a["score"].get("slight")) == slight]
        right = sum(a["score"]["lean"] == a["label"] for a in leaning)
        lines.append(f"{title}: {right} of {len(leaning)} right")
    lines.append(f"No lean: {sum(a['score'].get('lean') not in LABELS for a in labelled)}")
    lines.append("Average distance from baseline, lies minus truths (compare the sign with CUES in deception.mjs):")
    for key in sorted({key for a in labelled for key in small(a["score"].get("z"))}):
        groups = [[a["score"]["z"][key] for a in labelled if a["label"] == label and key in small(a["score"].get("z"))] for label in ("lie", "truth")]
        if all(groups):
            lines.append(f"  {key}: {statistics.mean(groups[0]) - statistics.mean(groups[1]):+.2f} ({len(groups[0])} lies, {len(groups[1])} true)")
    return "\n".join(lines)


if __name__ == "__main__":
    print(report())
