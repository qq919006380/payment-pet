import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';

export default defineConfig({
  vite: {
    server: {
      fs: {
        allow: ['.', fileURLToPath(new URL('../../packages/pet-visuals/', import.meta.url))],
      },
    },
  },
});
