// The Firebase project used for cloud sync.
//
// The web app's config (Firebase console > Project settings > General > Your
// apps > SDK setup and configuration > Config). Set it to null and the app
// works on the device only and shows sync as not set up.
//
// These values are public identifiers, not secrets: they only say which
// project to talk to. What protects the data is firestore.rules (each user
// reads and writes only their own) and the list of authorised domains in the
// Firebase console.

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

const config: FirebaseWebConfig | null = {
  apiKey: 'AIzaSyB34_V___Ffb3nkXC08XadW4cAso5jtQ5s',
  authDomain: 'connect4-repertoire.firebaseapp.com',
  projectId: 'connect4-repertoire',
  storageBucket: 'connect4-repertoire.firebasestorage.app',
  messagingSenderId: '608081601446',
  appId: '1:608081601446:web:cda0e13ec494dd8af8a567',
};

// For local testing against the Firebase emulators only (see README):
// `npm run dev:emulator` sets this and no real project is contacted.
export const useEmulator = import.meta.env.VITE_FIREBASE_EMULATOR === '1';

export const firebaseConfig: FirebaseWebConfig | null = useEmulator
  ? { apiKey: 'demo', authDomain: 'demo-c4r.firebaseapp.com', projectId: 'demo-c4r', appId: 'demo' }
  : config;
