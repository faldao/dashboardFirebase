// vite.config.js
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(async ({mode}) => {
  const env=loadEnv(mode,process.cwd(),'VITE_');
  const publicConfig=process.env.VITE_STUDIO_FIREBASE_CONFIG||env.VITE_STUDIO_FIREBASE_CONFIG;
  const sandbox=process.env.DEVELOPMENT_ISOLATED_PREVIEW==='1';
  const useExistingAuth=!sandbox&&(process.env.VITE_STUDIO_USE_EXISTING_AUTH??env.VITE_STUDIO_USE_EXISTING_AUTH)==='1';
  if(publicConfig&&!sandbox) {
    const {firebaseClientEnvironment}=await import('./lib/studio/firebase-client-environment.mjs');
    const checked=firebaseClientEnvironment({VITE_STUDIO_PREVIEW:'isolated',VITE_STUDIO_FIREBASE_CONFIG:publicConfig},{projectId:'chatbot-viproomer',apiKey:'AIzaSyDHkv77FfASpHnPh9MIBSmxRv-pHdu0mQQ',messagingSenderId:'97297204714',appId:'1:97297204714:web:805379e7101b1a5bf41e93'});
    if(checked.issue)throw new Error('VITE_STUDIO_FIREBASE_CONFIG: '+checked.issue);
  }
  return {
  define: {
    ...((sandbox||process.env.VERCEL_ENV==='preview')?{'import.meta.env.VITE_STUDIO_PREVIEW':JSON.stringify(sandbox?'sandbox':'isolated')}:{}),
    'import.meta.env.VITE_STUDIO_USE_EXISTING_AUTH':JSON.stringify(useExistingAuth?'1':'0'),
    ...(sandbox?{'import.meta.env.VITE_STUDIO_FIREBASE_CONFIG':JSON.stringify('')}:{}),
  },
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
