#!/bin/bash
# Run once on the Mac: gets the face tracker (18 MB, checked) and makes EDITH.xcodeproj.
set -euo pipefail
cd "$(dirname "$0")"
get() {
  local file="Web/vendor/$1"
  if ! echo "$3  $file" | shasum -a 256 -c - >/dev/null 2>&1; then
    echo "Downloading $1"
    curl -fsSL "$2" -o "$file.part"
    echo "$3  $file.part" | shasum -a 256 -c - >/dev/null || { rm -f "$file.part"; echo "$1 does not match its expected contents."; exit 1; }
    mv "$file.part" "$file"
  fi
}
mkdir -p Web/vendor build
P=https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0
get vision_bundle.mjs $P/vision_bundle.mjs 841243fae6e875aabc14ee1578edb8ca3eb718aaa2914685dedb9ad198a5e43e
get vision_wasm_internal.js $P/wasm/vision_wasm_internal.js 67b4ad679449712b3711f2979a580f893980e05e6ccec74c89149094387ed8b4
get vision_wasm_internal.wasm $P/wasm/vision_wasm_internal.wasm 19a52123f13011bc106556d5c40f5deda922e01220ebb9acca9b2c7292bd0122
get face_landmarker.task https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task 64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff
if ! command -v xcodegen >/dev/null; then
  command -v brew >/dev/null || { echo "Install Homebrew from https://brew.sh first, then run this again."; exit 1; }
  brew install xcodegen
fi
xcodegen generate
open EDITH.xcodeproj
