import { defineConfig } from 'vite';

// base './' lets the build work on GitHub Pages (any sub-path) and on any static host.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
  },
  optimizeDeps: {
    exclude: ['@mlightcad/libredwg-web'],
  },
});
