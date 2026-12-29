# EDITH workspace guide

EDITH is an iPhone-first voice and vision assistant. Safari captures audio and optional camera frames. A Python server on the Windows PC relays an authenticated session to Gemini Live.

## Active version

- Work in `edith-v3/` (v0.3) unless the task names another version. `edith-v1/` and `edith-v2/` are previous releases.
- See the [v3 README](edith-v3/README.md) for user-facing setup and behavior. Check the version served on port 8000 before testing a phone link. The Cloudflare tunnel forwards whichever server owns that port.

## Development progress

| Feature | Status |
| --- | --- |
| Voice assistant and tap-to-talk | Implemented |
| Live vision | Implemented |
| Hands-free conversation | Implemented |
| “Hey EDITH” wake phrase | Implemented in v3 as a local, foreground prototype. Offline tests pass. iPhone Safari validation is pending. |
| Dedicated translation mode | Planned |
| Web search | Planned |
| Personal memory | Planned |
| Smart glasses integration | Planned |

The current priority is verifying v3 on an iPhone. Train with three samples, enter standby, say “Hey EDITH,” wait for the tone, ask one question, and confirm the app returns to standby after the reply. Also check that ending the session or backgrounding Safari releases the microphone and camera.

## Code map

| Path under `edith-v3/` | Responsibility |
| --- | --- |
| `start.py` | Prompts for the Gemini API key, prints the EDITH access code, and launches Uvicorn on `127.0.0.1:8000` |
| `server.py` | Serves the frontend and bridges the authenticated `/live` WebSocket to Gemini Live. Owns message validation, the single-session limit, and the ten-minute timeout. |
| `static/app.js` | Session UI, tap-to-talk and hands-free controls, wake mode, capture, and playback |
| `static/pcm-worklet.js` | Converts microphone input to 16 kHz mono PCM |
| `static/voice-policy.mjs` | Echo guard and voice status |
| `static/wake-word.mjs` | On-device audio segmentation, feature extraction, and matching against three enrolled samples |
| `tests/` | Offline server, PCM, voice policy, and wake-word tests |

## Capture and connection behavior

- Keep the Gemini API key on the server. The browser uses the separate EDITH access code. Keep both credentials out of files, logs, and chat.
- Wake mode trains and waits locally. During training and standby, the app sends no microphone audio or camera frames. The Gemini session is already open and its time limit still applies. After the reply, the app disables the camera and returns to standby.
- Wake enrollment stores feature templates per browser origin. A new tunnel hostname requires fresh enrollment. **Forget phrase** clears the saved templates.
- Preserve tap-to-talk, hands-free echo suppression, and capture cleanup when changing shared voice code. Keep JavaScript MIME registration for `.mjs` in `server.py` so Windows serves modules Safari can load.
- Use localhost for desktop testing and HTTPS for iPhone microphone and camera testing. A temporary Cloudflare URL is publicly reachable while its tunnel runs. Keep using the app's access code.

## Run and verify on Windows

From the workspace root:

```powershell
Set-Location .\edith-v3
.\.venv\Scripts\python.exe start.py
```

If the virtual environment is missing, create it with an installed Python 3.11 or later using `-m venv .venv`. Install the runtime packages with `.\.venv\Scripts\python.exe -m pip install -r requirements.txt`. Enter the Gemini API key at the prompt. Use the EDITH access code printed by the running server when connecting from the browser.

Run the offline checks from `edith-v3/`:

```powershell
.\.venv\Scripts\python.exe -m pip install httpx
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
node tests/test_pcm.cjs
node tests/test_voice_policy.mjs
node tests/test_wake_word.mjs
```

The offline suite uses fake Gemini and synthetic wake inputs. Record iPhone Safari and live Gemini verification separately when reporting results.
