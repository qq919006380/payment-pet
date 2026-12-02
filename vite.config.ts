import { defineConfig } from 'vite';

export default defineConfig({
  clearScreen: false, publicDir: false,
  server: { host: '127.0.0.1', port: 1420, strictPort: true, fs: { allow: ['..'] } },
  build: {
    target: ['es2022', 'safari15'],
    rolldownOptions: { input: { pet: 'index.html', size: 'size.html', coinShower: 'coin-shower.html' } },
  },
});
