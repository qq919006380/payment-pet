import hashlib
from pathlib import Path
import tempfile
import unittest

from prepare_site import assemble_site, mac_archive, verified_download


class SiteReleaseTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        root = Path(work.name)
        self.baseline = root / "old"
        self.downloads = self.baseline / "downloads"
        self.downloads.mkdir(parents=True)
        self.dist = root / "dist"
        self.guide = self.dist / "waffo-payment-notifications"
        self.guide.mkdir(parents=True)
        self.output = root / "site"
        self.new = root / "new"
        self.new.mkdir()
        self.name = mac_archive("0.1.0")
        self.make_pages(self.name)

    def make_pages(self, name):
        url = f"/payment-pet/downloads/{name}"
        link = f'<a href="{url}" download>Download</a>'
        (self.dist / "index.html").write_text(link)
        (self.guide / "index.html").write_text(link + f'<a href="{url}.sha256">Checksum</a>')

    def archive(self, directory, name, data):
        (directory / name).write_bytes(data)
        digest = hashlib.sha256(data).hexdigest()
        (directory / (name + ".sha256")).write_text(f"{digest}  {name}\n")

    def assemble(self, name, new=None):
        assemble_site(self.baseline, self.dist, self.output, name, "/payment-pet", new)

    def test_accepts_prerelease_version_but_rejects_paths(self):
        self.assertEqual(mac_archive("0.2.0-rc.1"), "payment-pet-0.2.0-rc.1-macos-arm64-beta.zip")
        with self.assertRaises(ValueError):
            mac_archive("../0.2.0")

    def test_reuses_original_bytes_and_excludes_unused_video(self):
        self.archive(self.downloads, self.name, b"original")
        media = self.dist / "media"
        media.mkdir()
        for asset in ("coin-shower.mp4", "coin-shower-poster.webp", "pet.png"):
            (media / asset).touch()
        self.assemble(self.name)
        self.assertEqual((self.output / "downloads" / self.name).read_bytes(), b"original")
        self.assertEqual([p.name for p in (self.output / "media").iterdir()], ["pet.png"])
        self.assertTrue((self.output / ".nojekyll").is_file())

    def test_new_version_preserves_previous_downloads(self):
        self.archive(self.downloads, self.name, b"original")
        updated = mac_archive("0.2.0")
        self.make_pages(updated)
        self.archive(self.new, updated, b"updated")
        self.assemble(updated, self.new)
        for name in (self.name, updated):
            self.assertTrue(verified_download(self.output / "downloads", name))

    def test_refuses_replacement_or_missing_archive(self):
        with self.assertRaisesRegex(ValueError, "Missing Mac archive"):
            self.assemble(self.name)
        self.archive(self.downloads, self.name, b"original")
        self.archive(self.new, self.name, b"new")
        with self.assertRaisesRegex(ValueError, "already has"):
            self.assemble(self.name, self.new)

    def test_detects_damaged_archive_and_incomplete_checksum_pair(self):
        self.archive(self.downloads, self.name, b"original")
        (self.downloads / self.name).write_bytes(b"corrupt")
        with self.assertRaisesRegex(ValueError, "Invalid checksum"):
            self.assemble(self.name)
        (self.downloads / self.name).unlink()
        with self.assertRaises(FileNotFoundError):
            verified_download(self.downloads, self.name)

    def test_detects_wrong_download_url_and_missing_guide_checksum(self):
        self.archive(self.downloads, self.name, b"original")
        (self.dist / "index.html").write_text('<a href="/downloads/old.zip">Download</a>')
        with self.assertRaisesRegex(ValueError, "does not link"):
            self.assemble(self.name)
        self.make_pages(self.name)
        (self.guide / "index.html").write_text((self.dist / "index.html").read_text())
        with self.assertRaisesRegex(ValueError, "Missing checksum link"):
            self.assemble(self.name)
