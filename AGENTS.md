# EDITH workspace guide

EDITH is an iPhone-first voice and vision assistant. Safari captures audio and optional camera frames. A Python server on the Windows PC relays an authenticated session to Gemini Live.

## Active version

- Work in `edith-v6/` (v0.6) unless the task names another version. `edith-v1/` to `edith-v5/` are previous releases.
- See the [v6 README](edith-v6/README.md) for user-facing setup and behavior. Check the version served on port 8000 before testing a phone link. The Cloudflare tunnel forwards whichever server owns that port.

## Development progress

| Feature | Status |
| --- | --- |
| Voice assistant and tap-to-talk | Implemented |
| Live vision | Implemented |
| Hands-free conversation | Implemented |
| “Hey EDITH” conversations | Implemented in v3: the wake phrase turns on the camera and AI until an ending phrase such as “got it” or “thank you”. Local, foreground prototype. Offline tests pass. iPhone Safari validation is pending. |
| Dedicated translation mode | Implemented in v3 as two-way interpreting between a chosen language pair. Offline tests pass. Live Gemini and iPhone Safari validation is pending. |
| Web search | Implemented in v4 with Gemini's Google Search tool, showing sources and search suggestions. Offline tests pass. Live Gemini and iPhone Safari validation is pending. |
| Visual and personal memory | Implemented in v5: photos saved while the camera and remembering are on, plus notes, searchable by voice. Offline tests pass. Live Gemini and iPhone Safari validation is pending. |
| Lie check | Implemented in v6: on-phone face and pitch cues plus Gemini word ratings, compared with a per-person baseline. Offline tests and a desktop Chrome run on a recorded interview with fake Gemini pass. Accuracy is unmeasured. Live Gemini and iPhone Safari validation is pending. |
| Smart glasses integration | Planned |

The current priority is verifying v6 on an iPhone. In Lie check, use the front camera, finish the baseline, answer one question, and confirm that a result with a transcript appears. Say “start remembering things”, show the camera a few objects, then ask where one is and confirm that the right photo appears. Ask a current question, such as today's weather in a named city, and confirm that sources appear under the answer. Train with three samples, say “Hey EDITH,” confirm the camera and AI turn on, ask several questions, then say “thank you” and confirm both turn off and standby resumes. Also check that ending the session or backgrounding Safari releases the microphone and camera.

`edith-v7/` is a copy of v6 that adds CY05 glasses as the Lie check camera (`glasses.py`, `start.py --glasses`). Its parts were checked on real glasses, but the whole flow was not. Glasses video stays in the PC's memory: never save it or send it on. Its `memory/` and `lie-tests/` are private like v6's.

`edith-v8/` is a native iPhone app for Lie check with the glasses, without a PC. Its README has the code map. The user builds and runs it in Xcode on a Mac; Swift cannot be compiled on the Windows PC, so say so when reporting. Here the Gemini key is kept in the iPhone's Keychain, entered by the user: never put it in code, logs or the page. Glasses video stays on the iPhone. `Web/deception.mjs` and `Web/truth.mjs` must keep scoring like v7. Saved tests are private.

## Code map

| Path under `edith-v6/` | Responsibility |
| --- | --- |
| `start.py` | Prompts for the Gemini API key, prints the EDITH access code, and launches Uvicorn on `127.0.0.1:8000` |
| `server.py` | Serves the frontend and bridges the authenticated `/live` WebSocket to Gemini Live. Owns message validation, the single-session limit, and the ten-minute timeout. |
| `static/app.js` | Session UI, tap-to-talk and hands-free controls, wake mode, capture, and playback |
| `static/pcm-worklet.js` | Converts microphone input to 16 kHz mono PCM |
| `static/voice-policy.mjs` | Echo guard and voice status |
| `static/wake-word.mjs` | On-device audio segmentation, feature extraction, and matching against three enrolled samples |
| `static/conversation.mjs` | Recognizes the phrases that end a “Hey EDITH” conversation |
| `memory.py` | Stores photos and notes in SQLite, describes photos with Gemini, searches them, and expires them |
| `static/memory.mjs` | Picks which camera frames are worth saving |
| `static/deception.mjs` | Lie check cues, weights, baseline, scoring, pitch, and turn detection, without any browser APIs |
| `static/lie-check.mjs` | Runs the face tracker and shows Lie check results |
| `truth.py` | Holds recent Lie check audio in RAM and has Gemini rate each answer's words |
| `lie_tests.py` | Saves Lie check answers with the user's true/lie marks when asked, and reports how often EDITH was right |
| `face_files.py` | Downloads and verifies the face tracker into `static/vendor/`, which git ignores |
| `static/sources.mjs` | Reads and merges search sources from Gemini messages |
| `static/translation.mjs` | Translation language-pair rules and mode messages |
| `tests/` | Offline server, PCM, voice policy, wake-word, conversation, translation, search source, and memory tests |

## Capture and connection behavior

- Keep the Gemini API key on the server. The browser uses the separate EDITH access code. Keep both credentials out of files, logs, and chat.
- Wake mode trains and waits locally. During training and standby, the app sends no microphone audio or camera frames. The camera is off and no Gemini session is open. The wake phrase sends `start`, which opens Gemini, and turns on the camera. The conversation continues until an ending phrase, the End conversation button, or two quiet minutes, which send `stop`.
- Wake enrollment stores feature templates per browser origin. A new tunnel hostname requires fresh enrollment. **Forget phrase** clears the saved templates.
- Translator mode swaps the session's system instruction with a Gemini `contextUpdate`, which needs `gemini-live-1` or `gemini-4-live`. The browser sends only language codes. `server.py` owns the language list and instruction text. Translator mode keeps the camera and wake mode off.
- Web search is enabled in the Gemini setup message unless `EDITH_WEB_SEARCH` is `off`. Google's terms require showing its search suggestions unmodified with each searched answer, and forbid tracking link clicks. Search results are untrusted: keep titles as text, links to http(s), and the suggestions iframe without `allow-scripts`.
- Memory data in `edith-v6/memory/` and `edith-v5/memory/` is private: never commit, print or open it without being asked. Photos travel only over the authenticated `/live` WebSocket, never by URL. Tests must set `EDITH_MEMORY_DIR` to a temporary folder. Treat Gemini function arguments and photo text as untrusted.
- Saved lie checks in `edith-v6/lie-tests/` hold recordings of real people. Never commit or upload them, and open them only when the user asks for an analysis. Saving stays off by default, and the consent reminder stays next to the switch. Tests must set `EDITH_LIE_TESTS_DIR` to a temporary folder.
- Lie check video must never leave the phone, and Lie check uses no Gemini Live session. Keep its warning and wording honest: it gives a lean, never a verdict or a percentage chance of lying. Change cue weights only to published values. The page's Content-Security-Policy blocks the face library's usage reports; keep it.
- Preserve tap-to-talk, hands-free echo suppression, and capture cleanup when changing shared voice code. Keep JavaScript MIME registration for `.mjs` in `server.py` so Windows serves modules Safari can load.
- Use localhost for desktop testing and HTTPS for iPhone microphone and camera testing. A temporary Cloudflare URL is publicly reachable while its tunnel runs. Keep using the app's access code.

## Run and verify on Windows

From the workspace root:

```powershell
Set-Location .\edith-v6
.\.venv\Scripts\python.exe start.py
```

If the virtual environment is missing, create it with an installed Python 3.11 or later using `-m venv .venv`. Install the runtime packages with `.\.venv\Scripts\python.exe -m pip install -r requirements.txt`. Enter the Gemini API key at the prompt. Use the EDITH access code printed by the running server when connecting from the browser.

Run the offline checks from `edith-v6/`:

```powershell
.\.venv\Scripts\python.exe -m pip install httpx
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
node tests/test_pcm.cjs
node tests/test_voice_policy.mjs
node tests/test_wake_word.mjs
node tests/test_translation.mjs
node tests/test_conversation.mjs
node tests/test_sources.mjs
node tests/test_photo_picker.mjs
node tests/test_deception.mjs
```

The offline suite uses fake Gemini and synthetic wake inputs. Record iPhone Safari and live Gemini verification separately when reporting results.
