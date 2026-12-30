# EDITH / Phone prototype v0.7

A private browser-based voice and vision assistant. Your iPhone connects to a small Python server, which bridges the session to Google's Gemini Live API. The phone can be replaced with a different client later.

## What's new in v0.7 — Glasses camera

Lie check can use CY05 smart glasses as its camera. **This has not been run from start to finish yet.** Bluetooth control, joining the glasses' Wi-Fi and their live video were each checked on a real CY05.

1. Give the PC a second internet connection (cable, iPhone hotspot over USB, or another Wi-Fi adapter). The glasses need a Wi-Fi adapter to themselves.
2. Turn on the glasses, close the Star Glasses app, and run `.\.venv\Scripts\python.exe start.py --glasses`. Stopping EDITH puts the PC's Wi-Fi back.
3. In **Lie check**, tap **Use glasses camera**. The PC tracks the face, and the iPhone is the microphone, because the glasses' live sound is silent.

Video is measured in the PC's memory and is never saved or sent on. Only face measurements go to the phone.

## Added in v0.6 — Lie check

Lie check films a person while they talk and says whether each answer **leans lie**, **leans truth** or is **unclear**, with the reasons. A weak result says **slightly leans**; honest answers often get that too.

**It is often wrong.** Audio-visual systems reach about 57–59% on people they were not trained on, where guessing gets 50% ([Guo et al.](https://arxiv.org/abs/2405.06995)). EDITH's own accuracy has not been measured. Nerves, stress or a hard question can look the same as a lie. Use it for demos and games, never to accuse someone or decide anything about them.

1. Tell the person what it does and get their OK. Recording rules differ by country, and the EU bans inferring emotions at work and in education.
2. Turn the microphone off, select **Lie check**, and tap **Start lie check**. The first start downloads the face tracker, which can take a while.
3. Film their face from the front, close and in good light. Use **Use front camera** to try it on yourself.
4. **Baseline:** ask easy questions they have no reason to lie about, until it reaches 100%. It needs at least 15 seconds of real speech without the pauses, and about 60 words, or 45 seconds if they say little. EDITH suggests questions that get longer answers. The person can speak **English, Russian or Uzbek**; words in other languages are not judged.
5. Ask your question. The answer is checked about two seconds after they stop talking. Answers over 30 seconds are split.
6. Stop and start again for another person.

How it decides: each cue is compared with the same person's baseline and weighted by the average difference between lies and truths (*d*) across 120 samples of people, [DePaulo et al. 2003](https://pubmed.ncbi.nlm.nih.gov/12555795/).

| Measured | Cues (*d*; positive means more when lying) |
|---|---|
| Face, about 15 times a second on the phone | Chin raise +0.25, pressed lips +0.16, blinking +0.07, looking away +0.01, smiling 0.00 |
| Voice, on the phone | Pitch +0.21 |
| Words, rated by Gemini | Admits not remembering −0.42, details −0.30, sounding unsure +0.30, corrects themselves −0.29, makes sense −0.25, negativity +0.21, repeated words +0.21 |

- Looking away, blinking and smiling are shown but barely count, because the research found almost no difference. Micro-expressions are not used: they are too brief for this frame rate.
- The words weigh most. The halved total and the cut-off for a "lean" are this project's own choices, not published values.
- The words of the whole baseline are rated together. Answers under 8 words are judged on face and voice only.
- It also points out possible conflicts with the person's earlier answers in the same check, quoting both, and suggests a question with a checkable detail.
- Speech counts only while the filmed mouth moves, so your questions are skipped. With several faces in view it may follow the wrong one.
- **Saving tests:** turn on **Save this test** before you start to keep each answer's audio, words, measurements and score in `edith-v7/lie-tests/` on this PC. It is off each time you connect. Get the person's OK to be recorded first. Then tap **It was true** or **It was a lie** on each card. `.\.venv\Scripts\python.exe lie_tests.py` prints how often EDITH was right. Under 50 marked answers, that is mostly luck. **Delete all** removes every saved test. Git ignores the folder.
- **Privacy:** video stays on the phone. Microphone audio goes to this PC, and each answer's audio, which may include a bit of your question, goes to Gemini. Unless you save the test, the last 40 seconds of audio and the answers' text are held only in RAM. The page is blocked from sending the face library's usage reports to Google.
- **Cost:** one Gemini request per baseline part or answer and one for the whole baseline, using the memory model. Set `EDITH_TRUTH_MODEL` to change it. A connection is limited to 200.
- `start.py` downloads the face tracker (MediaPipe, 18 MB) once into `static/vendor/` and checks it against pinned hashes.
- v0.6 starts with an empty memory. To bring yours, stop EDITH and copy `edith-v6/memory/` into `edith-v7/`.

## Visual memory (v0.5)

1. Turn on the camera and say “start remembering things”, or tap **Start remembering**. The camera view shows **SAVING PHOTOS**. It stays on, even after a restart, until you say “stop remembering” or tap the button.
2. EDITH saves a photo when the scene changes, at most every 10 seconds, and once a minute if nothing changes.
3. Ask later: “Where did I leave my keys?” EDITH searches the descriptions, looks at up to three matching photos again, answers, and shows the photo.
4. Say “remember this” or “remember that I parked on level 3” to save one thing permanently, even when remembering is off.
5. Open **Memory** to see, keep or delete photos and notes. Automatic photos are deleted after 7 days unless kept.

With remembering on, two quiet minutes or a dropped AI session in **Hey EDITH** mode turn off only the AI; the camera keeps saving. “Thank you” still turns off the camera, which stops saving. Remembering needs the page open and the screen on.

- **Storage:** photos and `memory.db` are in `edith-v6/memory/` on this PC, ignored by git and **not encrypted**. Delete that folder while EDITH is stopped to erase everything.
- **Privacy:** saved photos are sent to Gemini to be described, and again when you ask about them. Photos may include other people, so ask first. Automatic photos that clearly show passwords, bank cards, identity documents or undressed people are meant to be deleted once described, but this can miss some.
- **Cost:** descriptions use `gemini-3.1-flash-lite`; set `EDITH_MEMORY_MODEL` to change it. Automatic saving stops at 1,000 photos a day.
- EDITH can miss or misjudge small, blurry or hidden things, and objects may have moved since the photo.

## What's new in v0.4 — web search

Ask about anything current, such as news, weather, prices or opening hours. EDITH decides when to search Google, answers by voice, and shows its sources and Google's search suggestions under the answer. It does not know your location, so name the city.

- Works in **Tap to talk**, **Hands-free**, **Hey EDITH** and typed questions. Translator mode is told not to search.
- Opening a source leaves the EDITH page, which closes the session as a privacy measure. Reconnect when you return.
- Google bills each search, and one question can use several. When checked in December 2026, paid keys included 5,000 searches a month, then $14 per 1,000. See https://aistudio.google.com/docs/pricing.
- Google may keep prompts, context and answers for 30 days when search is used. See https://aistudio.google.com/docs/terms.
- To turn search off, run `$env:EDITH_WEB_SEARCH = "off"` in PowerShell before launching the server.
- Answers can still be wrong. Check the sources for anything important.

## Translator mode

1. Connect EDITH, turn the microphone off, and select **Translator**.
2. Choose the two languages. EDITH translates in both directions, so either person can speak.
3. Use **Tap to talk** or **Hands-free**, or type text. Let each translation finish before the next person speaks.
4. Select **Assistant** to return to normal conversation.

The language pair is remembered on this browser. The camera and **Hey EDITH** are unavailable in Translator mode. Switching modes updates the open Gemini session, which requires `gemini-live-1` (the default) or `gemini-4-live`. Translations can be wrong; do not rely on them for medical, legal or safety decisions.

## What's new in v0.3 — "Hey EDITH" conversations

1. Connect EDITH, select **Hey EDITH**, and tap **Train on this phone**. Allow the microphone and camera.
2. Say “Hey EDITH” in your normal voice and pause for a second. Repeat until three matching samples are collected; a bad take is ignored. EDITH then starts waiting. Next time, tap **Wait for “Hey EDITH”**.
3. Say “Hey EDITH”. After the rising tone, the camera turns on and the AI connects. Talk freely, with as many questions as you like.
4. Say “got it” or “thank you” to finish. The camera and AI switch off and EDITH waits again. “Thanks”, “that's all”, “bye”, “rahmat” and “спасибо” also work, as does **End conversation**. The phrase must be the whole sentence, so “how do I say thank you?” does not end it.

A conversation also ends after two quiet minutes, or at the ten-minute session cap. Each conversation is a new AI session and does not remember the previous one. The ending phrase is read from Gemini's transcript, so it can be missed or misheard.

While waiting and training, audio is processed on the phone, the camera is off, and there is no Gemini session. Voice feature templates (not raw recordings) are saved in local browser storage if available. **Forget phrase** deletes the saved templates. A new temporary tunnel hostname will need fresh enrollment because browsers isolate storage by origin.

The detector is a small speaker-dependent DSP prototype: energy segmentation, mel-frequency cepstral coefficients, and Dynamic Time Warping against three enrollment examples. It is not a pretrained speech model or an identity authentication system. It may miss real utterances or falsely activate, especially in noise or if another person speaks similarly. Test with your voice before relying on it. Train in a quiet place and pause between the wake phrase and your request. Screen/app must remain in foreground; a native app with a trained keyword model is a later upgrade. Use tap-to-talk if wake detection fails.

## What's new in v0.2

- Select **Hands-free**, then tap **Start hands-free** once. Speak normally, pause, listen to the reply, and speak again. Tap **Stop microphone** to end continuous streaming.
- **Tap to talk** is still available; stop the microphone before changing modes.
- Automatic voice activity detection (700 ms end-of-speech silence configuration) finds conversational pauses.
- Echo guard: microphone hardware remains enabled but the outgoing audio is replaced by silence during replies and a short playback tail. This is deliberately half-duplex; talking over EDITH is not supported yet.
- Hands-free requires the screen/app in the foreground. Continuous audio and optional camera frames are sent to Gemini and may incur usage charges.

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
- **Lie check:** MediaPipe Face Landmarker in the browser, pitch by autocorrelation, and word ratings from `truth.py`.
- **Backend:** FastAPI authorizes the session, constructs Gemini setup, validates media message types/sizes and relays over WebSocket. API key stays on backend.
- **Security:** random per-launch access code, one active session per server, ten-minute cap, loopback bind; no audio or transcript persistence; photos are stored only by visual memory. Camera/mic stop at disconnect or when the app is hidden. Clear only removes the visible transcript; it does not reset context in the current Gemini session. Data sent to Gemini is subject to Google's data terms; do not use sensitive camera/audio content. This is not a multi-user production service.
- **Extensibility:** frontend speaks the small `/live` JSON protocol, so a glasses client can send the same media messages when compatible hardware is available.

## Offline verification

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

The tests use a fake Gemini connection and check routing, authorization, message mapping, bidirectional bridging, PCM conversion, microphone echo-guard policy, synthetic wake detection and standby routing. Actual Gemini responses, latency and iPhone Safari hardware behavior must be tested with your own API key and phone. Hands-free background operation, production-grade wake-word recognition, full-duplex barge-in and Home Assistant control are not included in v0.6.

Official references: https://ai.google.dev/gemini-api/docs/live ; https://ai.google.dev/api/live ; https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/
