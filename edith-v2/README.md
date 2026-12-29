# EDITH / Phone prototype v0.2

A private browser-based voice and vision assistant. Your iPhone connects to a small Python server, which bridges the session to Google's Gemini Live API. The phone can be replaced with a different client later.

## What's new in v0.2

- Select **Hands-free**, then tap **Start hands-free** once. Speak normally, pause, listen to the reply, and speak again. Tap **Stop microphone** to end continuous streaming.
- **Tap to talk** is still available; stop the microphone before changing modes.
- Automatic voice activity detection (700 ms end-of-speech silence configuration) finds conversational pauses.
- Echo guard: microphone hardware remains enabled but the outgoing audio is replaced by silence during replies and a short playback tail. This is deliberately half-duplex; talking over EDITH is not supported yet.
- Hands-free requires the screen/app in the foreground. Continuous audio and optional camera frames are sent to Gemini and may incur usage charges. No wake word or background operation.

## Run on Windows (PowerShell)

Extract this ZIP. In Terminal or PowerShell, navigate to the extracted `edith` folder containing `start.py`. Use Python 3.11 or later.

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe start.py
```

Paste your Gemini API key at the hidden terminal prompt and press Enter. The key is not stored on disk or sent to the browser. The terminal prints a new random EDITH access code; keep it private. Leave this terminal running.

First test in your PC browser at http://127.0.0.1:8000. Click Connect, enter the EDITH access code (not the Gemini API key), and try a typed query or tap-to-talk. Allow microphone access when prompted.

## Open on iPhone

A normal HTTP LAN address will not allow Safari to access the microphone and camera. Use HTTPS. For a temporary, private test:

1. Install Cloudflare's cloudflared executable: https://developers.cloudflare.com/tunnel/downloads/
2. Open another terminal on the same PC and run:

```powershell
cloudflared tunnel --url http://127.0.0.1:8000
```

3. Open the temporary HTTPS URL it prints in Safari on your iPhone. Enter the EDITH access code from the Python terminal. The URL is publicly reachable; the random access code protects the Gemini session. Don't share either, and stop the tunnel when finished.
4. Tap **Enable camera**, point at something, tap **Tap to speak**, ask a question and tap **Tap to finish**. Alternatively select **Hands-free** and tap **Start hands-free**. You can also type a question while the microphone is off.
5. Optional: Safari's Share menu → Add to Home Screen.

If microphone audio doesn't play, tap to speak to unlock audio playback and check silent mode/volume. If the Gemini session cannot start, check API key, quota, regional and model availability. The default is `gemini-live-1`; to use another compatible live AUDIO model, set the environment variable `GEMINI_MODEL` in PowerShell before launching the server.

## How it works
- **Frontend:** vanilla HTML/CSS and JavaScript; MediaDevices camera/mic APIs and Web Audio.
- **Voice:** microphone converts to mono 16 kHz PCM with AudioWorklet; tap-to-talk or hands-free streams audio; automatic activity detection segments turns, and audioStreamEnd informs the provider when the mic stops. Gemini returns 24 kHz PCM for playback plus transcripts.
- **Vision:** sends JPEG camera frames at most once a second, only while enabled.
- **Backend:** FastAPI authorizes the session, constructs Gemini setup, validates media message types/sizes and relays over WebSocket. API key stays on backend.
- **Security:** random per-launch access code, one active session per server, ten-minute cap, loopback bind; no app recording or transcript persistence. Camera/mic stop at disconnect or when the app is hidden. Clear only removes the visible transcript; it does not reset context in the current Gemini session. Data sent to Gemini is subject to Google's data terms; do not use sensitive camera/audio content. This is not a multi-user production service.
- **Extensibility:** frontend speaks the small `/live` JSON protocol, so a glasses client can send the same media messages when compatible hardware is available.

## Offline verification

```powershell
.\.venv\Scripts\python.exe -m pip install httpx
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
node tests/test_pcm.cjs
node tests/test_voice_policy.mjs
```

The tests use a fake Gemini connection and check routing, authorization, message mapping, bidirectional bridging, PCM conversion and microphone echo-guard policy. Actual Gemini responses, latency and iPhone Safari hardware behavior must be tested with your own API key and phone. Native tool calling, web search, persistent memory, hands-free background operation, wake word, full-duplex barge-in and Home Assistant control are not included in v0.2.

Official references: https://ai.google.dev/gemini-api/docs/live ; https://ai.google.dev/api/live ; https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/
