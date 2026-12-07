import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    target: 'es2022',
    // Three.js is ~600 kB minified on its own; don't warn about it.
    chunkSizeWarningLimit: 1000,
  },
});
