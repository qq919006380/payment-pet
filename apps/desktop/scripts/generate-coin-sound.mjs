import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

// Original metallic impacts, drawer clack and register bell; no sampled audio.
const rate = 44100, duration = 1.15, samples = new Float64Array(Math.ceil(rate * duration));
let seed = 15773, lastNoise = 0, lowNoise = 0;
for (let index = 0; index < samples.length; index++) {
  const time = index / rate;
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const noise = seed / 2147483648 - 1, highNoise = noise - lastNoise;
  lastNoise = noise; lowNoise += .16 * (noise - lowNoise);
  for (const start of [0, .11]) {
    const elapsed = time - start;
    if (elapsed >= 0) samples[index] += .24 * lowNoise * Math.exp(-90 * elapsed) * Math.min(1, elapsed / .001);
  }
  for (const [start, frequency, gain] of [[.025, 2450, .72], [.09, 1980, .46], [.155, 2730, .61], [.27, 2210, .33], [.395, 2520, .2], [.49, 2860, .1]]) {
    const elapsed = time - start;
    if (elapsed < 0) continue;
    const attack = Math.min(1, elapsed / .0008);
    samples[index] += gain * attack * (.65 * Math.sin(2 * Math.PI * frequency * elapsed) * Math.exp(-32 * elapsed)
      + .36 * Math.sin(2 * Math.PI * frequency * 1.473 * elapsed) * Math.exp(-48 * elapsed)
      + .2 * Math.sin(2 * Math.PI * frequency * 2.137 * elapsed) * Math.exp(-70 * elapsed)
      + .3 * highNoise * Math.exp(-230 * elapsed));
  }
  const ring = time - .215;
  if (ring >= 0) {
    const attack = Math.min(1, ring / .002);
    samples[index] += .6 * attack * (Math.sin(2 * Math.PI * 2210 * ring) * Math.exp(-7.5 * ring)
      + .44 * Math.sin(2 * Math.PI * 3473 * ring) * Math.exp(-13 * ring)
      + .16 * Math.sin(2 * Math.PI * 5980 * ring) * Math.exp(-24 * ring));
  }
}
const peak = samples.reduce((maximum, sample) => Math.max(maximum, Math.abs(sample)), 0);
const wav = Buffer.alloc(44 + samples.length * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write('data', 36); wav.writeUInt32LE(samples.length * 2, 40);
for (let index = 0; index < samples.length; index++) wav.writeInt16LE(Math.round(samples[index] / peak * .5 * 32767), 44 + index * 2);
const output = fileURLToPath(new URL('../../../artifacts/generated-coin-sound.wav', import.meta.url));
await mkdir(dirname(output), { recursive: true }); await writeFile(output, wav);
console.log(`Generated ${duration}s mono PCM audition (${wav.length} bytes): ${output}`);
