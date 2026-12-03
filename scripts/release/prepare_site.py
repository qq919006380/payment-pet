"""Assemble the static website and its versioned Mac downloads."""

import argparse
import hashlib
import json
import re
import shutil
from pathlib import Path


def mac_archive(version):
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?", version):
        raise ValueError(f"Invalid desktop version for the download filename: {version!r}")
    return f"payment-pet-{version}-macos-arm64-beta.zip"


def verified_download(directory, name):
    archive = directory / name
    checksum = directory / (name + ".sha256")
    if not archive.exists() and not checksum.exists():
        return False
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if checksum.read_text().strip().split() != [digest, name]:
        raise ValueError(f"Invalid checksum for {name}")
    return True


def assemble_site(baseline, dist, output, name, base, new_download=None):
    downloads = baseline / "downloads"
    existing = verified_download(downloads, name)
    if existing and new_download:
        raise ValueError(f"Version already has a published archive: {name}")
    if not existing and (not new_download or not verified_download(new_download, name)):
        raise ValueError(f"Missing Mac archive: {name}")

    url = f"{base.rstrip('/')}/downloads/{name}"
    for page in ("index.html", "waffo-payment-notifications/index.html"):
        if f'href="{url}"' not in (dist / page).read_text():
            raise ValueError(f"{page} does not link to {url}")
    if f'href="{url}.sha256"' not in (dist / "waffo-payment-notifications/index.html").read_text():
        raise ValueError("Missing checksum link in the installation guide")

    # Downloads come exclusively from the published branch and the tested Mac build.
    if (dist / "downloads").exists() or (dist / ".git").exists():
        raise ValueError("Unexpected release files in Astro output")

    def skip_unused_recording(directory, names):
        if Path(directory) == dist / "media":
            return {"coin-shower.mp4", "coin-shower-poster.webp"} & set(names)
        return set()

    shutil.copytree(dist, output, ignore=skip_unused_recording)
    shutil.copytree(downloads, output / "downloads")
    if new_download:
        for file in (name, name + ".sha256"):
            shutil.copy2(new_download / file, output / "downloads" / file)
    (output / ".nojekyll").touch()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    plan = subcommands.add_parser("plan")
    plan.add_argument("baseline", type=Path)
    assemble = subcommands.add_parser("assemble")
    assemble.add_argument("baseline", type=Path)
    assemble.add_argument("dist", type=Path)
    assemble.add_argument("output", type=Path)
    assemble.add_argument("--base", required=True)
    assemble.add_argument("--new-download", type=Path)
    args = parser.parse_args()
    desktop = Path(__file__).resolve().parents[2] / "apps/desktop"
    version = json.loads((desktop / "src-tauri/tauri.conf.json").read_text())["version"]
    name = mac_archive(version)
    if args.command == "plan":
        print(f"archive={name}")
        print(f"version={version}")
        build_mac = not verified_download(args.baseline / "downloads", name)
        print(f"build_mac={str(build_mac).lower()}")
    else:
        assemble_site(args.baseline, args.dist, args.output, name, args.base, args.new_download)


if __name__ == "__main__":
    main()
