"""EDITH private prototype: a narrow, authenticated bridge to Gemini Live."""
import asyncio
import hmac
import json
import logging
import mimetypes
import os
from pathlib import Path
from urllib.parse import urlencode, urlsplit

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from websockets.asyncio.client import connect


# Windows can register .mjs as plain text, which browsers reject for module imports.
mimetypes.add_type("text/javascript", ".mjs")
BASE = Path(__file__).resolve().parent
app = FastAPI(title="EDITH", docs_url=None, redoc_url=None, openapi_url=None)
log = logging.getLogger("edith")
LIVE_ENDPOINT = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
SESSION_LIMIT = 600
session_slot = asyncio.Lock()


def setup_message(model):
    return {"setup": {
        "model": model if model.startswith("models/") else "models/" + model,
        "generationConfig": {"responseModalities": ["AUDIO"]},
        "systemInstruction": {"parts": [{"text": (
            "You are EDITH, a concise personal voice assistant. "
            "Explain what is visible only when camera context is provided; admit uncertainty. "
            "Reply in the language the user uses, including English, Uzbek or Russian. "
            "Translate accurately when requested. Never pretend to have tools, web access, "
            "location, identity recognition or device controls that are not connected. "
            "Keep spoken answers concise unless asked for detail."
        )}]},
        "realtimeInputConfig": {"automaticActivityDetection": {"disabled": False, "silenceDurationMs": 700}},
        "inputAudioTranscription": {},
        "outputAudioTranscription": {},
    }}


def convert_input(event):
    """Only allow known media messages; no client-provided model or tool configuration."""
    if not isinstance(event, dict):
        raise ValueError("Invalid message")
    kind = event.get("type")
    data = event.get("data")
    if kind == "audio" and isinstance(data, str) and 0 < len(data) <= 24000:
        return {"realtimeInput": {"audio": {"mimeType": "audio/pcm;rate=16000", "data": data}}}
    if kind == "frame" and isinstance(data, str) and 0 < len(data) <= 240000:
        return {"realtimeInput": {"video": {"mimeType": "image/jpeg", "data": data}}}
    if kind == "text" and isinstance(data, str) and 0 < len(data.strip()) <= 2000:
        return {"realtimeInput": {"text": data.strip()}}
    if kind == "audio_end":
        return {"realtimeInput": {"audioStreamEnd": True}}
    raise ValueError("Unsupported message")


@app.get("/")
async def root():
    return FileResponse(BASE / "static" / "index.html", headers={"Cache-Control": "no-store"})


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.websocket("/live")
async def live(ws: WebSocket):
    origin = ws.headers.get("origin", "")
    host = ws.headers.get("host", "").lower()
    if not origin or urlsplit(origin).netloc.lower() != host:
        await ws.close(code=1008)
        return
    await ws.accept()
    key = os.getenv("GEMINI_API_KEY", "")
    code = os.getenv("EDITH_ACCESS_CODE", "")
    if not key or len(code) < 16:
        await ws.send_json({"type": "error", "message": "Server needs GEMINI_API_KEY and a strong EDITH_ACCESS_CODE."})
        await ws.close(code=1008)
        return
    try:
        auth = await asyncio.wait_for(ws.receive_json(), timeout=12)
        supplied = auth.get("code", "") if isinstance(auth, dict) else ""
        if not isinstance(supplied, str) or not hmac.compare_digest(supplied.encode(), code.encode()):
            await ws.send_json({"type": "error", "message": "Incorrect access code."})
            await ws.close(code=1008)
            return
    except (TimeoutError, WebSocketDisconnect, ValueError):
        return
    if session_slot.locked():
        await ws.send_json({"type": "error", "message": "EDITH already has an active session."})
        await ws.close(code=1013)
        return

    async with session_slot:
        model = os.getenv("GEMINI_MODEL", "gemini-live-1")
        try:
            async with asyncio.timeout(SESSION_LIMIT):
                # Long-lived API key exists only in this server process.
                async with connect(LIVE_ENDPOINT + "?" + urlencode({"key": key}),
                                   open_timeout=15, max_size=4 * 1024 * 1024) as upstream:
                    await upstream.send(json.dumps(setup_message(model)))
                    confirmation = json.loads(await asyncio.wait_for(upstream.recv(), timeout=20))
                    if "setupComplete" not in confirmation:
                        raise RuntimeError("Live setup rejected")
                    await ws.send_json({"type": "ready", "model": model, "limit": SESSION_LIMIT})

                    async def client_to_gemini():
                        while True:
                            event = await ws.receive_json()
                            try:
                                payload = convert_input(event)
                            except ValueError:
                                await ws.send_json({"type": "error", "message": "Unsupported media message."})
                                return
                            await upstream.send(json.dumps(payload))

                    async def gemini_to_client():
                        async for raw in upstream:
                            message = json.loads(raw)
                            # Forward only conversational events, not provider metadata.
                            if "serverContent" in message:
                                await ws.send_json({"type": "content", "data": message["serverContent"]})
                            if "goAway" in message:
                                await ws.send_json({"type": "notice", "message": "Gemini will close the session soon. Reconnect when needed."})

                    tasks = [asyncio.create_task(client_to_gemini()), asyncio.create_task(gemini_to_client())]
                    try:
                        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                        for task in done:
                            task.result()
                    finally:
                        for task in tasks:
                            task.cancel()
                        await asyncio.gather(*tasks, return_exceptions=True)
        except WebSocketDisconnect:
            pass
        except TimeoutError:
            await safe_send(ws, {"type": "notice", "message": "Session timed out. Start a new session."})
        except Exception as exc:
            # Never log URLs, credentials, images, audio, or transcripts.
            log.warning("Live session ended: %s", type(exc).__name__)
            await safe_send(ws, {"type": "error", "message": "Gemini connection failed or ended. Check your key, quota, model and Internet connection."})
        finally:
            try:
                await ws.close()
            except (RuntimeError, WebSocketDisconnect):
                pass


async def safe_send(ws, data):
    try:
        await ws.send_json(data)
    except (RuntimeError, WebSocketDisconnect, OSError):
        pass


app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")
