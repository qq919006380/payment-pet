import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';

export default defineConfig({
  vite: {
    server: {
      fs: {
        allow: [
          '.',
          '../assets/audio/coins.wav',
          '../assets/desktop-pet/spritesheet.webp',
          '../src/coin-art.ts',
          '../src/theme.ts',
        ].map((path) => fileURLToPath(new URL(path, import.meta.url))),
      },
    },
  },
});
