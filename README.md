# Pancake Pet

A standalone macOS and Windows companion for Pancake. The mascot follows the supplied Pancake avatar references: a mint-green organic blob with a soft paper texture, simple black-line expressions and two floating bean-shaped hands. Launch it from its icon and drag or right-click the character. Clicks in the transparent space go to the app underneath. On macOS, the pet follows you across virtual desktops on its display. Use the menu-bar icon to show, hide or quit the pet. On Windows, use the system tray. Opening a second instance focuses the first one.

## Install

- macOS. Copy `Pancake Pet.app` to Applications. If you have a `.dmg`, open it first and copy the app from the mounted disk image.
- Windows. Run the Pancake Pet `.exe` or `.msi` installer and follow the on-screen steps.

Open Pancake Pet after installing. Payment monitoring requires Node.js and a Pancake CLI version that supports background GraphQL queries.

## Connect

The pet uses your installed Node.js 22.14+ and Pancake CLI. Its watcher uses the CLI's `graphql query --background` option to read payments with the merchant login saved in the same `WAFFO_CONFIG_DIR`. Install or update the CLI when prompted, then choose **Reconnect** in **Connection details**.

When the pet needs a sign-in, it shows a waiting animation and prompts you to run `pancake login` in a terminal. Once the CLI saves the login, the pet uses it automatically. Credentials remain in the protected CLI configuration.

Right-click the pet or use the tray/menu-bar menu for **Show/Hide pet**, **Show amounts**, **Test/Production**, connection details, export and quit. Hiding keeps polling active. Amount visibility is remembered after restart. The optional details panel displays the active configuration directory and offers reconnect.

Choose **大小调整 / Adjust size** from the right-click or tray menu. The slider opens above the pet and stays in place as you resize it in real time, from 50% to 160%. Use the arrow keys for 1% adjustments. Click **×** or press Escape to close the slider. The chosen size is remembered after restart.

Menu modes select the real CLI Test/Production environment. Verification must succeed before the shared CLI selection is saved. Failure preserves the selection. Switching clears old effects and establishes a new baseline. RSA keys retain their assigned environment. Run `pancake login` in a terminal to use a browser session for switching modes.

Choose **撒金币 / Coin shower** from the right-click or tray menu to preview the full-screen effect without logging in. The preview shows a sample `+ $9.99` near the end when amounts are enabled. A requested preview waits for active and queued payment celebrations. The amount toggle and reduced-motion preference also apply. Previewing restores a hidden pet window and leaves payment history and the monitored environment intact.

The pet carries an amber **测试** / **TEST** badge and glow while monitoring the verified Test environment. Production has no test badge. The menu has one mode item showing the current environment and its switch target; it stays disabled without verified context or while an operation is pending. A single language option switches the entire pet interface and native menu between Chinese and English, immediately and without restarting payment monitoring. Language and amount-display preferences are both remembered.

The CLI and the pet share the directory selected by `WAFFO_CONFIG_DIR`, defaulting to `~/.waffo-pancake` on macOS and `%USERPROFILE%\.waffo-pancake` on Windows. It contains the CLI's `config.json` and pet preferences in `desktop-settings.json`. Running `pancake logout` clears the shared login.

On macOS, a Finder launch also reads an exported `WAFFO_CONFIG_DIR` from the login shell when the environment does not already provide it. On Windows, set it as a user environment variable for launches from Explorer. Use an absolute path to select the same directory from any working directory. After changing it, quit and reopen the pet. A temporary variable attached to a single CLI command is scoped to that command.

Use `pancake env test` or `pancake env prod` to change a browser session's environment. RSA login retains its server-assigned environment. The pet verifies identity and environment before reading payments. Sign in again with the CLI if access expires. Payment checks are read-only.

## Payment behavior

The pet pulls a popper from behind its back and grips it with both hands. On either side of the display, the pet turns toward the center and fires. Near the horizontal center, it faces forward and fires upward. Mirror-polished gold coins carry the payment currency's symbol, or its code if it has no distinct symbol. The transparent effect lets clicks reach the desktop and other apps. As the coins fall away, the center of the display shows the amounts, such as `+ $9.99` or `+ $0.00`, in warm gold. Each currency has its own line. The payment snapshot supplies the expected total after discounts, including tax. Same-currency totals use integer arithmetic. Turning off **Show amounts** immediately clears the numbers and keeps the coins and sound. Reduced motion presents the amounts as static text.

The pet reads `payments.snapshotAmountDetails { total currency }` through the existing CLI grant. If the server rejects the selection or reports an execution error on those fields, the pet falls back to ID/status polling and retries the selection after a minute. A missing or invalid total leaves the celebration intact and shows that the amount is unavailable.

- The first scan for a merchant and environment establishes the baseline for payments created in the previous two hours, without celebrating existing successes.
- The desktop starts a check every five seconds when idle. Counts and pages use the same rolling two-hour bounds for the entire scan. Larger scans pace their requests to leave room on the shared GraphQL quota, so a scan can span several intervals. Scans do not overlap, and the pet waits before retrying when the API rate-limits requests.
- A payment created more than two hours ago is outside the scan window, even if it succeeds now. Within the window, a payment can transition to succeeded and trigger normally after its creation.
- New successes trigger a short coin effect. Zero-amount successes count too. Multiple new successes in one scan share one effect and a count. Payment effects finish their amount display before a subsequent effect starts. Queued offers are checked again for visibility and expiration before playback.
- Payment IDs are deduplicated within the current API server, merchant and verified environment. Switching context establishes a fresh baseline. For the same context, the pet saves the baseline and pending IDs privately in `desktop-payments.json` under `WAFFO_CONFIG_DIR`, alongside its preferences. The file stores timestamps and delivery status.
- The pet celebrates while its window is visible, including after a macOS desktop switch. A locked session or hidden window holds celebrations. When the pet is visible again, it combines the eligible pending payments into a coin shower and sound. Reopening catches up on eligible successes since the last saved scan, including payments received while the app was closed.
- Native window visibility and expiry are checked at playback. Payments created more than two hours earlier are dropped, including queued ones. The pet saves delivery after the effect starts and gives that write a short time to finish on a normal quit.
- Reduced-motion settings suppress moving sprites and coin particles while retaining the success message. Connection errors contain no server payloads or credentials.

## Export a Codex skin

Choose **Export Codex skin** and select a new ZIP filename. Existing files are preserved. The archive contains a fixed public pet manifest, WebP atlas, preview, checksums and installation instructions. No configuration, keys, merchant ID or payment data are read by the exporter. Install the extracted `pancake` folder manually in the Codex Home `pets` directory and select it in your supported client. Exporting does not modify an existing Codex installation.

The atlas follows the official OpenAI hatch-pet V1 layout: 1536×1872, eight columns, nine rows, 192×208 cells. Used-frame counts are 6/8/8/4/5/8/6/6/6; unused cells are transparent. Structural validation and visual QA do not establish actual client import. Payment celebrations are available in this independent app; Codex receives appearance only.

## Local development

The Tauri desktop app (`apps/desktop/`) and Astro website (`apps/web/`) share their pet artwork, coin effects and audio through `packages/pet-visuals/`. Install dependencies once at the repository root, using Node.js 24.21 or later in the 24.x series and the pnpm version pinned in the root `package.json`. The workspace uses a single `pnpm-lock.yaml`. To build the desktop app, also install stable Rust and the native tools for the target OS. macOS needs Xcode Command Line Tools. Windows needs Rust MSVC, C++ build tools and WebView2.

```sh
# Pancake Pet repository root
pnpm install --frozen-lockfile

# Website (development server or static build in apps/web/dist/)
pnpm --filter payment-pet-site dev
pnpm --filter payment-pet-site build

# Desktop frontend (development server or production build)
pnpm dev
pnpm build

# Full desktop app, including the native host
pnpm tauri dev

# Native installer (macOS .app/.dmg or Windows NSIS/MSI)
pnpm tauri build
```

Build natively for macOS arm64/x64 or Windows x64. Build outputs are under `apps/desktop/src-tauri/target/release/bundle/`. Developer builds are unsigned or ad-hoc signed. Payment monitoring at runtime uses the installed `pancake` command and its own dependencies. Set `PANCAKE_CLI_PATH` to an absolute executable path to select a specific CLI installation.

```sh
pnpm typecheck
pnpm check:assets
# Run desktop and website tests
pnpm test
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml --check
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo clippy --locked --manifest-path apps/desktop/src-tauri/Cargo.toml -- -D warnings
```

The watcher tests cover polling, delivery and the CLI adapter with synthetic payment fixtures. Native exporter tests inspect the ZIP allowlist and verify that existing files are preserved. Verify dragging, tray quit, sleep/wake, scaling, fresh installation and Codex import on each platform before release.

## Releases

Push changes to `main` in `qq919006380/payment-pet`. The website source is in `apps/web/`. The `release/site` branch of the same repository stores the static site and its versioned downloads. Actions manages that branch. The original 0.1.0 Apple Silicon beta and its checksum are already there.

- Website or shared artwork changes run the website tests and rebuild the site. Once Pages is enabled, a successful push to `main` deploys the site with its download button.
- For a new Apple Silicon beta, update the desktop version in `apps/desktop/src-tauri/tauri.conf.json` and push it with the intended desktop changes. When that version has no archive, the workflow tests the desktop app, builds it on an Apple Silicon runner, verifies its ad-hoc signature, and publishes the ZIP and SHA-256 checksum with the website. A website update reuses the existing version byte-for-byte. Older downloads keep their versioned paths on the new site.
- Other desktop changes run the existing macOS and Windows checks. Successful desktop jobs store installers as GitHub Actions artifacts for 14 days.
- Pull requests, other source branches and manual runs of **GitHub Pages** produce a downloadable `website-preview` artifact. Manual runs always stop at preview. With Pages disabled, pushes to `main` also stop at preview.

For the first cutover, select **Settings → Pages → Source → GitHub Actions** in `payment-pet` and push the next website or desktop-version change to `main`. The default project URL is `https://qq919006380.github.io/payment-pet/`. A personal private repository requires GitHub Pro for Pages. GitHub Free supports Pages from a public repository. The legacy `/payment-pet-site/` URL belongs to the old repository. [GitHub Pages availability and project URLs](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)

To check the complete website locally, run the following from the workspace root after installing dependencies.

```sh
preview=$(mktemp -d)
git fetch origin release/site
git archive FETCH_HEAD | tar -x -C "$preview"
archive=$(python3 scripts/release/prepare_site.py plan "$preview" | sed -n 's/^archive=//p')
PUBLIC_MAC_BETA_ARCHIVE="$archive" pnpm --filter payment-pet-site build --base /payment-pet
python3 scripts/release/prepare_site.py assemble "$preview" apps/web/dist "$preview/payment-pet" --base /payment-pet
python3 -m http.server --bind 127.0.0.1 --directory "$preview" 8080
```

Open `http://127.0.0.1:8080/payment-pet/`. This example uses a desktop version already present in `release/site`.

## Structure

- `apps/desktop/src/` contains the pet renderer, full-display coin shower and settings UI. `connector-protocol.ts` defines watcher messages and amount display.
- `apps/desktop/watcher/` handles polling, deduplication, pending payments and the read-only CLI adapter.
- `apps/desktop/src-tauri/` contains the native lifecycle, tray, power notifications, connector supervision and public skin exporter.
- `apps/desktop/assets/pets/pancake/` contains the Codex V1 artwork, manifest, preview and provenance.
- `apps/desktop/scripts/` contains desktop tests and asset tools, including `check-pet-assets.mjs` and `build-desktop-pet-atlas.py`.
- `apps/web/` contains the Astro homepage, Waffo setup guide and website tests.
- `packages/pet-visuals/src/` holds the sprite timing and atlas layout in `theme.ts` and the coin artwork in `coin-art.ts`. Both apps use these files.
- `packages/pet-visuals/assets/` holds the coin sound and credits under `audio/` and the higher-resolution 57-frame atlas under `desktop-pet/`. The desktop atlas build script rebuilds it from the archived source strips. The desktop canvas uses the selected size and screen pixel density, and the Codex export keeps its original grid and resolution.
- `artifacts/` holds local outputs, including beta archives.

The renderer receives sanitized state and visual actions through the native host. It has no general shell/filesystem/network capability and never receives the session token. The internal versioned NDJSON protocol runs over inherited pipes; no listening port is opened by the app.

Successful-payment celebrations and **撒金币 / Coin shower** play the selected 3.7-second stereo coin shower, including zero-amount payments and when amounts are hidden. Playback uses native macOS/Windows audio and follows system output and volume; it does not request microphone access or loop. Repeated playback replaces the previous clip. The audio is separate from the Codex appearance export.

Sound effects by [Sonilo](https://sonilo.com/royalty-free-sound-effects/objects/cascading-coin-pour-spill?ref=hVFWfCy4). The selected edit uses an officially downloaded MP3 excerpt with the approved toss/landing amplitude envelope and unchanged pitch/speed. Source, processing and SHA-256 are recorded in `packages/pet-visuals/assets/audio/asset-info.json`. `CREDITS.txt` is bundled beside the WAV. The project owner confirmed permission to distribute this edit with the Payment Pet website and desktop app. `node apps/desktop/scripts/generate-coin-sound.mjs` writes an independent synthetic audition to `artifacts/generated-coin-sound.wav` and does not replace the selected asset.
