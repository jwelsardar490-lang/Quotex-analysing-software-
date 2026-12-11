import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  signOut,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
export const auth = getAuth(app);

const provider = new GoogleAuthProvider();
provider.addScope('https://www.googleapis.com/auth/userinfo.email');
provider.addScope('https://www.googleapis.com/auth/userinfo.profile');
provider.setCustomParameters({
  prompt: 'select_account',
});

export interface GoogleAuthResult {
  email: string;
  name: string;
  photoURL: string;
  userId: string;
}

export const signInWithGoogle = async (): Promise<GoogleAuthResult> => {
  const result = await signInWithPopup(auth, provider);
  const user: User = result.user;
  const email = (user.email || '').trim().toLowerCase();
  if (!email) {
    throw new Error('No verified email address found on Google account.');
  }

  return {
    email,
    name: user.displayName || email.split('@')[0],
    photoURL: user.photoURL || '',
    userId: user.uid,
  };
};

export const logoutGoogle = async (): Promise<void> => {
  try {
    await signOut(auth);
  } catch (err) {
    console.warn('[GoogleAuth] SignOut error:', err);
  }
};
