# Export the desktop source locally

Run this from the repository root to prepare a standalone copy for source distribution. Choose a commit that uses the monorepo layout and a new destination outside the checkout.

```sh
node scripts/prepare-public-source.mjs ../payment-pet-desktop-source HEAD
```

Replace `HEAD` with a commit or tag to export that version. The script reads committed files and leaves existing destination directories intact.

The export contains `apps/desktop/`, the shared code and artwork in `packages/pet-visuals/`, the workspace dependency locks, the desktop CI workflow and the project license. Git history, local payment data, the website and release archives are outside its file list.

The exporter runs `apps/desktop/scripts/generate-coin-sound.mjs` in the new directory. It writes a synthetic stereo WAV, its checksum and its credits under `packages/pet-visuals/assets/audio/` in that copy. The app and website in the source checkout continue to use the selected Sonilo recording.

Follow the generated README to install dependencies, run the desktop tests and build. Review distribution rights for the mascot and name before sharing the export. Exporting is local and independent of GitHub Pages and the beta download.
