"""Drive the installed or debug-built MergeRight desktop app with WebDriver."""

import argparse
from contextlib import suppress
import http.client
import json
import math
import os
from pathlib import Path
import plistlib
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request


ELEMENT = "element-6066-11e4-a52e-4f735466cecf"


class DriverError(RuntimeError):
    def __init__(self, response):
        self.code = response.get("error")
        super().__init__(response.get("message") or self.code or str(response))


def wait_for(description, check, timeout=12):
    deadline = time.monotonic() + timeout
    while True:
        result = check()
        if result:
            return result
        if time.monotonic() >= deadline:
            raise RuntimeError(f"Timed out waiting for {description}")
        time.sleep(0.1)


class Driver:
    def __init__(self, port, step_delay):
        self.base_url = f"http://127.0.0.1:{port}"
        self.client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.session = ""
        self.step_delay = step_delay

    def request(self, method, path, payload=None):
        body = json.dumps(payload).encode() if payload is not None else None
        request = urllib.request.Request(
            self.base_url + path, body, {"Content-Type": "application/json"}, method=method
        )
        try:
            with self.client.open(request, timeout=35) as response:
                return json.load(response)["value"]
        except urllib.error.HTTPError as error:
            raise DriverError(json.load(error)["value"]) from error

    def ready(self):
        try:
            return self.request("GET", "/status").get("ready")
        except OSError:
            return False

    def command(self, method, path, payload=None):
        return self.request(method, self.session + path, payload)

    def js(self, script, *args):
        # Assertions can be retried if the driver drops the connection.
        for attempt in range(3):
            try:
                return self.command("POST", "/execute/sync", {"script": script, "args": args})
            except (http.client.RemoteDisconnected, ConnectionResetError):
                if attempt == 2:
                    raise
                time.sleep(0.1)

    def element(self, selector):
        return self.command("POST", "/element", {"using": "css selector", "value": selector})[ELEMENT]

    def interact(self, selector, endpoint, payload):
        def act():
            try:
                self.command("POST", f"/element/{self.element(selector)}/{endpoint}", payload)
            except DriverError as error:
                if error.code in (
                    "no such element", "stale element reference", "element not interactable",
                    "element click intercepted",
                ):
                    return False
                raise
            return True

        wait_for(f"{endpoint} on {selector}", act)

    def click(self, selector):
        self.interact(selector, "click", {})
        if self.step_delay:
            time.sleep(self.step_delay)

    def type(self, selector, text):
        self.interact(selector, "value", {"text": text, "value": list(text)})

    def visible(self, selector):
        return self.js(
            "return [...document.querySelectorAll(arguments[0])].some(e => "
            "e.checkVisibility({visibilityProperty:true}));",
            selector,
        )

    def see(self, selector):
        wait_for(selector, lambda: self.visible(selector))


def smoke(app, mac):
    app.see("body.desktop #rows [data-pr]")
    for bucket in ("mine", "watching", "following", "drafts", "needsMyReview"):
        item = f'#buckets [data-bucket="{bucket}"]'
        app.click(item)
        app.see(item + '[aria-current="page"]')
    app.click("#refresh[data-pilot-toolbar-refresh]")
    app.js("""
        const row = document.querySelector('#rows [data-pr]');
        row.focus();
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
    """)
    app.see('.pilot-row-menu [role="menuitem"]')
    wait_for("focus on the first row action", lambda: app.js("""
        return document.activeElement.matches('.pilot-row-menu [role="menuitem"]') &&
            document.activeElement.textContent.trim() === 'Open in Browser';
    """))
    app.js("""
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Escape', bubbles: true, cancelable: true
        }));
    """)
    wait_for("desktop row menu dismissal and focus restoration", lambda:
             not app.visible(".pilot-row-menu") and app.js("return document.activeElement.matches('#rows [data-pr]')"))
    app.type("#search", "payment webhook")
    wait_for(
        "the payment webhook search result",
        lambda: app.js(
            'const rows = document.querySelectorAll("#rows [data-pr]"); '
            'return rows.length === 1 && rows[0].textContent.includes("payment webhook");'
        ),
    )
    app.click("#rows [data-pr]")
    app.see(".review-tabs")
    app.click("#toggle-focus:not(:disabled)")
    wait_for("focus mode to hide the inbox", lambda: not app.visible("#rows"))
    app.click("#toggle-focus")
    app.see("body:not(.focus-mode) #rows")
    print("PASS inbox buckets, refresh, search, selection, and focus mode", flush=True)

    for tab in ("conversation", "checks", "files"):
        button = f'.review-tabs [data-value="{tab}"]'
        app.click(button)
        app.see(button + '[aria-selected="true"]')
    app.click('#diff-layout [data-layout="split"]')
    app.see('#diff-layout [data-layout="split"][aria-pressed="true"]')
    app.see('[aria-label="Scroll new code horizontally"]')
    assert app.js("""
        const host = document.querySelector(".diff-stream-scroll");
        const sides = host.querySelector(".split-row").children;
        return host.scrollWidth === host.clientWidth && [...sides].every(side =>
            Math.abs(side.getBoundingClientRect().width - host.clientWidth / 2) <= 1);
    """), "A split diff must keep both sides within the viewport"
    app.click('#diff-layout [data-layout="unified"]')
    app.see('#diff-layout [data-layout="unified"][aria-pressed="true"]')
    app.click('.file-list [data-detail="file"]')
    app.click('.pull-diff-options summary')
    app.click('.pull-diff-options[open] [data-detail="find"]')
    app.type("[data-diff-find]", "card")
    app.see(".diff-find-count")
    app.click('[data-detail="closeFind"]')
    print("PASS conversation, checks, changed files, diff layout, and diff search", flush=True)

    app.click('.review-tabs [data-value="conversation"]')
    comment = "MergeRight desktop smoke fixture comment"
    app.type(".desktop-comment textarea", comment)
    app.click(".desktop-comment button:not([disabled])")
    wait_for(
        "the submitted fixture comment",
        lambda: app.js(
            'return [...document.querySelectorAll("#detail .markdown")].some(e => '
            'e.textContent.includes(arguments[0]));',
            comment,
        ),
    )
    app.click('[data-detail="openReviewerPicker"]')
    app.type("dialog.reviewer-picker[open] input", "zoe")
    app.click("dialog.reviewer-picker[open] [data-reviewer-index]")
    wait_for("reviewer picker to close", lambda: not app.visible("dialog.reviewer-picker[open]"))
    app.see('.reviewer-roster .reviewer-chip[title^="Zoe ·"]')
    print("PASS fixture comment submission and reviewer request", flush=True)

    main = app.command("GET", "/window")
    app.click('[data-detail="manageLabels"]')
    if mac:
        # The app builds the label panel for the first picker.
        def label_panel():
            with suppress(DriverError):
                app.command("POST", "/window", {"handle": "label-panel"})
                return True
        wait_for("the label panel", label_panel)
    app.type("dialog.pr-label-picker[open] input", "desktop-smoke")
    app.click("[data-label-create]:not(:disabled)")
    app.see('.pr-label-option[aria-pressed="true"]:not(:disabled)')
    app.click("[data-label-done]")
    if mac:
        app.command("POST", "/window", {"handle": main})
    wait_for(
        "the new label on the pull request",
        lambda: app.js('return document.querySelector(".header-title .review-labels")'
                       '?.textContent.includes("desktop-smoke");'),
    )
    print("PASS adding and applying a fixture label", flush=True)

    watching = '#buckets [data-bucket="watching"]'
    app.click(watching)
    app.see(watching + '[aria-current="page"]')
    clear_search = '#filter-notice [data-action="clearSearch"]'
    app.click(clear_search)
    wait_for("search to clear", lambda: not app.visible(clear_search))
    app.type("#search", "token refresh race")
    wait_for(
        "the token refresh search result",
        lambda: app.js('const rows = document.querySelectorAll("#rows [data-pr]"); '
                       'return rows.length === 1 && rows[0].textContent.includes("token refresh race");'),
    )
    app.click("#rows [data-pr]")
    app.click('.review-tabs [data-value="ticket"]')
    app.see('.ticket-heading [aria-label="Mark complete"]')
    app.click('.ticket-heading [aria-label="Mark complete"]:not(:disabled)')
    app.see('.ticket-heading [aria-label="Reopen issue"]')
    print("PASS completing a fixture Linear issue", flush=True)

    existing_windows = set(app.command("GET", "/window/handles"))
    app.click("#desktop-settings")
    settings = wait_for(
        "the Settings window",
        lambda: next(iter(set(app.command("GET", "/window/handles")) - existing_windows), None),
    )
    app.command("POST", "/window", {"handle": settings})
    app.see("#settings-dialog[open]")
    app.see('[data-preference="compactSidebar"]')
    for pane in ("accounts", "sync", "triage", "filters", "diff"):
        button = f'[data-settings="pane"][data-value="{pane}"]'
        app.click(button)
        app.see(button + '[aria-current="page"]')
    app.click('[data-settings="layout"][data-value="split"]')
    app.see('[data-settings="layout"][data-value="split"][aria-pressed="true"]')
    app.command("DELETE", "/window")
    app.command("POST", "/window", {"handle": main})
    app.see("#rows [data-pr]")
    print("PASS Settings navigation and diff preference", flush=True)


def phone_smoke(app):
    app.see("body.mobile #rows [data-pr]")
    for bucket in ("mine", "watching", "needsMyReview"):
        tab = f'#bottom-tabs [data-bucket="{bucket}"]'
        app.click(tab)
        app.see(tab + '[aria-current="page"]')
    phone_inbox_controls(app)
    app.type("#search", "payment webhook")
    wait_for(
        "the payment webhook search result",
        lambda: app.js(
            'const rows = document.querySelectorAll("#rows [data-pr]"); '
            'return rows.length === 1 && rows[0].textContent.includes("payment webhook");'
        ),
    )
    app.click("#rows [data-pr]")
    app.see('body.detail-open [data-detail="back"]')
    print("PASS inbox tabs, search, and opening a pull request", flush=True)

    app.click('[data-detail="tab"][data-value="files"]')
    app.see('[data-detail="inlineForm"]')
    app.click('[data-detail="backFiles"]')
    app.see('.file-list [data-detail="file"]')
    app.click('[data-detail="backDetail"]')
    app.see('[data-detail="manageLabels"]')
    print("PASS changed files and the file diff", flush=True)

    app.click('[data-detail="manageLabels"]')
    app.type("dialog.pr-label-picker[open] input", "android-smoke")
    app.click("[data-label-create]:not(:disabled)")
    app.see('.pr-label-option[aria-pressed="true"]:not(:disabled)')
    app.click("[data-label-done]")
    wait_for(
        "the new label on the pull request",
        lambda: app.js('return [...document.querySelectorAll("#detail .review-labels")]'
                       '.some(e => e.textContent.includes("android-smoke"));'),
    )
    app.click('[data-detail="back"]')
    app.see("body:not(.detail-open) #rows [data-pr]")
    print("PASS adding and applying a fixture label", flush=True)

    app.click('#bottom-tabs [data-action="settings"]')
    app.see("#settings-dialog[open]")
    wrap = '[data-preference="wrapLongLines"]'
    # WebDriver scrolls it only to the edge, under the fixed tab bar.
    before = app.js("const e = document.querySelector(arguments[0]); e.scrollIntoView({block: 'center'}); "
                    "return e.checked;", wrap)
    app.click(wrap)
    wait_for("the wrap preference to change",
             lambda: app.js("return document.querySelector(arguments[0]).checked;", wrap) != before)
    print("PASS Settings and a diff preference", flush=True)


def phone_inbox_controls(app):
    refresh = "#refresh[data-pilot-toolbar-refresh]:not(:disabled)"
    app.see(refresh)
    app.js("""
        const button = document.querySelector(arguments[0]);
        window.refreshWasBusy = false;
        new MutationObserver(records => {
            window.refreshWasBusy ||= button.disabled ||
                records.some(record => record.attributeName === 'aria-busy' && record.oldValue === 'true');
        }).observe(button, {attributes: true, attributeOldValue: true});
    """, refresh)
    app.click(refresh)
    wait_for("Refresh entered the busy state", lambda: app.js("return window.refreshWasBusy"))
    app.see(refresh)

    point = app.js("""
        const row = document.querySelector('#rows [data-pr]');
        row.scrollIntoView({block: 'center'});
        const {x, y, width, height} = row.getBoundingClientRect();
        return [Math.round(x + width / 2), Math.round(y + height / 2)];
    """)
    x, y = point

    def gesture(steps):
        app.command("POST", "/actions", {"actions": [{
            "type": "pointer", "id": "finger", "parameters": {"pointerType": "touch"},
            "actions": [
                {"type": "pointerMove", "x": x, "y": y, "duration": 0},
                {"type": "pointerDown", "button": 0}, *steps,
                {"type": "pointerUp", "button": 0},
            ],
        }]})

    menu = '.inbox-phone-row-menu [role="menu"]'
    gesture([{"type": "pause", "duration": 750}])
    app.see(menu)
    app.see(".row-menu-preview[inert]")
    assert app.js("""
        const [menu] = document.querySelectorAll(arguments[0]);
        const actions = [...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent.trim());
        const {left, right, top, bottom} = menu.getBoundingClientRect();
        return document.querySelectorAll('[aria-label="Pull request actions"]').length === 1 &&
            actions.length === 3 && actions[0] === 'Copy link' && actions[1] === 'Open in browser' &&
            actions[2].startsWith('Mute ') &&
            left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight &&
            !document.body.classList.contains('detail-open');
    """, menu), "Long press must open just the shared menu with the phone actions"
    app.click(f'{menu} [role="menuitem"]')  # Copy link.
    wait_for("menu and preview dismissal", lambda: not app.visible(menu) and not app.visible(".row-menu-preview"))
    assert not app.visible("body.detail-open #detail"), "Selecting a menu item must not select the row"
    gesture([{"type": "pointerMove", "x": x - 120, "y": y, "duration": 250}])
    app.see('.swipe-actions.trailing[aria-hidden="false"] [data-row-action="browser"]')
    assert not app.visible(menu), "A swipe must reveal swipe actions without opening the menu"
    print("PASS phone Refresh, row long press, preview, copy, and swipe", flush=True)


def unused_port():
    with socket.socket() as connection:
        connection.bind(("127.0.0.1", 0))
        return connection.getsockname()[1]


def stop_process(process):
    if os.name == "nt":
        if process.poll() is None:
            subprocess.run(
                ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
            )
    else:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def mac_screen_locked():
    # WebKit stops painting behind the lock screen, so every wait would time out.
    registry = subprocess.run(["ioreg", "-n", "Root", "-d1", "-a"], capture_output=True).stdout
    with suppress(Exception):
        return any(user.get("CGSSessionScreenIsLocked")
                   for user in plistlib.loads(registry).get("IOConsoleUsers", []))
    return False


def print_open_dialogs(driver):
    # glass-controls' shared alert is a Reka dialog (role="alertdialog"), not a native <dialog>.
    with suppress(Exception):
        print("Open dialogs and inert elements:", json.dumps(driver.js("""
            const describe = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') +
                (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\\s+/).join('.') : '') +
                ' ' + JSON.stringify(e.textContent.replace(/\\s+/g, ' ').trim().slice(0, 120));
            return {
                dialogs: [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')].map(describe),
                inert: [...document.querySelectorAll('[inert]')].map(describe),
            };
        """), indent=2), file=sys.stderr)


def run(binary, native_driver, step_delay=0, android_package=None):
    mac = sys.platform == "darwin" and not android_package
    port = unused_port()
    driver = Driver(port, step_delay)
    env = os.environ.copy()
    if android_package:
        # ChromeDriver starts the installed app on the one attached device or emulator
        # and drives its WebView. The APK must be a debug build made with MERGERIGHT_ANDROID_DEMO.
        installed = subprocess.run(["adb", "install", "-r", str(binary)], capture_output=True, text=True)
        if installed.returncode:
            if "INSTALL_FAILED_UPDATE_INCOMPATIBLE" in installed.stdout + installed.stderr:
                raise RuntimeError(
                    "The device has a MergeRight signed with another key, such as a release APK. "
                    f"Uninstall it first (adb uninstall {android_package}), which also removes its sign-in."
                )
            raise RuntimeError(f"adb install failed:\n{installed.stdout}{installed.stderr}")
        command = [str(native_driver or "chromedriver"), f"--port={port}"]
        # Keep the app's data: some Android builds refuse `pm clear` from adb, and clearing would
        # also sign a developer's phone out. Demo mode reads fixtures, so saved state does not matter.
        capabilities = {"goog:chromeOptions": {
            "androidPackage": android_package, "androidActivity": ".MainActivity",
            "androidKeepAppDataDir": True,
        }}
        # adb honours ANDROID_SERIAL; ChromeDriver needs it spelled out to pick the same device.
        if os.environ.get("ANDROID_SERIAL"):
            capabilities["goog:chromeOptions"]["androidDeviceSerial"] = os.environ["ANDROID_SERIAL"]
    elif mac:
        env["TAURI_WEBDRIVER_PORT"] = str(port)
        command = [str(binary), "--demo"]
        capabilities = {"wdio:tauriServiceOptions": {"windowLabel": "main"}}
    elif sys.platform.startswith("linux"):
        env["TAURI_WEBVIEW_AUTOMATION"] = "true"
        command = [str(native_driver or "WebKitWebDriver"), f"--port={port}", "--host=local"]
        capabilities = {"webkitgtk:browserOptions": {"binary": str(binary), "args": ["--demo"]}}
    elif os.name == "nt":
        native_port = unused_port()
        while native_port == port:
            native_port = unused_port()
        command = ["tauri-driver", "--port", str(port), "--native-port", str(native_port)]
        if native_driver:
            command += ["--native-driver", str(native_driver)]
        capabilities = {"tauri:options": {"application": str(binary), "args": ["--demo"]}}
    else:
        raise RuntimeError(f"No desktop WebDriver recipe for {sys.platform}")

    with tempfile.TemporaryDirectory(prefix="mergeright-smoke-") as isolation:
        for directory in ("DATA", "CONFIG", "CACHE"):
            env[f"XDG_{directory}_HOME"] = str(Path(isolation) / directory.lower())
        env["WEBVIEW2_USER_DATA_FOLDER"] = str(Path(isolation) / "webview2")
        with tempfile.TemporaryFile() as log:
            process = subprocess.Popen(
                command, env=env, stdout=log, stderr=subprocess.STDOUT,
                start_new_session=os.name != "nt",
            )

            def driver_ready():
                exit_status = process.poll()
                if exit_status is not None:
                    raise RuntimeError(f"WebDriver exited before accepting connections (exit code {exit_status})")
                return driver.ready()

            try:
                wait_for("the WebDriver server", driver_ready, timeout=30)
                session = driver.request("POST", "/session", {"capabilities": {"alwaysMatch": capabilities}})
                driver.session = "/session/" + session["sessionId"]
                try:
                    if android_package:
                        phone_smoke(driver)
                    else:
                        if os.name == "nt":
                            driver.command("POST", "/window/maximize", {})
                        smoke(driver, mac)
                except Exception:
                    print_open_dialogs(driver)
                    raise
                finally:
                    with suppress(DriverError, OSError):
                        driver.command("DELETE", "")
            except Exception:
                log.seek(0, os.SEEK_END)
                log.seek(max(0, log.tell() - 6000))
                print(log.read().decode(errors="replace"), file=sys.stderr)
                raise
            finally:
                stop_process(process)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path, help="Path to the MergeRight desktop executable, or the APK with --android")
    parser.add_argument("--native-driver", type=Path,
                        help="Override the Ubuntu or Windows WebDriver executable, or ChromeDriver with --android")
    parser.add_argument("--android", action="store_const", const="com.fitzgeraldweb.mergeright",
                        help="Install the APK on the attached Android device or emulator and run the phone suite")
    parser.add_argument("--step-delay", type=float, default=0, help="Seconds to pause after a click")
    options = parser.parse_args()
    if not options.binary.is_file():
        parser.error(f"Application executable not found: {options.binary}")
    if not math.isfinite(options.step_delay) or options.step_delay < 0:
        parser.error("--step-delay must be a finite number of seconds at or above zero")
    if sys.platform == "darwin" and not options.android and mac_screen_locked():
        print("SKIP (needs a human): the screen is locked, so WebKit does not paint. Unlock it and rerun.")
        sys.exit(77)
    run(options.binary.resolve(), options.native_driver, options.step_delay, options.android)
