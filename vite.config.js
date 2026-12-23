import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths, so the built site works from any folder: GitHub Pages, Netlify, a USB stick.
  base: './',
  worker: { format: 'es' },
  server: { port: 5173, strictPort: false },
  build: { target: 'es2022' },
});
