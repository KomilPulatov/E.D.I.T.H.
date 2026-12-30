import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import glasses
import server

FOLDER = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
CODE = "a-private-test-code-12345"
SHOW = """
    Name                   : Wi-Fi
    State                  : connected
    SSID                   : Home
    AP BSSID               : 00:11:22:33:44:55
    Profile                : Home 1

    Name                   : Wi-Fi 2
    State                  : disconnected
"""


class FakeGlasses:
    watcher = None
    def watch(self, watcher): self.watcher = watcher


class GlassesTest(unittest.TestCase):
    def test_messages_as_a_real_cy05_sends_them(self):
        self.assertEqual(glasses.frame(0x67, b"\x30").hex(), "ab5500036730" + "97")
        stream = bytearray.fromhex("00ff ac5500051739340084 ac55000f2544482d5477492d31433433303862 ac5500")
        found = glasses.replies(stream)
        self.assertEqual([c for c, _ in found], [0x17, 0x25])
        self.assertEqual((glasses.battery_level(found[0][1]), glasses.wifi_name(found[1][1])), (94, "DH-TwI-1C4308"))
        self.assertEqual(stream.hex(), "ac5500")  # The rest has not arrived yet.
        self.assertEqual(glasses.replies(bytearray.fromhex("ac5500051739340085")), [])  # Wrong checksum.

    def test_wifi_uses_a_free_adapter_or_returns_home(self):
        for text, adapter, home in ((SHOW, "Wi-Fi 2", None), (SHOW.split("\n\n")[0], "Wi-Fi", "Home 1")):
            calls, wifi = [], glasses.Wifi()
            def netsh(*args, text=text):
                calls.append(args)
                joined = any(c[0] == "connect" for c in calls)
                return f"    Name : {wifi.adapter}\n    State : connected\n    SSID : Specs\n" if joined else text
            with patch.object(glasses.Wifi, "netsh", staticmethod(netsh)), patch.object(glasses.time, "sleep"):
                wifi.join("Specs")
                self.assertEqual((wifi.adapter, wifi.home), (adapter, home))
                wifi.leave()
            self.assertIn(("delete", "profile", "name=Specs"), calls)
            self.assertEqual(calls[-1], ("connect", "name=Home 1", "interface=Wi-Fi") if home else ("delete", "profile", "name=Specs"))

    def test_only_measurements_leave(self):
        self.assertIsNone(glasses.face(Obj(face_landmarks=[], face_blendshapes=[])))
        points = [Obj(x=n / 1000, y=.5) for n in range(478)]
        found = glasses.face(Obj(face_landmarks=[points], face_blendshapes=[[Obj(category_name="jawOpen", score=.25)]]))
        self.assertEqual(found, {"points": {"1": .001, "234": .234, "454": .454}, "shapes": {"jawOpen": .25}})

    @patch.dict(os.environ, {"GEMINI_API_KEY": "fake-key", "EDITH_ACCESS_CODE": CODE, "EDITH_MEMORY_DIR": FOLDER.name, "EDITH_LIE_TESTS_DIR": FOLDER.name + "/lie-tests"})
    def test_over_the_connection(self):
        fake = FakeGlasses()
        with patch.object(server.app.state, "glasses", fake, create=True), TestClient(server.app) as client:
            with client.websocket_connect("/live", headers={"origin": "http://testserver"}) as ws:
                ws.send_json({"code": CODE})
                self.assertTrue(ws.receive_json()["glasses"])
                ws.receive_json()
                self.assertIsNone(fake.watcher)  # No video until asked.
                ws.send_json({"type": "truth_glasses", "on": True})
                ws.send_json({"type": "truth_clear"})
                self.assertEqual(ws.receive_json()["type"], "truth_saved")
                thread = threading.Thread(target=lambda: (fake.watcher("state", {"state": "live", "message": "", "battery": 90}), fake.watcher("face", None)))
                thread.start(), thread.join()
                self.assertEqual(ws.receive_json(), {"type": "glasses_state", "state": "live", "message": "", "battery": 90})
                self.assertEqual(ws.receive_json(), {"type": "glasses_face", "face": None})
                ws.send_json({"type": "truth_glasses", "on": False})
                ws.send_json({"type": "truth_clear"})
                ws.receive_json()
                self.assertIsNone(fake.watcher)
                ws.send_json({"type": "truth_glasses", "on": True})
            self.assertIsNone(fake.watcher)  # Disconnecting stops the video.


if __name__ == "__main__":
    unittest.main()
