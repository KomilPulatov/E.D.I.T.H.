"""CY05 / CY03 glasses as the Lie check camera: Bluetooth control, their Wi-Fi, live video, face tracking on this PC.

The protocol follows https://github.com/ilyadmnezaydo-stack/cy03-ios and was checked on a CY05.
Video is decoded and measured in memory here. It is never saved or sent on; only face measurements leave this module.
"""
import asyncio
import logging
import re
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from xml.sax.saxutils import escape

log = logging.getLogger("edith.glasses")
URL = "rtsp://192.168.169.1/h264"
MODEL = Path(__file__).resolve().parent / "static" / "vendor" / "face_landmarker.task"
COMMANDS, REPLIES = ("0000aa13-0000-1000-8000-00805f9b34fb", "0000aa14-0000-1000-8000-00805f9b34fb")
BATTERY, WIFI_NAME, FINISH, LIVE = 0x17, 0x25, 0x44, 0x67
WIFI_PASSWORD = "12345678"  # Fixed by the maker for every pair.
TRACK_SECONDS = 1 / 15
POINTS = (1, 234, 454)  # Nose tip and both edges of the face, all that readFace() in deception.mjs needs.


def frame(command, payload=b""):
    body = bytes([command]) + payload
    return b"\xab\x55" + (len(body) + 1).to_bytes(2, "big") + body + bytes([sum(body) & 255])


def replies(buffer):
    """Complete (command, payload) replies, removed from the front of a bytearray."""
    found = []
    while (start := buffer.find(b"\xac\x55")) >= 0:
        del buffer[:start]
        if len(buffer) < 4:
            break
        size = int.from_bytes(buffer[2:4], "big")
        if not 2 <= size <= 4096:
            del buffer[:2]
            continue
        if len(buffer) < 4 + size:
            break
        body = bytes(buffer[4:4 + size])
        del buffer[:4 + size]
        if sum(body[:-1]) & 255 == body[-1]:
            found.append((body[0], body[1:-1]))
    return found


def battery_level(payload):
    return (payload[0] & 15) * 10 + (payload[1] & 15) if len(payload) >= 2 else None


def wifi_name(payload):
    match = re.match(rb"[\x20-\x7e]{4,32}", payload)
    return match[0].decode().strip() if match else None


class Wifi:
    """Joins the glasses' Wi-Fi with a Windows adapter and puts back the network it was on."""
    def __init__(self):
        self.adapter = self.home = self.joined = None

    @staticmethod
    def netsh(*args):
        return subprocess.run(["netsh", "wlan", *args], capture_output=True, text=True, errors="replace", timeout=15).stdout

    @classmethod
    def adapters(cls):
        found = []
        for line in cls.netsh("show", "interfaces").splitlines():
            key, _, value = (part.strip() for part in line.partition(" : "))
            if key == "Name":
                found.append({"name": value, "state": "", "ssid": "", "profile": ""})
            elif found and key in ("State", "SSID", "Profile"):
                found[-1][key.lower()] = value
        return found

    @staticmethod
    def online():
        try:
            socket.create_connection(("generativelanguage.googleapis.com", 443), timeout=4).close()
            return True
        except OSError:
            return False

    def join(self, name):
        adapters = self.adapters()
        if not adapters:
            raise RuntimeError("This PC has no Wi-Fi adapter.")
        # A second adapter that is not in use leaves the internet connection alone.
        chosen = next((a for a in adapters if a["ssid"] == name), None) or next((a for a in adapters if a["state"] != "connected"), adapters[0])
        self.adapter = chosen["name"]
        if chosen["ssid"] != name:
            self.home = chosen["profile"] or None
        self.joined = name
        text = escape(name)
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / "glasses.xml"
            file.write_text(
                '<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">'
                f"<name>{text}</name><SSIDConfig><SSID><name>{text}</name></SSID></SSIDConfig><connectionType>ESS</connectionType>"
                "<connectionMode>manual</connectionMode><MSM><security><authEncryption><authentication>WPA2PSK</authentication>"
                "<encryption>AES</encryption><useOneX>false</useOneX></authEncryption><sharedKey><keyType>passPhrase</keyType>"
                f"<protected>false</protected><keyMaterial>{WIFI_PASSWORD}</keyMaterial></sharedKey></security></MSM></WLANProfile>", encoding="utf-8")
            self.netsh("add", "profile", f"filename={file}", "user=current")
        for attempt in range(16):
            if attempt % 4 == 0:
                self.netsh("connect", f"name={name}", f"interface={self.adapter}")
            time.sleep(1.5)
            if any(a["name"] == self.adapter and a["ssid"] == name and a["state"] == "connected" for a in self.adapters()):
                return
        raise RuntimeError("The PC could not join the glasses' Wi-Fi.")

    def leave(self):
        if not self.joined:
            return
        self.netsh("delete", "profile", f"name={self.joined}")
        if self.home:
            self.netsh("connect", f"name={self.home}", f"interface={self.adapter}")
        self.joined = self.home = None


class Glasses:
    """Keeps the glasses connected on its own thread. Video is opened only while someone watches."""
    def __init__(self, wifi=None, url=URL, need_internet=True):
        self.wifi, self.url, self.need_internet = wifi or Wifi(), url, need_internet
        self.state, self.message, self.battery = "off", "", None
        self.watcher = None
        self.ready, self.closing = threading.Event(), threading.Event()
        self.threads = []

    def start(self):
        for work in (self._control, self._video):
            thread = threading.Thread(target=work, daemon=True)
            thread.start()
            self.threads.append(thread)

    def close(self):
        self.watcher = None
        self.closing.set()
        for thread in self.threads:
            thread.join(timeout=12)
        self.wifi.leave()

    def watch(self, watcher):
        """watcher(kind, data) is called from another thread with "state" and "face". None stops the video."""
        self.watcher = watcher
        if watcher:
            self._set(self.state, self.message)

    def _set(self, state, message=""):
        if message and (state, message) != (self.state, self.message):
            print("Glasses: " + message, flush=True)
        self.state, self.message = state, message
        self._tell("state", {"state": state, "message": message, "battery": self.battery})

    def _tell(self, kind, data):
        watcher = self.watcher
        if watcher:
            try:
                watcher(kind, data)
            except RuntimeError:
                self.watcher = None  # The server is shutting down.

    def _control(self):
        while not self.closing.is_set():
            try:
                asyncio.run(self._connect())
            except Exception as exc:
                self._set("error", str(exc) if isinstance(exc, RuntimeError) else f"Connection lost ({type(exc).__name__}). Trying again.")
            self.ready.clear()
            self.wifi.leave()
            self.closing.wait(5)

    async def _connect(self):
        from bleak import BleakClient, BleakScanner
        self._set("searching", "Looking for the glasses. Turn them on and close the Star Glasses app.")
        device = await BleakScanner.find_device_by_filter(
            lambda d, a: bool(re.match(r"CY0[35]", (a.local_name or d.name or "").upper())), timeout=20)
        if not device:
            return
        buffer, name = bytearray(), asyncio.get_running_loop().create_future()

        def received(_, value):
            buffer.extend(value)
            for command, payload in replies(buffer):
                if command == BATTERY:
                    self.battery = battery_level(payload)
                elif command == WIFI_NAME and not name.done() and wifi_name(payload):
                    name.set_result(wifi_name(payload))

        async with BleakClient(device, timeout=20) as client:
            await client.start_notify(REPLIES, received)
            await asyncio.sleep(1)
            await client.write_gatt_char(COMMANDS, frame(BATTERY, b"\0"), response=True)
            await client.write_gatt_char(COMMANDS, frame(LIVE, b"\x30"), response=True)
            try:
                try:
                    ssid = await asyncio.wait_for(name, 10)
                except TimeoutError:
                    raise RuntimeError("The glasses did not start live view. Turn them off and on again.") from None
                self._set("joining", "Joining the glasses' Wi-Fi.")
                await asyncio.to_thread(self.wifi.join, ssid)
                if self.need_internet and not await asyncio.to_thread(self.wifi.online):
                    raise RuntimeError("The PC has no internet besides the Wi-Fi the glasses need. Connect a cable, an iPhone hotspot over USB, or a second Wi-Fi adapter.")
                self.ready.set()
                self._set("ready", "Connected.")
                # Regular questions keep the link in use, so the glasses do not switch off.
                waited = 0
                while client.is_connected and not self.closing.is_set():
                    await asyncio.sleep(1)
                    waited += 1
                    if waited % 20 == 0:
                        await client.write_gatt_char(COMMANDS, frame(BATTERY, b"\0"), response=True)
                if not self.closing.is_set():
                    raise RuntimeError("The glasses disconnected. Trying again.")
            finally:
                self.ready.clear()
                await asyncio.to_thread(self.wifi.leave)
                if client.is_connected:
                    await client.write_gatt_char(COMMANDS, frame(FINISH, b"\x30\x01"), response=True)

    def _video(self):
        while not self.closing.is_set():
            if not (self.watcher and self.ready.is_set()):
                self.closing.wait(.2)
                continue
            try:
                self._read_video()
            except Exception as exc:
                log.warning("Glasses video stopped: %s", type(exc).__name__)
                self.closing.wait(1)
            if self.ready.is_set():
                self._set("ready", "Connected.")

    def _read_video(self):
        import av
        import mediapipe as mp
        import numpy as np
        from mediapipe.tasks.python import BaseOptions, vision
        options = vision.FaceLandmarkerOptions(base_options=BaseOptions(model_asset_buffer=MODEL.read_bytes()),
                                               running_mode=vision.RunningMode.VIDEO, num_faces=1, output_face_blendshapes=True)
        settings = {"rtsp_transport": "tcp", "fflags": "nobuffer", "analyzeduration": "1500000", "probesize": "500000"} if self.url.startswith("rtsp") else {}
        with vision.FaceLandmarker.create_from_options(options) as tracker, av.open(self.url, options=settings, timeout=(5, 5)) as stream:
            started, last, live = time.monotonic(), -1.0, False
            for picture in stream.decode(video=0):
                if not (self.watcher and self.ready.is_set()) or self.closing.is_set():
                    return
                now = time.monotonic() - started
                if now - last < TRACK_SECONDS:
                    continue
                last = now
                pixels = np.ascontiguousarray(picture.to_ndarray(format="rgb24"))
                result = tracker.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=pixels), int(now * 1000))
                if not live:
                    live = True
                    self._set("live", "Live.")
                self._tell("face", face(result))


def face(result):
    """The few numbers Lie check needs, or None when no face is seen."""
    if not result.face_landmarks or not result.face_blendshapes:
        return None
    points = result.face_landmarks[0]
    return {"points": {str(n): round(points[n].x, 4) for n in POINTS},
            "shapes": {c.category_name: round(c.score, 4) for c in result.face_blendshapes[0]}}
