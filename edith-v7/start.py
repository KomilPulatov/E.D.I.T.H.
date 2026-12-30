"""Local launch helper. Prompts for secrets; does not write them to disk."""
import getpass
import os
import secrets
import sys

import uvicorn

import face_files


def main():
    if not os.getenv("GEMINI_API_KEY"):
        os.environ["GEMINI_API_KEY"] = getpass.getpass("Gemini API key (hidden): ").strip()
    if not os.environ["GEMINI_API_KEY"]:
        raise SystemExit("API key required.")
    if not os.getenv("EDITH_ACCESS_CODE"):
        os.environ["EDITH_ACCESS_CODE"] = secrets.token_urlsafe(24)
    if len(os.environ["EDITH_ACCESS_CODE"]) < 16:
        raise SystemExit("EDITH_ACCESS_CODE needs at least 16 characters.")
    try:
        face_files.ensure()
    except Exception as exc:
        print(f"Lie check has no face tracking: its files could not be downloaded ({type(exc).__name__}). Restart to try again.")
    print("\nEDITH access code: " + os.environ["EDITH_ACCESS_CODE"])
    print("Keep it private. Open http://127.0.0.1:8000 on this PC.\n", flush=True)
    camera = None
    if "--glasses" in sys.argv[1:]:
        import glasses
        import server
        camera = server.app.state.glasses = glasses.Glasses()
        camera.start()
    try:
        uvicorn.run("server:app", host="127.0.0.1", port=8000, ws_max_size=350_000)
    finally:
        if camera:
            print("Disconnecting the glasses and restoring Wi-Fi…", flush=True)
            camera.close()


if __name__ == "__main__":
    main()
