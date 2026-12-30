import asyncio
import base64
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import memory

JPEG = b"\xff\xd8\xff" + b"0" * 50
DAY = 86400

class MemoryTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.store = memory.MemoryStore(self.folder.name)
    def tearDown(self):
        self.store.close()
        self.folder.cleanup()
    def files(self): return sorted(p.name for p in Path(self.folder.name, "photos").iterdir())

    def test_decode(self):
        self.assertEqual(memory.decode_photo(base64.b64encode(JPEG).decode()), JPEG)
        for bad in (None, 5, "", "!!!", base64.b64encode(b"GIF89a").decode(), "/9j/" + "A" * memory.MAX_PHOTO_CHARS):
            self.assertIsNone(memory.decode_photo(bad))

    def test_find(self):
        now = time.time()
        old = self.store.add(JPEG, now=now - 5 * 3600)
        new = self.store.add(JPEG, now=now - 3600)
        other = self.store.add(JPEG, now=now)
        self.store.describe(old, "Black keys on a kitchen table")
        self.store.describe(new, "A key ring with keys on a shelf")
        self.store.describe(other, "A bicycle in a park")
        note = self.store.add(note="Рахмат lives at 5 Navoi street", keep=True, now=now)
        ids = lambda *a, **k: [row["id"] for row in self.store.find(*a, **k)]
        self.assertEqual(ids("where are my keys"), [new, old])
        self.assertEqual(ids("key", hours=2), [new])
        self.assertEqual(ids("рахмат"), [note])
        self.assertEqual(ids(""), [note, other, new, old])
        self.assertEqual(ids("passport"), [])
        for odd in ('" OR *', "keys AND (", "NEAR(", "' ; DROP TABLE memories"): self.store.find(odd)
        self.store.delete(new)
        self.assertEqual(ids("keys"), [old])
        self.store.describe(new, "keys")  # Deleted while being described: must stay gone.
        self.assertEqual(ids("keys"), [old])

    def test_expiry_and_clear(self):
        now = time.time()
        expired = self.store.add(JPEG, now=now - 8 * DAY)
        kept = self.store.add(JPEG, keep=True, now=now - 8 * DAY)
        recent = self.store.add(JPEG, now=now - 6 * DAY)
        self.store.purge(now)
        self.assertIsNone(self.store.get(expired))
        self.assertEqual(self.files(), [f"{kept}.jpg", f"{recent}.jpg"])
        self.store.clear()
        self.assertEqual((self.store.count(), self.files()), (0, []))

    def test_automatic_limits(self):
        noon = datetime(2026, 12, 29, 12).timestamp()
        self.assertIsInstance(self.store.add_automatic(JPEG, noon), int)
        self.assertIsNone(self.store.add_automatic(JPEG, noon + 1))
        with patch.object(memory, "DAILY_PHOTOS", 2):
            self.assertIsInstance(self.store.add_automatic(JPEG, noon + 20), int)
            self.store.clear()
            self.assertEqual(self.store.add_automatic(JPEG, noon + 40), "limit")
            self.assertIsInstance(self.store.add_automatic(JPEG, noon + DAY), int)

    def test_settings_survive_restart(self):
        self.assertFalse(self.store.remembering)
        self.store.remembering = True
        self.store.close()
        self.store = memory.MemoryStore(self.folder.name)
        self.assertTrue(self.store.remembering)

    def test_pages_and_time(self):
        ids = [self.store.add(note=str(i)) for i in range(12)]
        rows, more = self.store.page()
        self.assertEqual(([r["id"] for r in rows], more), (ids[:1:-1], True))
        rows, more = self.store.page(rows[-1]["id"])
        self.assertEqual(([r["id"] for r in rows], more), (ids[1::-1], False))
        now = datetime(2026, 12, 29, 15).timestamp()
        self.assertEqual(memory.when(now - 2400, now), "today at 14:20 (40 min ago)")
        self.assertEqual(memory.when(now - DAY, now), "yesterday at 15:00")
        self.assertEqual(memory.when(now - 7 * DAY, now), "on 22 December at 15:00")

    def test_describing(self):
        normal, private, chosen = self.store.add(JPEG), self.store.add(JPEG), self.store.add(JPEG, "my card", keep=True)
        replies = [("Black keys", False), ("Hidden", True), ("A bank card", True)]
        async def fake(photo): return replies.pop(0)
        async def run():
            with patch.object(memory, "describe_photo", fake), patch.dict(os.environ, {"GEMINI_API_KEY": "x"}):
                worker = asyncio.create_task(memory.describe_forever(self.store, asyncio.Event()))
                await asyncio.sleep(.1)
                worker.cancel()
        asyncio.run(run())
        self.assertEqual(self.store.get(normal)["description"], "Black keys")
        self.assertIsNone(self.store.get(private))  # Sensitive automatic photos are dropped.
        self.assertEqual(self.store.get(chosen)["described"], 1)
        self.assertEqual(self.files(), [f"{normal}.jpg", f"{chosen}.jpg"])

if __name__ == "__main__":
    unittest.main()
