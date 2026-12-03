import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const [directory, ref = 'HEAD', ...extra] = process.argv.slice(2);
if (!directory || extra.length) {
  throw Error('Usage: node scripts/prepare-public-source.mjs <new-directory-outside-this-repository> [commit]');
}

const requested = resolve(directory);
const output = join(await realpath(dirname(requested)), basename(requested));
const outputFromSource = relative(source, output);
if (!isAbsolute(outputFromSource) && outputFromSource !== '..' && !outputFromSource.startsWith(`..${sep}`)) {
  throw Error('Choose an output directory outside the source repository.');
}

const git = (args, options) => execFileSync('git', args, { cwd: source, ...options });
const commit = git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], { encoding: 'utf8' }).trim();
const desktop = 'apps/desktop';
const visuals = 'packages/pet-visuals';
const generator = `${desktop}/scripts/generate-coin-sound.mjs`;
const audioDirectory = `${visuals}/assets/audio`;
const includedFiles = new Set([
  '.gitattributes', '.gitignore', '.github/workflows/desktop.yml', 'LICENSE', 'README.md',
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', generator,
  ...[
    'coin-shower.html', 'index.html', 'size.html', 'package.json', 'tsconfig.json', 'vite.config.ts',
    'assets/pets/pancake/asset-info.json', 'assets/pets/pancake/icon.png', 'assets/pets/pancake/pet.json',
    'assets/pets/pancake/preview.gif', 'assets/pets/pancake/spritesheet.webp',
    'src-tauri/Cargo.lock', 'src-tauri/Cargo.toml', 'src-tauri/Info.plist', 'src-tauri/build.rs', 'src-tauri/tauri.conf.json',
  ].map(path => `${desktop}/${path}`),
  ...['package.json', 'assets/desktop-pet/asset-info.json', 'assets/desktop-pet/spritesheet.webp'].map(path => `${visuals}/${path}`),
]);
const sourceDirectories = [
  ...['scripts/', 'src/', 'src-tauri/capabilities/', 'src-tauri/icons/', 'src-tauri/native/', 'src-tauri/src/', 'watcher/'].map(path => `${desktop}/${path}`),
  `${visuals}/src/`,
];
const sourceFiles = git(['ls-tree', '-rz', commit], { encoding: 'utf8' }).split('\0').filter(Boolean);
const files = [];
for (const entry of sourceFiles) {
  const separator = entry.indexOf('\t');
  const mode = entry.slice(0, 6);
  const path = entry.slice(separator + 1);
  if (!includedFiles.has(path) && !sourceDirectories.some(prefix => path.startsWith(prefix))) continue;
  if (!includedFiles.has(path) && path.split('/').some(part => part.startsWith('.'))) {
    throw Error(`Review hidden path before exporting: ${path}`);
  }
  if (mode !== '100644' && mode !== '100755') throw Error(`Only regular files can be exported: ${path}`);
  files.push(path);
}
for (const path of includedFiles) {
  if (!files.includes(path)) throw Error(`The selected commit is missing a required monorepo file: ${path}`);
}

const archive = git(['--literal-pathspecs', 'archive', '--format=tar', commit, '--', ...files], {
  maxBuffer: 64 * 1024 * 1024,
});
const sound = { duration: 3.7, sampleRate: 44100, channels: 2 };
await mkdir(output);
try {
  execFileSync('tar', ['-xf', '-', '-C', output], { input: archive });
  const readmePath = join(output, 'README.md');
  const readme = await readFile(readmePath, 'utf8');
  const developmentHeading = /^## Local development$/m.exec(readme);
  if (!developmentHeading) throw Error('Could not locate the desktop build instructions in README.md.');
  const productGuide = readme.slice(0, developmentHeading.index).trimEnd();
  const buildGuide = [
    '## Build the desktop app', '',
    `The desktop app lives in \`${desktop}/\` and uses the artwork, animation and audio in \`${visuals}/\`.`, '',
    'Use Node.js 24.21 or later in the 24.x series and the pnpm version pinned in the root package.json. Native builds also require stable Rust and the platform build tools. On macOS, install Xcode Command Line Tools. On Windows, use Rust MSVC, C++ build tools and WebView2.', '',
    '```sh', 'pnpm install --frozen-lockfile', 'pnpm check:assets', 'pnpm test', 'pnpm build', 'pnpm tauri build', '```', '',
    `Native installers are written to \`${desktop}/src-tauri/target/release/bundle/\`.`, '',
    `The bundled coin sound is synthesized from \`${generator}\`. For a local build with your own sound, replace \`${audioDirectory}/coins.wav\` with a 3.7-second stereo WAV encoded as 16-bit PCM at 44.1 kHz with a standard 44-byte header. Keep any required attribution with the replacement.`, '',
  ].join('\n');
  await writeFile(readmePath, `${productGuide}\n\n${buildGuide}`);

  const privateReferences = /sonilo|npm\.pkg\.github\.com|github\.com\/waffo-com\/waffo-pancake-cli|\/Users\/[^/\s]+\/|\$\{\{\s*secrets\./i;
  for (const path of files) {
    if (/\.(gif|icns|ico|png|webp)$/i.test(path)) continue;
    const contents = await readFile(join(output, path), 'utf8');
    if (privateReferences.test(contents)) throw Error(`Review private references before exporting: ${path}`);
  }

  const generated = join(output, 'artifacts', 'generated-coin-sound.wav');
  execFileSync(process.execPath, [join(output, generator)], { cwd: output });
  const mono = await readFile(generated);
  await rm(generated);
  await rmdir(dirname(generated));
  const wav = stereoCoinSound(mono);
  const audio = join(output, audioDirectory);
  await mkdir(audio);
  await writeFile(join(audio, 'coins.wav'), wav);
  const credit = `Original synthetic sound generated from ${generator} under the project MIT license.`;
  await writeFile(join(audio, 'CREDITS.txt'), `${credit}\n`);
  await writeFile(join(audio, 'asset-info.json'), `${JSON.stringify({
    filename: 'coins.wav',
    ...sound,
    sha256: createHash('sha256').update(wav).digest('hex'),
    attribution: credit,
  }, null, 2)}\n`);
} catch (error) {
  await rm(output, { recursive: true, force: true });
  throw error;
}

console.log(`Prepared public source from ${commit} at ${output}`);

function stereoCoinSound(mono) {
  const headerBytes = 44;
  const stereoFrameBytes = 2 * sound.channels;
  const dataBytes = Math.round(sound.sampleRate * sound.duration) * stereoFrameBytes;
  if (mono.length <= headerBytes || mono.length % 2 || mono.toString('ascii', 0, 4) !== 'RIFF' ||
      mono.toString('ascii', 8, 16) !== 'WAVEfmt ' || mono.toString('ascii', 36, 40) !== 'data' ||
      mono.readUInt16LE(20) !== 1 || mono.readUInt16LE(22) !== 1 || mono.readUInt32LE(24) !== sound.sampleRate ||
      mono.readUInt16LE(34) !== 16 || mono.readUInt32LE(40) !== mono.length - headerBytes ||
      (mono.length - headerBytes) * 2 > dataBytes) {
    throw Error('Expected a short 44.1 kHz mono PCM clip from the sound generator.');
  }
  const stereo = Buffer.alloc(headerBytes + dataBytes);
  mono.copy(stereo, 0, 0, headerBytes);
  stereo.writeUInt32LE(stereo.length - 8, 4);
  stereo.writeUInt16LE(sound.channels, 22);
  stereo.writeUInt32LE(sound.sampleRate * stereoFrameBytes, 28);
  stereo.writeUInt16LE(stereoFrameBytes, 32);
  stereo.writeUInt32LE(dataBytes, 40);
  for (let frame = 0; frame < (mono.length - headerBytes) / 2; frame++) {
    const sample = mono.readInt16LE(headerBytes + frame * 2);
    const offset = headerBytes + frame * stereoFrameBytes;
    stereo.writeInt16LE(sample, offset);
    stereo.writeInt16LE(sample, offset + 2);
  }
  return stereo;
}
