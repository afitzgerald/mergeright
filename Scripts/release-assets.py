"""Verify saved packages against the Mac release and upload only missing or changed assets."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

APP = "MergeRight"
CERTIFICATE = "MergeRight.cer"


def digest(path):
    if path.is_symlink() or not path.is_file() or not path.stat().st_size:
        raise ValueError(f"Missing or invalid package {path.name}")
    result = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            result.update(chunk)
    return "sha256:" + result.hexdigest()


def packages(folder, prefix, kind):
    suffixes = {
        "windows": ["windows-x64-setup.exe", "windows-arm64-setup.exe"],
        "ubuntu": ["ubuntu-amd64.deb", "ubuntu-arm64.deb"],
        "android": ["android-arm64.apk"],
    }
    files = [prefix + suffix for suffix in suffixes[kind]]
    if kind == "windows" and (folder / CERTIFICATE).exists():
        files.append(CERTIFICATE)
    return {name: digest(folder / name) for name in files}


def publish(tag, title, commit, *assets):
    repo = os.environ["GITHUB_REPOSITORY"]
    # Pass basenames to gh. A '#' in a directory name must not become a label.
    directory = Path(assets[0]).parent
    if any(Path(asset).parent != directory for asset in assets):
        raise ValueError("All packages must be in one directory")
    files = {Path(asset).name.split("#", 1)[0]: Path(asset).name for asset in assets}
    hashes = {name: digest(directory / name) for name in files}
    # The CLI can find a draft left by an interrupted create. A lookup failure
    # other than a missing release must not start a second publication.
    view = subprocess.run(["gh", "release", "view", tag, "--repo", repo, "--json",
                           "tagName,targetCommitish,isDraft,isPrerelease,name,assets"],
                          text=True, capture_output=True)
    if view.returncode:
        if view.stderr.strip() != "release not found":
            sys.exit(view.stderr.strip() or f"Could not look up {tag}")
        subprocess.run(["gh", "release", "create", tag, "--repo", repo, "--target", commit,
                        "--title", title, "--generate-notes", "--latest=false", *files.values()],
                       cwd=directory, check=True)
        return

    release = json.loads(view.stdout)
    if release["tagName"] != tag or release["targetCommitish"] != commit or release["isPrerelease"]:
        raise ValueError(f"Refusing to change {tag}. Expected a release for {commit}.")
    remote = {item["name"]: item for item in release["assets"]}
    if release["isDraft"] and (release["name"] != title or remote.keys() - files.keys()):
        raise ValueError(f"Review the existing draft for {tag}. Its title or files differ from this upload.")

    # --clobber deletes the old asset before uploading its replacement.
    pending = [path for name, path in files.items() if name not in remote
               or remote[name]["state"] != "uploaded" or remote[name].get("digest") != hashes[name]]
    if pending:
        subprocess.run(["gh", "release", "upload", tag, "--repo", repo, "--clobber", *pending],
                       cwd=directory, check=True)
    else:
        print(f"{tag} already has the selected files.")
    if release["isDraft"]:
        subprocess.run(["gh", "release", "edit", tag, "--repo", repo,
                        "--draft=false", "--latest=false"], check=True)


def main():
    if sys.argv[1] == "publish":
        publish(*sys.argv[2:])
        return

    action, directory, version, commit, *args = sys.argv[1:]
    folder = Path(directory)
    manifest = folder / "release.json"
    prefix = f"{APP}-{version}-"
    zip_name = prefix + "arm64.zip"
    source = dict(repository=os.environ["GITHUB_REPOSITORY"], version=version, commit=commit)

    if action == "record":
        build, installers, android = args
        kinds = ["windows", "ubuntu"] if installers == "true" else []
        if android == "true":
            kinds.append("android")
        data = dict(source=source, build=build, mac=digest(folder / zip_name),
                    packages={kind: packages(folder, prefix, kind) for kind in kinds})
        manifest.write_text(json.dumps(data, indent=2) + "\n")
        return

    if action != "verify":
        raise ValueError("Expected record or verify")
    kind, = args
    data = json.loads(manifest.read_text())
    release = json.load(sys.stdin)
    if data["source"] != source or release["tag_name"] != f"mac-v{version}" or release["draft"]:
        raise ValueError("The saved packages do not match the published Homebrew version and commit")
    build = data["build"]
    remote_zip = next((asset for asset in release["assets"] if asset["name"] == zip_name), None)
    if (not build.isdecimal() or release["name"] != f"{APP} {version} (build {build})"
            or not remote_zip or not remote_zip.get("digest") or remote_zip["digest"] != data["mac"]):
        raise ValueError("The saved build does not match the published Mac ZIP")
    if packages(folder, prefix, kind) != data["packages"].get(kind):
        raise ValueError(f"The saved {kind} files have changed")
    print(build)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
    except (KeyError, OSError, ValueError, TypeError, AttributeError) as error:
        sys.exit(f"Cannot use these release packages. {error}")
