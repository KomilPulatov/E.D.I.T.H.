"""Downloads the pinned face tracking files (18 MB) once, and refuses files that do not match."""
import hashlib
from pathlib import Path

import httpx

FOLDER = Path(__file__).resolve().parent / "static" / "vendor"
PACKAGE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/"
FILES = {
    "vision_bundle.mjs": (PACKAGE + "vision_bundle.mjs", "841243fae6e875aabc14ee1578edb8ca3eb718aaa2914685dedb9ad198a5e43e"),
    "vision_wasm_internal.js": (PACKAGE + "wasm/vision_wasm_internal.js", "67b4ad679449712b3711f2979a580f893980e05e6ccec74c89149094387ed8b4"),
    "vision_wasm_internal.wasm": (PACKAGE + "wasm/vision_wasm_internal.wasm", "19a52123f13011bc106556d5c40f5deda922e01220ebb9acca9b2c7292bd0122"),
    "face_landmarker.task": ("https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
                             "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"),
}


def ensure(folder=FOLDER):
    folder.mkdir(parents=True, exist_ok=True)
    for name, (url, digest) in FILES.items():
        path = folder / name
        if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == digest:
            continue
        print(f"Downloading {name} for Lie check...", flush=True)
        reply = httpx.get(url, timeout=120, follow_redirects=True)
        reply.raise_for_status()
        if hashlib.sha256(reply.content).hexdigest() != digest:
            raise ValueError(f"{name} does not match its expected contents")
        path.write_bytes(reply.content)
