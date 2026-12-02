import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../assets/pets/pancake');
const manifest = JSON.parse(await readFile(resolve(root, 'pet.json'), 'utf8'));
const fields = Object.keys(manifest).sort();
if (fields.join(',') !== 'description,displayName,id,spritesheetPath' || manifest.id !== 'pancake' || manifest.spritesheetPath !== 'spritesheet.webp') throw Error('Invalid Codex V1 manifest');
const webp = await readFile(resolve(root, 'spritesheet.webp'));
if (webp.toString('ascii', 0, 4) !== 'RIFF' || webp.toString('ascii', 8, 12) !== 'WEBP') throw Error('Missing WebP atlas');
await readFile(resolve(root, 'icon.png')); await readFile(resolve(root, 'preview.gif'));
const info = JSON.parse(await readFile(resolve(root, 'asset-info.json'), 'utf8'));
if (info.quality.atlasValidation !== 'pass' || info.quality.visualQa !== 'pass' || info.quality.frameInspectionErrors !== 0) throw Error('Pet asset QA has not passed');
for (const [name, record] of Object.entries(info.files)) {
  if (!['spritesheet.webp', 'pet.json', 'preview.gif', 'icon.png'].includes(name)) throw Error('Unexpected asset record');
  const bytes = await readFile(resolve(root, name));
  if (bytes.length !== record.bytes || createHash('sha256').update(bytes).digest('hex') !== record.sha256) throw Error(`Asset QA hash changed: ${name}`);
}
const desktop = resolve(root, '../../desktop-pet');
const desktopInfo = JSON.parse(await readFile(resolve(desktop, 'asset-info.json'), 'utf8'));
const desktopSheet = await readFile(resolve(desktop, 'spritesheet.webp'));
if (desktopInfo.cellWidth !== 2 * info.atlas.cell_width || desktopInfo.cellHeight !== 2 * info.atlas.cell_height ||
    desktopInfo.width !== 2 * info.atlas.width || desktopInfo.height !== 2 * info.atlas.height ||
    desktopInfo.codexAtlasSha256 !== info.files['spritesheet.webp'].sha256 ||
    createHash('sha256').update(desktopSheet).digest('hex') !== desktopInfo.sha256) {
  throw Error('Desktop atlas does not match the approved pet artwork');
}
console.log('Codex V1 and high-resolution desktop pet assets verified.');
