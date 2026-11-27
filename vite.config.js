// vite.config.js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  define: process.env.VERCEL_ENV === 'preview' ? {'import.meta.env.VITE_STUDIO_PREVIEW':JSON.stringify('isolated')} : {},
  plugins: [react()],
  root: '.',
  base: '/',
  server: {
    port: 5173
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
});
