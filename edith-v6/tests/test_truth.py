import asyncio
import base64
import io
import os
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import face_files
import lie_tests
import memory
import server
import truth

FOLDER = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["EDITH_LIE_TESTS_DIR"] = str(Path(FOLDER.name) / "lie-tests")
CODE = "a-private-test-code-12345"
GOOD = {"transcript": "I was at home all day", "ratings": {key: 5 for key in truth.RATINGS}, "conflict_earlier": "", "conflict_now": "", "both_possible": True, "language": "en", "question": "Who saw you?"}


class TruthTest(unittest.TestCase):
    def test_wav(self):
        with wave.open(io.BytesIO(truth.wav(b"\0\1" * 1600))) as f:
            self.assertEqual((f.getframerate(), f.getnchannels(), f.getsampwidth(), f.getnframes()), (16000, 1, 2, 1600))

    def test_unusable_ratings(self):
        for bad in ({}, {**GOOD["ratings"], "details": 11}, {**GOOD["ratings"], "logic": "5"}, {**GOOD["ratings"], "gaps": True}):
            async def ask(*_args, bad=bad): return {**GOOD, "ratings": bad}
            with patch.object(memory, "ask_gemini", ask), self.assertRaises(ValueError):
                asyncio.run(truth.rate_answer(b"\0\0", []))

    def test_only_three_languages(self):
        async def ask(*_args): return {**GOOD, "language": "other"}
        with patch.object(memory, "ask_gemini", ask):
            result = asyncio.run(truth.rate_answer(b"\0\0", []))
        self.assertEqual((result["words"], result["transcript"], result["language"]), (0, "", "other"))

    def test_conflict_needs_real_quotes(self):
        earlier = ["I was home all evening.", "I like tea."]
        def check(before, now, both=False): return truth.conflict({"conflict_earlier": before, "conflict_now": now, "both_possible": both}, "We went to the cinema, that evening", earlier)
        self.assertEqual(check("home all evening", "went to the cinema that evening"), {"earlier": "home all evening", "now": "went to the cinema that evening"})
        self.assertIsNone(check("home all evening", "went to the cinema that evening", True))
        for made_up in (("", ""), ("I was at work", "went to the cinema"), ("home all evening", "I stayed in"), ("...", "went to the cinema")):
            self.assertIsNone(check(*made_up))

    @patch.dict(os.environ, {"GEMINI_API_KEY": "fake-key", "EDITH_ACCESS_CODE": CODE, "EDITH_MEMORY_DIR": FOLDER.name})
    def test_whole_baseline_is_rated_together(self):
        heard = []
        async def ask(parts, *_args):
            heard.append(base64.b64decode(parts[0]["inlineData"]["data"]))
            return GOOD
        with patch.object(memory, "ask_gemini", ask), TestClient(server.app) as client, client.websocket_connect("/live", headers={"origin": "http://testserver"}) as ws:
            ws.send_json({"code": CODE})
            ws.receive_json(), ws.receive_json()
            ws.send_json({"type": "truth_reset"})
            for n, sample in enumerate((b"\1\0", b"\2\0", b"\3\0"), 1):
                ws.send_json({"type": "truth_audio", "data": base64.b64encode(sample * 1600).decode()})
                ws.send_json({"type": "truth_answer", "id": n, "ms": 100, "baseline": n < 3})
                self.assertFalse(ws.receive_json()["baseline"])
            ws.send_json({"type": "truth_baseline"})
            self.assertTrue(ws.receive_json()["baseline"])
        self.assertEqual(heard[3], truth.wav(b"\1\0" * 1600 + b"\2\0" * 1600))

    @patch.dict(os.environ, {"GEMINI_API_KEY": "fake-key", "EDITH_ACCESS_CODE": CODE, "EDITH_MEMORY_DIR": FOLDER.name})
    def test_over_the_connection(self):
        asked = []
        async def ask(parts, schema, model=None):
            asked.append((base64.b64decode(parts[0]["inlineData"]["data"]), parts[1]["text"]))
            if len(asked) == 3: raise RuntimeError("quota")
            return {**GOOD, "transcript": GOOD["transcript"] + f" {len(asked)}"}
        with patch.object(memory, "ask_gemini", ask), patch.object(server, "connect", side_effect=AssertionError("no live session")):
            with TestClient(server.app) as client, client.websocket_connect("/live", headers={"origin": "http://testserver"}) as ws:
                ws.send_json({"code": CODE})
                ws.receive_json(), ws.receive_json()
                ws.send_json({"type": "truth_reset"})
                for sample in (b"\1\0", b"\2\0"):
                    ws.send_json({"type": "truth_audio", "data": base64.b64encode(sample * 3200).decode()})
                for bad in ({"id": "1", "ms": 100}, {"id": 1, "ms": 0}, {"id": 1, "ms": 10**9}, {"id": True, "ms": 5}): ws.send_json({"type": "truth_answer", **bad})
                ws.send_json({"type": "truth_audio", "data": "not base64!"})
                ws.send_json({"type": "truth_answer", "id": 1, "ms": 200})
                first = ws.receive_json()
                self.assertEqual((first["type"], first["id"], first["words"], first["ratings"]["details"]), ("truth_result", 1, 7, 5))
                ws.send_json({"type": "truth_answer", "id": 2, "ms": 400})
                self.assertEqual(ws.receive_json()["id"], 2)
                ws.send_json({"type": "truth_answer", "id": 3, "ms": 400})
                self.assertTrue(ws.receive_json()["error"])
                ws.send_json({"type": "truth_reset"})
                ws.send_json({"type": "truth_audio", "data": base64.b64encode(b"\3\0" * 1600).decode()})
                ws.send_json({"type": "truth_answer", "id": 4, "ms": 400})
                self.assertEqual(ws.receive_json()["id"], 4)
        self.assertFalse(lie_tests.folder().exists())  # Nothing is saved unless asked.
        self.assertEqual(asked[0][0], truth.wav(b"\2\0" * 3200))  # Only the last 200 ms.
        self.assertIn("at home all day 1", asked[1][1])
        self.assertNotIn("at home", asked[3][1])  # A new person starts without earlier answers.

    @patch.dict(os.environ, {"GEMINI_API_KEY": "fake-key", "EDITH_ACCESS_CODE": CODE, "EDITH_MEMORY_DIR": FOLDER.name})
    def test_saving(self):
        async def ask(*_args): return GOOD
        with tempfile.TemporaryDirectory() as place, patch.dict(os.environ, {"EDITH_LIE_TESTS_DIR": place}), patch.object(memory, "ask_gemini", ask):
            (Path(place) / "notes.txt").write_text("mine")
            with TestClient(server.app) as client, client.websocket_connect("/live", headers={"origin": "http://testserver"}) as ws:
                def until(kind, **wanted):
                    while True:
                        msg = ws.receive_json()
                        if msg["type"] == kind and wanted.items() <= msg.items(): return msg
                ws.send_json({"code": CODE})
                self.assertEqual(until("ready")["saved"], {"answers": 0, "labelled": 0})
                ws.send_json({"type": "truth_reset", "save": True})
                ws.send_json({"type": "truth_audio", "data": base64.b64encode(b"\1\0" * 3200).decode()})
                for n in (1, 2, 3):
                    ws.send_json({"type": "truth_answer", "id": n, "ms": 200, "baseline": n == 1, "measured": {"cues": {"pitch": n}}})
                    until("truth_result", id=n)
                    ws.send_json({"type": "truth_score", "id": n, "score": {"lean": "lie", "slight": n == 3, "total": .3, "z": {"pitch": n}}})
                for label in ({"id": 2, "label": "lie"}, {"id": 3, "label": "truth"}, {"id": 3, "label": "perhaps"}, {"id": 99, "label": "lie"}, {"id": "../x", "label": "lie"}):
                    ws.send_json({"type": "truth_label", **label})
                until("truth_saved", answers=2, labelled=2)
                test = next(p for p in Path(place).iterdir() if p.is_dir())
                self.assertEqual(len(list(test.glob("*.wav"))), 3)
                self.assertEqual((test / "0002.wav").read_bytes(), truth.wav(b"\1\0" * 3200))
                saved = lie_tests.saved_answers()
                self.assertEqual([(a["id"], a["label"], a["words"]["transcript"], a["measured"]["cues"]["pitch"]) for a in saved], [(2, "lie", GOOD["transcript"], 2), (3, "truth", GOOD["transcript"], 3)])
                self.assertIn("Clear leans: 1 of 1 right", lie_tests.report())
                self.assertIn("Slight leans: 0 of 1 right", lie_tests.report())
                self.assertIn("pitch: -1.00", lie_tests.report())
                ws.send_json({"type": "truth_clear"})
                until("truth_saved", answers=0)
                self.assertEqual([p.name for p in Path(place).iterdir()], ["notes.txt"])

    def test_page_only_connects_here(self):
        with patch.dict(os.environ, {"EDITH_MEMORY_DIR": FOLDER.name}), TestClient(server.app) as client:
            self.assertEqual(client.get("/").headers["content-security-policy"], "connect-src 'self' data: blob: ws://testserver wss://testserver")

    def test_face_files_are_verified(self):
        class Reply:
            content = b"tampered"
            def raise_for_status(self): pass
        with tempfile.TemporaryDirectory() as folder, patch.object(face_files.httpx, "get", return_value=Reply()):
            with self.assertRaises(ValueError): face_files.ensure(Path(folder))
            self.assertEqual(list(Path(folder).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
