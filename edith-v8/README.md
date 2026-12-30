# EDITH for iPhone / v0.8

Lie check with CY05 (or CY03) smart glasses and an iPhone. No PC, cable or tunnel. The glasses film, the iPhone tracks the face and shows the results.

**Status:** the page part was tested in desktop Chrome with a stand-in for the Swift part, and its Gemini request was tested for real. The Swift part has only passed a syntax check. It has never been compiled or run on an iPhone.

**It is often wrong.** See [edith-v7/README.md](../edith-v7/README.md) for how the score works and how far to trust it. Get the person's OK before you film, record or analyze them.

## Run it from the Mac

You need Xcode, [Homebrew](https://brew.sh), an iPhone with iOS 17 or later, and an Apple ID.

1. In Terminal, in this folder, run `bash setup.sh`. It downloads the face tracker (18 MB), installs XcodeGen and opens the project. Run it again whenever files in `App/` are added or `project.yml` changes.
2. In Xcode, open **Settings > Accounts** and add your Apple ID.
3. Select **EDITH** on the left, then **Signing & Capabilities**, and choose your team. If Xcode says the bundle identifier is taken, change it to something of your own.
4. Connect the iPhone, choose it at the top, and press **Run**. The first time, turn on **Settings > Privacy & Security > Developer Mode** on the iPhone. You may also need to trust yourself in **Settings > General > VPN & Device Management**.

With a free Apple ID the app stops opening after 7 days. Press **Run** again to renew it.

## Use it

1. Paste your Gemini key once. It stays in the iPhone's Keychain.
2. Turn on the glasses, close the Star Glasses app, and tap **Connect glasses**. Allow Bluetooth and local network access.
3. If EDITH shows a network name and password, join it in **Settings > Wi-Fi**, then come back. If iOS warns that it has no internet, stay on it. Keep mobile data on.
4. When the picture appears, tap **Start lie check** and follow the baseline questions.

**Glasses microphone:** first pair the glasses in **Settings > Bluetooth**. It is untested whether they can be a microphone and send video at the same time. The iPhone microphone is the default.

**Joining the Wi-Fi by itself** needs a paid Apple Developer account: add the **Hotspot** capability in Xcode. The code already tries it.

**Saved tests** are in **Files > On My iPhone > EDITH > lie-tests**. To get a report, copy them into this folder on a computer and run `python3 lie_tests.py`.

## How it is built

| Path | Responsibility |
| --- | --- |
| `App/Glasses.swift` | Bluetooth control and joining the glasses' Wi-Fi |
| `App/VideoStream.swift` | Live video over Wi-Fi, turned into pictures in memory |
| `App/Microphone.swift` | 16 kHz sound from the iPhone or the glasses |
| `App/Gemini.swift` | Gemini requests, over mobile data while on the glasses' Wi-Fi |
| `App/Storage.swift` | Gemini key in the Keychain, saved tests in Documents |
| `App/WebHost.swift` | Shows `Web/` and answers its requests |
| `Web/` | Screen, face tracking, scoring (`deception.mjs`, `lie-check.mjs`) and word rating (`truth.mjs`) |

Tests, on any computer with Node: `node tests/test_deception.mjs` and `node tests/test_truth.mjs`.

If something fails, look at Xcode's console. For the page, use Safari on the Mac: **Develop > your iPhone > EDITH**.
