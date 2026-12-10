"""Check that the iPhone follows the system's Reduce Transparency setting.

    python3 tests/iphone_reduce_transparency.py --udid <simulator-udid>

Requires AXe, Xcode, tesseract, and the app built and installed on a booted simulator (README, Run on
iOS). It runs the demo, turns Reduce Transparency on and off in the simulator's accessibility settings
and leaves it off. While it is on, Settings says the chrome is solid (src-tauri/src/reduce_transparency.m
sets <html data-transparency="reduce">), both after a launch and when the setting changes while the app runs.
"""
import argparse
import json
import subprocess
import time
from pathlib import Path

APP = "com.fitzgeraldweb.mergeright"
SCRATCH = Path(".build/reduce-transparency")
NOTE = "Solid while the system reduces transparency."


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def set_reduce_transparency(udid, on):
    run("xcrun", "simctl", "spawn", udid, "defaults", "write", "com.apple.Accessibility",
        "EnhancedBackgroundContrastEnabled", "-bool", "true" if on else "false")
    # Accessibility settings announce a change with a Darwin notification.
    run("xcrun", "simctl", "spawn", udid, "notifyutil", "-p", "com.apple.accessibility.reduce.transparency.status")


def screen(udid, name):
    shot = SCRATCH / f"{name}.png"
    run("xcrun", "simctl", "io", udid, "screenshot", "--display=primary", str(shot))
    return shot


def note_shown(udid):
    # AXe's tree leaves out the web view's text, so read the screen.
    text = run("tesseract", str(screen(udid, "screen")), "stdout")
    return NOTE in " ".join(text.split())


def expect_note(udid, shown, step):
    deadline = time.monotonic() + 10
    while note_shown(udid) != shown:
        if time.monotonic() >= deadline:
            shot = screen(udid, step.replace(" ", "-"))
            raise AssertionError(f"{step}: the note should be {'shown' if shown else 'hidden'} (screen: {shot})")
        time.sleep(0.3)


def open_settings(udid):
    run("xcrun", "simctl", "launch", "--terminate-running-process", udid, APP, "--demo")
    time.sleep(8)
    frame = next(e["frame"] for e in json.loads(run("axe", "describe-ui", "--udid", udid)) if e.get("type") == "Application")
    width, height = frame["width"], frame["height"]
    # The web view draws the tab bar, so AXe cannot name it: Settings is the last of four tabs.
    run("axe", "tap", "-x", str(round(width * 0.84)), "-y", str(round(height * 0.925)), "--udid", udid)
    time.sleep(1.5)
    # Appearance sits below the first screen of Settings.
    run("axe", "swipe", "--start-x", str(width // 2), "--start-y", str(round(height * 0.75)),
        "--end-x", str(width // 2), "--end-y", str(round(height * 0.4)), "--duration", "0.4", "--udid", udid)
    time.sleep(1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--udid", required=True)
    udid = parser.parse_args().udid
    SCRATCH.mkdir(parents=True, exist_ok=True)
    set_reduce_transparency(udid, False)
    try:
        open_settings(udid)
        expect_note(udid, False, "off at launch")
        set_reduce_transparency(udid, True)
        expect_note(udid, True, "turned on while running")
        screen(udid, "on")
        set_reduce_transparency(udid, False)
        expect_note(udid, False, "turned off while running")
        set_reduce_transparency(udid, True)
        open_settings(udid)
        expect_note(udid, True, "on at launch")
    finally:
        set_reduce_transparency(udid, False)
    print("reduce transparency: passed")


if __name__ == "__main__":
    main()
