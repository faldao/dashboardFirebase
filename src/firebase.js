// dashboard/src/firebase.js
import { initializeApp } from "firebase/app";
import { getFirestore, initializeFirestore } from "firebase/firestore";
import { getAuth, signInAnonymously, connectAuthEmulator } from "firebase/auth";
import { getStorage } from "firebase/storage";
import { firebaseClientEnvironment } from '../lib/studio/firebase-client-environment.mjs';

const firebaseConfig = {
  apiKey: "AIzaSyDHkv77FfASpHnPh9MIBSmxRv-pHdu0mQQ",
  authDomain: "chatbot-viproomer.firebaseapp.com",
  projectId: "chatbot-viproomer",
  storageBucket: "chatbot-viproomer.firebasestorage.app",
  messagingSenderId: "97297204714",
  appId: "1:97297204714:web:805379e7101b1a5bf41e93",
  measurementId: "G-RB2P991267",
};

export const isolatedPreview = ['isolated','sandbox'].includes(import.meta.env.VITE_STUDIO_PREVIEW);
export const firebaseEnvironment = firebaseClientEnvironment({VITE_STUDIO_PREVIEW:import.meta.env.VITE_STUDIO_PREVIEW,VITE_STUDIO_FIREBASE_CONFIG:import.meta.env.VITE_STUDIO_FIREBASE_CONFIG,VITE_STUDIO_USE_EXISTING_AUTH:import.meta.env.VITE_STUDIO_USE_EXISTING_AUTH}, firebaseConfig);
export const firebaseEnvironmentIssue = firebaseEnvironment.issue;
const app = initializeApp(firebaseEnvironment.emulators ? {...firebaseEnvironment.config,authDomain:location.hostname} : firebaseEnvironment.config);
export const db = firebaseEnvironment.emulators ? initializeFirestore(app,{host:location.host,ssl:location.protocol==='https:',experimentalForceLongPolling:true}) : getFirestore(app);
export const storage = getStorage(app);

// Autenticación anónima
export const auth = getAuth(app);
if (firebaseEnvironment.emulators) connectAuthEmulator(auth,`${location.origin}/__auth`,{disableWarnings:true});
export const authReady = signInAnonymously(auth)
  .then((credential) => {
    console.log("🟢 Login anónimo exitoso");
    return credential.user;
  })
  .catch((error) => {
    console.error("❌ Error en login anónimo:", error.code, error.message);
    throw error;
  });
