import asyncio
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import base64
import memory
import server

# Never touch the real memory folder, and never call Gemini.
FOLDER = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["EDITH_MEMORY_DIR"] = FOLDER.name
os.environ["EDITH_LIE_TESTS_DIR"] = os.path.join(FOLDER.name, "lie-tests")
JPEG = b"\xff\xd8\xff" + b"0" * 50
PHOTO = base64.b64encode(JPEG).decode()

async def fake_gemini(parts, schema):
    if "sensitive" in schema["properties"]: return {"description": "Black keys beside a red mug on a table", "sensitive": False}
    return {"answer": "On the table by the red mug.", "photo": 1}
memory.ask_gemini = fake_gemini

CODE = "a-private-test-code-12345"
ORIGIN = {"origin": "http://testserver"}

class FakeGemini:
    """Offline fake, so tests never spend API quota."""
    def __init__(self):
        self.sent = []
        self.queue = asyncio.Queue()

    async def __aenter__(self): return self
    async def __aexit__(self, *_args): pass
    async def recv(self): return json.dumps({"setupComplete": {}})
    async def send(self, payload):
        data = json.loads(payload)
        self.sent.append(data)
        if "text" in data.get("realtimeInput", {}):
            await self.queue.put(json.dumps({"serverContent": {"outputTranscription": {"text": "Hello"}, "turnComplete": True}}))
    def __aiter__(self): return self
    async def __anext__(self): return await self.queue.get()

class ServerTest(unittest.TestCase):
    def test_static(self):
        with TestClient(server.app) as client:
            self.assertEqual(client.get("/health").json(), {"status": "ok"})
            self.assertIn("EDITH", client.get("/").text)
            self.assertEqual(client.get("/static/app.js").status_code, 200)
            policy = client.get("/static/voice-policy.mjs")
            self.assertEqual(policy.status_code, 200)
            self.assertIn("javascript", policy.headers["content-type"])
            self.assertEqual(client.get("/static/sources.mjs").status_code, 200)
            wake = client.get("/static/wake-word.mjs")
            self.assertEqual(wake.status_code, 200)
            self.assertIn("javascript", wake.headers["content-type"])
            self.assertEqual(client.get("/server.py").status_code, 404)
            self.assertEqual(client.get("/.env").status_code, 404)

    def test_protocol(self):
        self.assertEqual(server.convert_input({"type":"audio", "data":"AAAA"}), {"realtimeInput":{"audio":{"mimeType":"audio/pcm;rate=16000","data":"AAAA"}}})
        self.assertEqual(server.convert_input({"type":"frame", "data":"AAAA"})["realtimeInput"]["video"]["mimeType"], "image/jpeg")
        self.assertEqual(server.convert_input({"type":"audio_end"}), {"realtimeInput":{"audioStreamEnd":True}})
        for event in ({"type":"setup"}, {"type":"audio","data":"a"*24001}, {"type":"text","data":"  "}, []):
            with self.assertRaises(ValueError): server.convert_input(event)

    def test_translation_mode(self):
        def text(event): return server.convert_input(event)["contextUpdate"]["systemInstruction"]["parts"][0]["text"]
        translate = text({"type":"mode","mode":"translate","languages":["en","uz"],"text":"injected"})
        self.assertIn("between English and Uzbek", translate)
        self.assertNotIn("injected", translate)
        setup = server.setup_message("m")["setup"]["systemInstruction"]["parts"][0]["text"]
        self.assertEqual(text({"type":"mode","mode":"assistant"}), setup)
        for pair in (None, [], ["en"], ["en","en"], ["en","xx"], ["en",["uz"]], ["en","uz","ru"], "en"):
            with self.assertRaises(ValueError): server.convert_input({"type":"mode","mode":"translate","languages":pair})
        for mode in (None, "other", []):
            with self.assertRaises(ValueError): server.convert_input({"type":"mode","mode":mode})

    def test_web_search_setup(self):
        with patch.dict(os.environ, {"EDITH_WEB_SEARCH":"on"}):
            setup = server.setup_message("m")["setup"]
            self.assertEqual(setup["tools"][0], {"googleSearch": {}})
            self.assertIn("You can use Google Search", setup["systemInstruction"]["parts"][0]["text"])
        with patch.dict(os.environ, {"EDITH_WEB_SEARCH":"off"}):
            setup = server.setup_message("m")["setup"]
            self.assertEqual([list(tool) for tool in setup["tools"]], [["functionDeclarations"]])
            self.assertIn("Never pretend to have tools, web access", setup["systemInstruction"]["parts"][0]["text"])
        with self.assertRaises(ValueError): server.convert_input({"type":"tools","data":"x"})

    @patch.dict(os.environ, {"GEMINI_API_KEY":"fake-key","EDITH_ACCESS_CODE":CODE})
    def test_bad_password(self):
        with TestClient(server.app) as client, client.websocket_connect("/live", headers=ORIGIN) as ws:
            ws.send_json({"code":"wrong"})
            self.assertEqual(ws.receive_json()["message"], "Incorrect access code.")

    @patch.dict(os.environ, {"GEMINI_API_KEY":"fake-key","EDITH_ACCESS_CODE":CODE,"GEMINI_MODEL":"gemini-live-1"})
    def test_live_bridge(self):
        fake = FakeGemini()
        with patch.object(server,"connect",return_value=fake):
            with TestClient(server.app) as client, client.websocket_connect("/live",headers=ORIGIN) as ws:
                ws.send_json({"code":CODE})
                ready = ws.receive_json()
                self.assertEqual(ready["type"],"ready")
                self.assertEqual(ready["languages"]["uz"],"Uzbek")
                self.assertEqual(ws.receive_json()["type"],"memory_state")
                ws.send_json({"type":"audio","data":"AAAA"})  # Ignored: no conversation yet.
                ws.send_json({"type":"start"})
                self.assertEqual(ws.receive_json()["type"],"live")
                ws.send_json({"type":"mode","mode":"translate","languages":["en","uz"]})
                ws.send_json({"type":"frame","data":"AAAA"})
                ws.send_json({"type":"audio","data":"AAAA"})
                ws.send_json({"type":"audio_end"})
                ws.send_json({"type":"text","data":"Hello"})
                self.assertEqual(ws.receive_json()["data"]["outputTranscription"]["text"],"Hello")
        self.assertEqual(fake.sent[0]["setup"]["model"], "models/gemini-live-1")
        self.assertFalse(fake.sent[0]["setup"]["realtimeInputConfig"]["automaticActivityDetection"]["disabled"])
        self.assertIn("contextUpdate", fake.sent[1])
        self.assertEqual(len(fake.sent),6)

    @patch.dict(os.environ, {"GEMINI_API_KEY":"fake-key","EDITH_ACCESS_CODE":CODE})
    def test_ai_connects_only_on_demand(self):
        opened = []
        def fake_connect(*_args, **_kwargs):
            opened.append(FakeGemini())
            return opened[-1]
        with patch.object(server,"connect",side_effect=fake_connect):
            with TestClient(server.app) as client, client.websocket_connect("/live",headers=ORIGIN) as ws:
                ws.send_json({"code":CODE})
                self.assertEqual(ws.receive_json()["type"],"ready")
                self.assertEqual(ws.receive_json()["type"],"memory_state")
                self.assertEqual(opened, [])
                for count in (1, 2):
                    ws.send_json({"type":"start"})
                    self.assertEqual(ws.receive_json()["type"],"live")
                    self.assertEqual(len(opened), count)
                    ws.send_json({"type":"text","data":"Hello"})
                    self.assertEqual(ws.receive_json()["type"],"content")
                    ws.send_json({"type":"stop"})
                    ws.send_json({"type":"audio","data":"AAAA"})  # Late media never reaches Gemini.
                # Gemini failing ends the conversation but keeps the phone connected.
                ws.send_json({"type":"start"})
                self.assertEqual(ws.receive_json()["type"],"live")
                opened[2].queue.put_nowait("not json")
                ws.send_json({"type":"text","data":"Hello"})
                self.assertEqual([ws.receive_json()["type"] for _ in range(2)],["error","ended"])
                ws.send_json({"type":"start"})
                self.assertEqual(ws.receive_json()["type"],"live")
        self.assertEqual([len(fake.sent) for fake in opened[:2]], [2, 2])

    @patch.dict(os.environ, {"GEMINI_API_KEY":"fake-key","EDITH_ACCESS_CODE":CODE})
    def test_memory_over_the_connection(self):
        fake = FakeGemini()
        def call(name, args, id="c1"):
            fake.queue.put_nowait(json.dumps({"toolCall":{"functionCalls":[{"id":id,"name":name,"args":args}]}}))
            ws.send_json({"type":"audio_end"})  # Wakes the server's event loop from this thread.
        def answer():
            for _ in range(100):
                for sent in list(fake.sent):
                    if "toolResponse" in sent:
                        fake.sent.remove(sent)
                        return sent["toolResponse"]["functionResponses"][0]
                time.sleep(.02)
            self.fail("no tool response")
        with patch.object(server,"connect",return_value=fake):
            with TestClient(server.app) as client, client.websocket_connect("/live",headers=ORIGIN) as ws:
                ws.send_json({"code":CODE})
                ws.receive_json()
                self.assertFalse(ws.receive_json()["on"])
                # Nothing is saved while remembering is off, and saving needs no AI session.
                ws.send_json({"type":"memory_frame","data":PHOTO})
                ws.send_json({"type":"memory_set","on":True})
                state = ws.receive_json()
                self.assertEqual((state["on"], state["count"]), (True, 0))
                ws.send_json({"type":"memory_frame","data":base64.b64encode(b"not a jpeg").decode()})
                ws.send_json({"type":"memory_frame","data":PHOTO})
                ws.send_json({"type":"memory_frame","data":PHOTO})  # Too soon after the first.
                self.assertEqual(ws.receive_json()["count"], 1)
                ws.send_json({"type":"memory_photo","id":1})
                self.assertEqual(ws.receive_json()["data"], PHOTO)
                for bad in ("1", True, -1, 1.5, None): ws.send_json({"type":"memory_photo","id":bad})
                time.sleep(.2)
                ws.send_json({"type":"start"})
                self.assertEqual(ws.receive_json()["type"],"live")
                call("find_memory", {"question":"Where are my keys?","keywords":"keys keychain"})
                match = ws.receive_json()
                self.assertEqual((match["type"], match["data"]), ("memory_match", PHOTO))
                found = answer()
                self.assertEqual(found["id"], "c1")
                self.assertIn("red mug", found["response"]["looking_at_the_photos_again"])
                call("find_memory", {"question":"Where is my passport?","keywords":"passport"})
                self.assertEqual(answer()["response"], {"found": False})
                ws.send_json({"type":"frame","data":PHOTO})
                time.sleep(.1)
                call("remember_this", {"note":"Parked on level 3"})
                self.assertEqual(ws.receive_json()["count"], 2)
                self.assertEqual(answer()["response"], {"saved": True, "with_photo": True})
                call("set_remembering", {"on": False})
                self.assertFalse(ws.receive_json()["on"])
                self.assertFalse(answer()["response"]["remembering"])
                for name, args in (("set_remembering", {"on":"yes"}), ("remember_this", {"note":" "}), ("run_shell", {}), ("set_remembering", None)):
                    call(name, args)
                    self.assertIn("error", answer()["response"])
                ws.send_json({"type":"memory_clear"})
                while (message := ws.receive_json())["type"] != "memory_state": pass
                self.assertEqual(message["count"], 0)
        self.assertEqual(list(Path(FOLDER.name, "photos").iterdir()), [])

if __name__ == "__main__":
    unittest.main()
