// dashboard/src/firebase.js
import { initializeApp } from "firebase/app";
import { getFirestore, initializeFirestore } from "firebase/firestore";
import { getAuth, signInAnonymously, connectAuthEmulator } from "firebase/auth";
import { getStorage } from "firebase/storage";

const firebaseConfig = {
  apiKey: "AIzaSyDHkv77FfASpHnPh9MIBSmxRv-pHdu0mQQ",
  authDomain: "chatbot-viproomer.firebaseapp.com",
  projectId: "chatbot-viproomer",
  storageBucket: "chatbot-viproomer.firebasestorage.app",
  messagingSenderId: "97297204714",
  appId: "1:97297204714:web:805379e7101b1a5bf41e93",
  measurementId: "G-RB2P991267",
};

export const isolatedPreview = import.meta.env.VITE_STUDIO_PREVIEW === 'isolated';
const app = initializeApp(isolatedPreview ? {apiKey:'preview',projectId:'demo-agent-studio',authDomain:location.hostname,storageBucket:'demo-agent-studio.appspot.com',appId:'demo-agent-studio'} : firebaseConfig);
export const db = isolatedPreview ? initializeFirestore(app,{host:location.host,ssl:location.protocol==='https:',experimentalForceLongPolling:true}) : getFirestore(app);
export const storage = getStorage(app);

// Autenticación anónima
export const auth = getAuth(app);
if (isolatedPreview) connectAuthEmulator(auth,`${location.origin}/__auth`,{disableWarnings:true});
export const authReady = signInAnonymously(auth)
  .then((credential) => {
    console.log("🟢 Login anónimo exitoso");
    return credential.user;
  })
  .catch((error) => {
    console.error("❌ Error en login anónimo:", error.code, error.message);
    throw error;
  });
