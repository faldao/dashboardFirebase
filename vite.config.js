// vite.config.js
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(async ({mode}) => {
  const env=loadEnv(mode,process.cwd(),'VITE_');
  const publicConfig=process.env.VITE_STUDIO_FIREBASE_CONFIG||env.VITE_STUDIO_FIREBASE_CONFIG;
  if(publicConfig) {
    const {firebaseClientEnvironment}=await import('./lib/studio/firebase-client-environment.mjs');
    const checked=firebaseClientEnvironment({VITE_STUDIO_PREVIEW:'isolated',VITE_STUDIO_FIREBASE_CONFIG:publicConfig},{projectId:'chatbot-viproomer',apiKey:'AIzaSyDHkv77FfASpHnPh9MIBSmxRv-pHdu0mQQ',messagingSenderId:'97297204714',appId:'1:97297204714:web:805379e7101b1a5bf41e93'});
    if(checked.issue)throw new Error('VITE_STUDIO_FIREBASE_CONFIG: '+checked.issue);
  }
  return {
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
};
});
