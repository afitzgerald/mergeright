"""Offline integration checks for ./desktop. Run with python3 tests/test_release.py."""
import base64
import csv
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
TOOLS = "Scripts"
PACKAGES = "dist"
APP = "MergeRight"


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="release tests ")
        self.addCleanup(temp.cleanup)
        self.state = Path(temp.name).resolve()
        self.repo = self.state / "repo"
        bin_dir = self.state / "bin"
        bin_dir.mkdir()
        shim = self.state / "release-tool"
        shutil.copy(ROOT / "tests/release-tool.sh", shim)
        shim.chmod(0o755)
        for tool in ("uname npm cargo tauri docker PlistBuddy ditto xcrun codesign hdiutil "
                     "xcodebuild gh spctl lipo SetFile xattr osascript openssl osslsigncode").split():
            (bin_dir / tool).symlink_to(shim)
        for tool in ("rg", "jq", "rsync"):
            (bin_dir / tool).symlink_to(shutil.which(tool))
        # A fresh HOME and system PATH keep developer credentials, helpers and caches out.
        self.env = dict(HOME=str(self.state), PATH=f"{bin_dir}:/usr/bin:/bin", STATE=str(self.state),
                        TMPDIR=str(self.state), GIT_CONFIG_NOSYSTEM="1", GITHUB_REPOSITORY="example/app",
                        DEVELOPMENT_TEAM="EXAMPLE", MAC_SIGN_IDENTITY="test", XC_BUILD="820000",
                        VERSION="1.2.10", MERGERIGHT_WINDOWS_SIGN_CONFIG='{"bundle":{"windows":{"signCommand":"sign %1"}}}',
                        ASC_KEY_PATH=str(shim), ASC_KEY_ID="test", ASC_ISSUER_ID="test",
                        JAVA_HOME=str(bin_dir), ANDROID_HOME=str(self.state), NDK_HOME=str(bin_dir),
                        ANDROID_KEYSTORE_PATH=str(shim), ANDROID_KEYSTORE_PASSWORD="test")
        signer = self.state / "build-tools/1/apksigner"
        signer.parent.mkdir(parents=True)
        shutil.copy(shim, signer)
        self.repo.mkdir()
        shutil.copy(ROOT / "desktop", self.repo)
        scripts = self.repo / TOOLS
        scripts.mkdir()
        for name in ("release", "release-jobs", "release_notes", "apple-team", "dependency_age",
                     "desktop-installers", "android", "sign-windows", "publish-cask"):
            shutil.copy(ROOT / TOOLS / f"{name}.sh", scripts)
        shutil.copy(ROOT / TOOLS / "release-assets.py", scripts)
        shutil.copy(ROOT / TOOLS / "ubuntu.Dockerfile", scripts)
        for path in ("src-tauri/Cargo.lock",
                     "docs/keyboard.md",
                     "WhatsNew.md",
                     "src-tauri/gen/apple/ExportOptions-testflight.plist",
                     "LICENSE",
                     "THIRD_PARTY_NOTICES.md"):
            self.write(path, "fixture")
        self.write("src-tauri/tauri.conf.json", '{"version": "1.0.0", "identifier": "example.app"}')
        self.write("web/package-lock.json", '{"packages": {}}')
        self.write("Casks/mergeright.rb", '  version "1.2.9"\n')
        pin = "uses: actions/checkout@" + "0" * 39 + "1 # v1\n"
        self.write(".github/workflows/ci.yml", pin * 2)
        self.write(".github/workflows/release.yml", pin.replace("v1", "v2"))
        history = [
            ("desktop-v1.2.9", "1.2.9", "Empty installer notes", False),
            ("mac-v1.2.9", "1.2.9", "Previous change", False),
            ("mac-v1.2.7", "1.2.7", "Draft change", True),
            ("mac-v1.2.11", "1.2.11", "Future change", False),
        ]
        (self.state / "history.json").write_text(json.dumps([
            dict(tag_name=tag, name=f"{APP} {version} (build 810000)", draft=draft, body=f"* {body}")
            for tag, version, body, draft in history
        ]))
        (self.state / "mac.json").write_text(json.dumps(dict(
            name=f"{APP} 1.2.9 (build 810000)", tag_name="mac-v1.2.9", draft=False, body="* Published change")))
        self.git("init", "-q", "-b", "main")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "Fixture")
        self.git("tag", "mac-v1.2.9")
        self.git("remote", "add", "origin", str(self.repo))

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, env=self.env, text=True).strip()

    def write(self, path, text):
        file = self.repo / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)

    def desktop(self, mode, *args, expected=0, **env):
        result = subprocess.run(["./desktop", mode, *args], env={**self.env, **env}, cwd=self.repo,
                                text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90)
        self.assertEqual(result.returncode, expected, result.stdout)
        self.output = result.stdout
        self.assertEqual(self.git("worktree", "list", "--porcelain").count("worktree "), 1)
        self.assertEqual(self.git("diff"), "")
        return (self.state / "events").read_text()

    def test_publish(self):
        events = self.desktop("publish", OVERLAP="1", ASC_KEY_PATH="../release-tool",
                              ANDROID_KEYSTORE_PATH="../release-tool", NDK_HOME="../bin", ANDROID_HOME="..")
        self.assertEqual(events.count("run build"), 1)
        self.assertEqual(events.count("--bundles app"), 1)
        self.assertEqual(events.count("docker buildx build"), 2)
        self.assertNotIn("buildx create", events)
        self.assertEqual(events.count("/commits/"), 2)  # Same pin twice, plus a different tag
        self.assertIn("target_commitish=" + self.git("rev-parse", "HEAD"), events)
        notes = (self.state / "notes").read_text()
        self.assertIn("Current change", notes)
        self.assertIn("Previous change", notes)
        self.assertNotRegex(notes, "Empty installer|Draft change|Future change")
        self.assertEqual(events.count("export upload"), 2)
        self.assertLess(events.rindex("export upload"), events.index("gh release create"))
        self.assertEqual([line.split()[3] for line in events.splitlines() if "gh release create" in line],
                         ["mac-v1.2.10", "desktop-v1.2.10", "android-v1.2.10"])
        self.assertLess(events.index("gh release create mac"), events.index("gh api --method PUT"))
        self.assertLess(events.index("gh api --method PUT"), events.index("gh release create desktop"))
        self.assertIn("sha=" + self.git("rev-parse", f"HEAD:Casks/{APP.lower()}.rb"), events)
        cask = base64.b64decode((self.state / "cask").read_bytes()).decode()
        self.assertIn('version "1.2.10"', cask)
        self.assertIn(f"/mac-v1.2.10/{APP}-1.2.10-arm64.zip", cask)
        folder, = (self.repo / PACKAGES).iterdir()
        self.assertTrue((folder / "release.json").is_file())
        expected = {"ui", "mac", "windows", "ubuntu", "android", "notarize",
                    "archive-mac", "archive-ios", "export-mac", "export-ios"}
        self.assertEqual({file.stem for file in (folder / "logs").glob("*.log")}, expected)
        with (folder / "logs/stages.tsv").open() as report:
            stages = list(csv.DictReader(report, delimiter="\t"))
        self.assertCountEqual([row["stage"] for row in stages], expected)
        for row in stages:
            self.assertEqual(row["exit_code"], "0")
            self.assertGreaterEqual(int(row["duration_seconds"]), 0)
        target, = self.state.glob("Library/Caches/*/release-*/target")
        self.assertTrue((target / "release/bundle/macos" / f"{APP}.app").is_dir())
        self.assertTrue((target / "windows/x86_64-pc-windows-msvc").is_dir())
        for suffix in ["arm64.zip", "windows-x64-setup.exe", "windows-arm64-setup.exe",
                       "ubuntu-amd64.deb", "ubuntu-arm64.deb", "android-arm64.apk"]:
            self.assertTrue((folder / f"{APP}-1.2.10-{suffix}").is_file(), suffix)

    def test_failed_cask_update_stops_later_publication(self):
        events = self.desktop("publish", expected=21, FAIL="cask")
        self.assertIn("gh release create mac-v1.2.10", events)
        self.assertIn(f"{TOOLS}/publish-cask.sh 1.2.10", self.output)
        for platform in ("windows", "ubuntu", "android"):
            self.assertIn(f"./desktop publish-{platform} ", self.output)
        self.assertIn("gh api --method PUT", events)
        self.assertNotIn("gh release create desktop", events)
        self.assertNotIn("gh release create android", events)
        folder, = (self.repo / PACKAGES).iterdir()
        self.assertTrue((folder / "release.json").is_file())

    def test_failed_android_upload_only_suggests_the_remaining_step(self):
        events = self.desktop("publish", expected=23, FAIL="android-upload", SKIP_TESTFLIGHT="1")
        self.assertIn("gh release create desktop-v1.2.10", events)
        self.assertIn("./desktop publish-android ", self.output)
        self.assertNotIn("./desktop publish-windows ", self.output)
        self.assertNotIn("./desktop publish-ubuntu ", self.output)

    def test_action_date_lookup_requires_a_valid_response(self):
        for status, expected in (("404", 0), ("500", 1)):
            result = subprocess.run([self.repo / TOOLS / "dependency_age.sh"], cwd=self.repo,
                                    env={**self.env, "HTTP_ERROR": status}, text=True, capture_output=True)
            self.assertEqual(result.returncode, expected, result.stdout + result.stderr)

    def test_failed_build_stops_the_other_workers_before_upload(self):
        events = self.desktop("publish", expected=19, OVERLAP="1", FAIL="windows", STALL="1")
        self.assertNotIn("exportArchive", events)
        self.assertNotIn("gh release create", events)
        self.assertNotIn("gh api --method PUT", events)
        folder, = (self.repo / PACKAGES).iterdir()
        with (folder / "logs/stages.tsv").open() as report:
            outcomes = {row["stage"]: row["exit_code"] for row in csv.DictReader(report, delimiter="\t")}
        self.assertEqual(outcomes["windows"], "19")
        with self.assertRaises(ProcessLookupError):
            os.kill(int((self.state / "pid").read_text()), 0)

    def test_duplicate_version_stops_before_building(self):
        events = self.desktop("publish", expected=1, MAC_VERSION="1.2.9")
        self.assertNotIn("run build", events)
        self.assertNotIn("exportArchive", events)
        self.assertNotIn("gh release create", events)

    def test_wrong_archive_build_prevents_all_uploads(self):
        events = self.desktop("publish", expected=1, SKIP_INSTALLERS="1", SKIP_ANDROID="1", EXTRA_DIGIT="0")
        self.assertNotIn("exportArchive", events)
        self.assertNotIn("gh release create", events)

    def test_export_failure_blocks_github(self):
        events = self.desktop("publish", expected=20, SKIP_INSTALLERS="1", SKIP_ANDROID="1", FAIL="export")
        self.assertNotIn("docker", events)
        self.assertNotIn("android build", events)
        self.assertIn("mac export finished", events)
        self.assertNotIn("gh release create", events)

    def test_serial_build_with_no_remote_cannot_upload(self):
        self.git("remote", "remove", "origin")
        events = self.desktop("build", VERSION="1.0.0", RELEASE_SERIAL="1", EXPORT_DESTINATION="upload",
                              DOCKER_CONTEXT="colima", BUILDX_BUILDER="existing")
        self.assertEqual(events.count("export export"), 2)
        self.assertNotIn("gh ", events)
        self.assertNotIn("buildx stop", events)
        self.assertLess(events.rindex("docker buildx build"), events.index("cargo tauri build"))

    def test_cache_lock_and_interruption(self):
        self.check_interrupt("0")

    def test_interrupt_stops_serial_workers(self):
        self.check_interrupt("1")

    def check_interrupt(self, serial):
        linked = self.state / "second worktree"
        self.git("worktree", "add", "-q", "--detach", str(linked), "HEAD")
        proc = subprocess.Popen(["./desktop", "publish-ubuntu"], cwd=self.repo,
                                env={**self.env, "STALL": "1", "VERSION": "1.2.9", "RELEASE_SERIAL": serial},
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        try:
            deadline = time.monotonic() + 60
            while not (self.state / "pid").exists() and proc.poll() is None and time.monotonic() < deadline:
                time.sleep(0.1)
            self.assertTrue((self.state / "pid").exists())
            other = subprocess.run(["./desktop", "publish-ubuntu"], cwd=linked, env=self.env,
                                   capture_output=True, text=True, timeout=30)
            self.assertIn("Another desktop build", other.stderr)
            self.assertNotEqual(other.returncode, 0)
        finally:
            proc.terminate()
            output, _ = proc.communicate(timeout=30)
            self.git("worktree", "remove", str(linked))
        self.assertEqual(proc.returncode, 143, output)
        with self.assertRaises(ProcessLookupError):
            os.kill(int((self.state / "pid").read_text()), 0)
        self.assertEqual(self.git("worktree", "list", "--porcelain").count("worktree "), 1)
        self.assertNotIn("gh release create", (self.state / "events").read_text())
        lock, = self.state.glob("Library/Caches/*/release-*/lock")
        with lock.open() as handle:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_retry_verifies_the_saved_packages_without_building(self):
        folder = self.state / "saved packages #1"
        folder.mkdir()
        prefix = f"{APP}-1.2.9-"
        for suffix in ["arm64.zip", "ubuntu-amd64.deb", "ubuntu-arm64.deb",
                       "windows-x64-setup.exe", "windows-arm64-setup.exe", "android-arm64.apk"]:
            (folder / (prefix + suffix)).write_bytes(b"original")
        commit = self.git("rev-parse", "HEAD")
        receipt = ROOT / TOOLS / "release-assets.py"
        subprocess.run(["python3", receipt, "record", folder, "1.2.9", commit, "810000", "true", "true"],
                       env=self.env, check=True)
        asset = dict(name=prefix + "arm64.zip", digest="sha256:" + hashlib.sha256(b"original").hexdigest())
        release = dict(name=f"{APP} 1.2.9 (build 810000)", tag_name="mac-v1.2.9", draft=False, assets=[asset])
        (self.state / "mac.json").write_text(json.dumps(release))
        for tool in ("docker", "npm", "cargo", "tauri", "osslsigncode", "xcodebuild", "codesign"):
            (self.state / "bin" / tool).unlink()
        events = self.desktop("publish-ubuntu", folder)
        self.assertIn("gh release create desktop-v1.2.9", events)
        self.assertIn("(build 810000)", events)
        self.desktop("publish-windows", folder, EXISTING_RELEASE="1", MERGERIGHT_WINDOWS_SIGN_CONFIG="")
        events = self.desktop("publish-android", folder, EXISTING_RELEASE="1", ANDROID_KEYSTORE_PATH="")
        windows, android = [line for line in events.splitlines() if line.startswith("gh release upload ")]
        self.assertIn("desktop-v1.2.9", windows)
        self.assertIn("--clobber", windows)
        self.assertIn("windows-x64-setup.exe", windows)
        self.assertIn("windows-arm64-setup.exe", windows)
        self.assertNotIn(".deb", windows)
        self.assertIn("android-v1.2.9", android)
        self.assertIn("android-arm64.apk", android)
        self.assertNotRegex(events, "docker |cargo |npm |codesign |xcodebuild ")

        (folder / (prefix + "ubuntu-arm64.deb")).write_text("changed")
        mismatch = dict(release, assets=[dict(asset, digest="sha256:" + "0" * 64)])
        for sha, metadata in [(commit, mismatch), ("another-commit", release)]:
            result = subprocess.run(["python3", receipt, "verify", folder, "1.2.9", sha, "windows"],
                                    env=self.env, input=json.dumps(metadata), text=True, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
        events = self.desktop("publish-ubuntu", folder, expected=1)
        self.assertEqual(events.count("gh release create"), 1)
        self.assertEqual(events.count("gh release upload"), 2)

    def test_resume_only_uploads_missing_or_different_files(self):
        commit = self.git("rev-parse", "HEAD")
        paths = [self.state / f"{APP}-1.2.9-ubuntu-{arch}.deb" for arch in ("amd64", "arm64")]
        for package in paths:
            package.write_bytes(b"new package")
        correct = "sha256:" + hashlib.sha256(b"new package").hexdigest()
        remote = [dict(name=path.name, state="uploaded", digest=correct) for path in paths]
        title = "Windows and Ubuntu 1.2.9 (build 810000)"
        release = dict(tagName="desktop-v1.2.9", targetCommitish=commit, isDraft=False,
                       isPrerelease=False, name=title, assets=remote)

        def upload(expected, **changes):
            (self.state / "installer.json").write_text(json.dumps({**release, **changes}))
            command = ["python3", ROOT / TOOLS / "release-assets.py", "publish", release["tagName"],
                       title, commit, *paths]
            result = subprocess.run(command, cwd=self.repo, env=self.env, text=True, capture_output=True)
            self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
            events = self.state / "events"
            lines = events.read_text().splitlines()
            events.unlink()
            return [line for line in lines if "release view" not in line]

        self.assertEqual(upload(0), [])
        for second in [[], [dict(remote[1], digest="stale")], [dict(remote[1], state="starter")]]:
            transfer, = upload(0, assets=[remote[0], *second])
            self.assertIn("gh release upload", transfer)
            self.assertIn(paths[1].name, transfer)
            self.assertNotIn(paths[0].name, transfer)
        transfer, finish = upload(0, isDraft=True, assets=[remote[0]])
        self.assertIn(paths[1].name, transfer)
        self.assertIn("gh release edit desktop-v1.2.9", finish)
        self.assertEqual(upload(1, targetCommitish="another-commit"), [])
        self.assertEqual(upload(1, isDraft=True, name="Unrelated draft"), [])
        self.assertEqual(upload(1, isDraft=True, assets=[dict(name="another-file")]), [])

    def test_failed_release_lookup_does_not_create_a_release(self):
        events = self.desktop("publish-ubuntu", VERSION="1.2.9", FAIL="lookup", expected=1)
        self.assertNotRegex(events, r"gh release (create|edit|upload)")

    def test_bundled_windows_signer(self):
        identity = self.state / "test identity"
        identity.mkdir()
        for name in ("cert.pem", "key.pem"):
            (identity / name).write_text("fixture")
        events = self.desktop("publish-windows", VERSION="1.2.9", TAURI_CLI="../bin/tauri",
                              MERGERIGHT_WINDOWS_SIGN_CONFIG="",
                              MERGERIGHT_WINDOWS_SIGN_DIR=str(identity), CARGO_TARGET_DIR="target folder")
        self.assertNotIn("cargo tauri", events)
        self.assertEqual(events.count("osslsigncode verify"), 2)
        self.assertIn("gh release create desktop-v1.2.9", events)
        self.assertNotIn("docker ", events)
        binary = self.state / "example.exe"
        binary.write_text("original")
        result = subprocess.run([ROOT / TOOLS / "sign-windows.sh", identity, binary],
                                env={**self.env, "FAIL": "signature"})
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(binary.read_text(), "original")

    def test_missing_signing_setup_fails_before_compiling(self):
        events = self.desktop("publish", expected=1, MERGERIGHT_WINDOWS_SIGN_CONFIG="")
        self.assertNotIn("cargo tauri", events)
        self.assertNotIn("buildx build", events)
        self.assertNotIn("notarytool", events)
        events = self.desktop("publish-windows", expected=1, MERGERIGHT_WINDOWS_SIGN_CONFIG="{}")
        self.assertNotIn("cargo tauri", events)

    def test_unavailable_explicit_engine_is_not_replaced(self):
        (self.state / "bin/colima").symlink_to(self.state / "release-tool")
        events = self.desktop("publish-ubuntu", expected=1, DOCKER_HOST="unix:///no-engine", COLD_ENGINE="1")
        self.assertNotIn("colima start", events)
        self.assertNotIn("buildx", events)
        self.assertNotIn("gh ", events)

    def test_colima_keeps_other_containers_running_on_failure(self):
        (self.state / "bin/colima").symlink_to(self.state / "release-tool")
        events = self.desktop("publish", expected=1, COLD_ENGINE="1", BUSY_ENGINE="1", MAC_VERSION="1.2.9")
        self.assertIn("colima start", events)
        self.assertIn("docker buildx stop", events)
        self.assertNotIn("colima stop", events)

    def test_single_platform_uses_the_homebrew_version(self):
        (self.state / "bin/colima").symlink_to(self.state / "release-tool")
        events = self.desktop("publish-ubuntu", VERSION="1.2.9", COLD_ENGINE="1", FRESH="1")
        self.assertIn("colima start default --activate=false", events)
        self.assertIn("colima stop default", events)
        self.assertEqual(events.count("docker buildx build"), 3)
        self.assertIn("colima ssh -- cat /proc/sys/fs/binfmt_misc/rosetta", events)
        self.assertIn("docker exec buildx_buildkit_mergeright-release-", events)
        self.assertLess(events.index("docker exec buildx_buildkit_"), events.index("docker buildx build"))
        self.assertIn("(build 810000)", events)
        self.assertIn("Published change", (self.state / "notes").read_text())
        self.assertNotIn("/releases/generate-notes", events)
        self.assertIn("docker buildx create", events)
        self.assertIn("docker buildx stop", events)
        self.assertNotIn("cargo tauri", events)
        self.assertIn("gh release create desktop-v1.2.9", events)
        self.assertNotIn("gh api --method PUT", events)

    def test_colima_without_rosetta_stops_before_building(self):
        (self.state / "bin/colima").symlink_to(self.state / "release-tool")
        events = self.desktop("publish-ubuntu", expected=1, COLD_ENGINE="1", NO_ROSETTA="1")
        self.assertIn("Colima Rosetta is unavailable", self.output)
        self.assertNotIn("docker buildx build", events)
        self.assertIn("docker buildx stop", events)

    def test_colima_probe_failure_stops_before_release(self):
        (self.state / "bin/colima").symlink_to(self.state / "release-tool")
        events = self.desktop("publish-ubuntu", expected=1, COLD_ENGINE="1", FAIL="rosetta-probe")
        self.assertIn("cannot run the Ubuntu x64 Rust compiler", self.output)
        self.assertNotIn("gh release create", events)
        self.assertIn("docker buildx stop", events)

    def test_colima_probe_uses_the_published_checkout(self):
        (self.state / "bin/colima").symlink_to(self.state / "release-tool")
        self.git("checkout", "-qb", "older")
        self.write("Scripts/ubuntu.Dockerfile", "FROM rust:older AS rust\n")
        self.git("add", "Scripts/ubuntu.Dockerfile")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "Older image")
        self.desktop("publish-ubuntu", VERSION="1.2.9", COLD_ENGINE="1")
        self.assertIn("FROM rust:1.99-bookworm", (self.state / "rosetta-probe").read_text())


if __name__ == "__main__":
    unittest.main()
