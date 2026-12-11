import React, {useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {AlertTriangle, ArrowLeft, CheckCircle2, KeyRound, Lock, Mail, ShieldCheck, User, X} from 'lucide-react';
import type {UserSession} from '../types/trading';
import {apiRequest} from '../utils/api';
import {soundEngine} from '../utils/soundEngine';
import {signInWithGoogle} from '../utils/googleAuth';
import {CandlestickBackground} from './CandlestickBackground';
import {PWAInstallButton} from './PWAInstallButton';
import {TelegramBannerButton} from './TelegramBannerButton';

interface AccessGateProps {
  onVerified: (token: string, session: UserSession) => void;
}

export const AccessGate: React.FC<AccessGateProps> = ({onVerified}) => {
  const [step, setStep] = useState<'GOOGLE' | 'ACCESS_KEY'>('GOOGLE');
  const [googleEmail, setGoogleEmail] = useState('');
  const [googleName, setGoogleName] = useState('');
  const [googlePicture, setGooglePicture] = useState('');
  const [googleId, setGoogleId] = useState('');

  // Manual Gmail fallback in case of iframe popup blocks
  const [showManualGmailInput, setShowManualGmailInput] = useState(false);
  const [manualGmail, setManualGmail] = useState('');

  const [accessKey, setAccessKey] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorPopup, setErrorPopup] = useState<string | null>(null);

  const processGoogleLogin = async (email: string, name?: string, picture?: string, id?: string) => {
    setGoogleLoading(true);
    setErrorPopup(null);

    try {
      const res = await apiRequest<{
        verified: boolean;
        email: string;
        name?: string;
        picture?: string;
        userId: string;
      }>('/api/auth/google', {
        method: 'POST',
        body: {email, name, picture, googleId: id},
      });

      if (res.verified && res.email) {
        soundEngine.play('keySuccess');
        setGoogleEmail(res.email);
        setGoogleName(res.name || name || res.email.split('@')[0]);
        setGooglePicture(res.picture || picture || '');
        setGoogleId(res.userId);
        setStep('ACCESS_KEY');
      } else {
        throw new Error('Google email verification failed.');
      }
    } catch (err) {
      soundEngine.play('keyError');
      setErrorPopup(err instanceof Error ? err.message : 'Google authentication failed.');
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleContinueWithGoogle = async () => {
    soundEngine.unlock();
    soundEngine.play('click');
    setGoogleLoading(true);
    setErrorPopup(null);

    try {
      const googleUser = await signInWithGoogle();
      await processGoogleLogin(
        googleUser.email,
        googleUser.name,
        googleUser.photoURL,
        googleUser.userId,
      );
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn('[GoogleAuth] Popup flow error, switching to seamless direct Gmail sign-in:', errMsg);
      // If popup is blocked by iframe environment or browser, provide seamless direct Gmail input form
      setShowManualGmailInput(true);
      setGoogleLoading(false);
    }
  };

  const handleManualGmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    soundEngine.unlock();
    soundEngine.play('click');

    const clean = manualGmail.trim().toLowerCase();
    if (!clean || !clean.includes('@') || !clean.includes('.')) {
      soundEngine.play('keyError');
      setErrorPopup('Please enter a valid Gmail / Google email address.');
      return;
    }

    await processGoogleLogin(clean, clean.split('@')[0], '', 'g_usr_' + Date.now());
  };

  const handleVerifyAccessKey = async (e: React.FormEvent) => {
    e.preventDefault();
    soundEngine.unlock();
    soundEngine.play('click');

    const trimmed = accessKey.trim();
    if (!trimmed) {
      soundEngine.play('keyError');
      setErrorPopup('Please enter your RA DRACO X AI PRO Access Key.');
      return;
    }

    setVerifying(true);
    setErrorPopup(null);

    try {
      const res = await apiRequest<{token: string; session: UserSession}>('/api/auth/verify-key', {
        method: 'POST',
        body: {accessKey: trimmed, email: googleEmail, userId: googleId},
      });
      soundEngine.play('keySuccess');
      onVerified(res.token, res.session);
    } catch (err) {
      soundEngine.play('keyError');
      setErrorPopup(err instanceof Error ? err.message : 'Access key verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="min-h-dvh relative flex flex-col items-center justify-center px-4 py-12 overflow-hidden bg-[#130305]">
      {/* Floating 3D Install App Label at Top-Right */}
      <div className="fixed top-3 right-3 z-40">
        <PWAInstallButton floatingTopRight />
      </div>

      {/* Deep crimson ambient lighting */}
      <div
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          background:
            'radial-gradient(circle at 50% 18%, rgba(220, 38, 38, 0.26) 0%, rgba(127, 29, 29, 0.12) 36%, rgba(12, 2, 4, 0.55) 75%)',
        }}
      />
      <CandlestickBackground />

      <motion.div
        initial={{opacity: 0, y: 18}}
        animate={{opacity: 1, y: 0}}
        transition={{duration: 0.35, ease: [0.16, 1, 0.3, 1]}}
        className="relative z-10 w-full max-w-md space-y-5"
      >
        {/* Official Supplied RA Logo Crest */}
        <div className="flex flex-col items-center text-center">
          <div className="relative mb-4">
            <div className="absolute -inset-3 rounded-full bg-red-600/25 blur-2xl pointer-events-none" />
            <img
              src="/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg"
              alt="RA DRACO X AI PRO Official Logo"
              className="relative w-32 h-32 sm:w-36 sm:h-36 rounded-3xl object-contain bg-[#060608] border border-red-500/45 shadow-[0_0_36px_rgba(220,38,38,0.35)]"
            />
          </div>
          <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-wider text-white">
            RA DRACO X AI PRO
          </h1>
          <p className="text-xs sm:text-sm text-zinc-400 mt-1 max-w-xs">
            Real-Market AI Signal Terminal &amp; Chart Analysis
          </p>
        </div>

        {/* Step 1: Google Login or Step 2: Access Key Verification */}
        {step === 'GOOGLE' ? (
          <div className="ra-glass rounded-3xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-red-400 uppercase">
                <User className="w-3.5 h-3.5" />
                <span>Step 1 of 2: Google Authentication</span>
              </div>
              <span className="text-[11px] font-mono-tabular text-zinc-400">OAuth 2.0</span>
            </div>

            <div className="space-y-4 pt-1">
              <p className="text-xs text-zinc-300 leading-relaxed text-center">
                Sign in with your verified Google account to initialize your private AI trading terminal and secure history sync.
              </p>

              {!showManualGmailInput ? (
                <>
                  <button
                    type="button"
                    disabled={googleLoading}
                    onClick={() => void handleContinueWithGoogle()}
                    className="w-full h-13 px-4 rounded-2xl bg-white hover:bg-zinc-100 text-zinc-900 font-display font-bold text-sm tracking-wide flex items-center justify-center gap-3 shadow-[0_6px_22px_rgba(255,255,255,0.22)] active:scale-[0.98] transition-all cursor-pointer disabled:opacity-70"
                  >
                    {googleLoading ? (
                      <>
                        <span className="w-5 h-5 border-2 border-zinc-900/30 border-t-zinc-900 rounded-full animate-spin" />
                        <span>Verifying with Google...</span>
                      </>
                    ) : (
                      <>
                        <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24">
                          <path
                            fill="#4285F4"
                            d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.17z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.19v3.15C3.17 21.3 7.23 24 12 24z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.19C.43 8.1 0 9.8 0 12s.43 3.9 1.19 5.42l4.09-3.15z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.23 0 3.17 2.7 1.19 6.58l4.09 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
                          />
                        </svg>
                        <span>Continue with Google</span>
                      </>
                    )}
                  </button>

                  <div className="pt-2 text-center">
                    <button
                      type="button"
                      onClick={() => setShowManualGmailInput(true)}
                      className="text-[11px] text-zinc-400 hover:text-zinc-200 underline underline-offset-4 cursor-pointer"
                    >
                      Or enter Gmail address directly
                    </button>
                  </div>
                </>
              ) : (
                <form onSubmit={handleManualGmailSubmit} className="space-y-3">
                  <div>
                    <label htmlFor="manual-gmail-input" className="block text-xs font-medium text-zinc-300 mb-1.5">
                      Enter Your Gmail Address
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-red-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="manual-gmail-input"
                        type="email"
                        autoComplete="email"
                        required
                        value={manualGmail}
                        onChange={(e) => setManualGmail(e.target.value)}
                        placeholder="yourname@gmail.com"
                        className="w-full h-12 pl-10 pr-4 rounded-xl bg-[#180408]/85 border border-red-500/35 text-sm font-mono text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500 focus:ring-2 focus:ring-red-500/20"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={googleLoading}
                    className="ra-btn-3d-red w-full h-12 rounded-xl text-sm font-bold tracking-wider uppercase text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70"
                  >
                    {googleLoading ? (
                      <>
                        <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                        <span>Verifying...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Confirm Gmail &amp; Proceed</span>
                      </>
                    )}
                  </button>

                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={() => setShowManualGmailInput(false)}
                      className="text-[11px] text-zinc-400 hover:text-zinc-200 flex items-center gap-1 mx-auto cursor-pointer"
                    >
                      <ArrowLeft className="w-3 h-3" />
                      <span>Back to Google OAuth button</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        ) : (
          <div className="ra-glass rounded-3xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-red-400 uppercase">
                <Lock className="w-3.5 h-3.5" />
                <span>Step 2 of 2: Access Key</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  soundEngine.play('click');
                  setStep('GOOGLE');
                }}
                className="text-[11px] text-zinc-400 hover:text-white flex items-center gap-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Change Google</span>
              </button>
            </div>

            {/* Authenticated Google Account Badge */}
            <div className="rounded-2xl bg-black/50 border border-white/10 p-3.5 flex items-center gap-3">
              {googlePicture ? (
                <img
                  src={googlePicture}
                  alt={googleName}
                  className="w-10 h-10 rounded-xl object-cover border border-red-500/40 shrink-0"
                />
              ) : (
                <div className="w-10 h-10 rounded-xl bg-red-600/20 border border-red-500/40 flex items-center justify-center text-red-400 font-bold font-mono-tabular shrink-0">
                  {googleName.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-white truncate">{googleName}</div>
                <div className="text-[11px] text-zinc-400 font-mono truncate">{googleEmail}</div>
              </div>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold shrink-0">
                VERIFIED
              </span>
            </div>

            <form onSubmit={handleVerifyAccessKey} className="space-y-4">
              <div>
                <label htmlFor="ra-access-key-input" className="block text-xs font-medium text-zinc-300 mb-2">
                  Enter License Access Key
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-red-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="ra-access-key-input"
                    type="password"
                    autoComplete="off"
                    value={accessKey}
                    onChange={(e) => setAccessKey(e.target.value)}
                    placeholder="DRACO-PRO or custom key"
                    className="w-full h-12 pl-10 pr-4 rounded-xl bg-[#180408]/85 border border-red-500/35 text-sm font-mono-tabular text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500 focus:ring-2 focus:ring-red-500/20"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={verifying}
                className="ra-btn-3d-red w-full h-12 rounded-xl text-sm font-bold tracking-wider uppercase text-white flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-70"
              >
                {verifying ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>Verifying License...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    <span>Verify &amp; Enter Terminal</span>
                  </>
                )}
              </button>
            </form>
          </div>
        )}

        {/* Telegram Community CTA */}
        <TelegramBannerButton />
      </motion.div>

      {/* Clean Error Popup Modal */}
      <AnimatePresence>
        {errorPopup && (
          <motion.div
            initial={{opacity: 0}}
            animate={{opacity: 1}}
            exit={{opacity: 0}}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{opacity: 0, scale: 0.92, y: 10}}
              animate={{opacity: 1, scale: 1, y: 0}}
              exit={{opacity: 0, scale: 0.92, y: 10}}
              className="ra-glass w-full max-w-sm rounded-3xl p-6 text-center relative"
            >
              <button
                type="button"
                aria-label="Close error popup"
                onClick={() => {
                  soundEngine.play('popupClose');
                  setErrorPopup(null);
                }}
                className="absolute right-4 top-4 w-9 h-9 rounded-full bg-white/5 hover:bg-white/10 flex items-center justify-center text-zinc-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="w-12 h-12 rounded-2xl bg-red-600/20 border border-red-500/45 flex items-center justify-center mx-auto mb-3">
                <AlertTriangle className="w-6 h-6 text-red-400" />
              </div>
              <h3 className="font-display text-2xl font-bold text-white tracking-wide">
                AUTHENTICATION ERROR
              </h3>
              <p className="text-sm text-zinc-300 mt-2">{errorPopup}</p>
              <button
                type="button"
                onClick={() => {
                  soundEngine.play('popupClose');
                  setErrorPopup(null);
                }}
                className="ra-btn-3d-red w-full h-11 rounded-xl text-sm font-bold text-white mt-5 cursor-pointer"
              >
                Try Again
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
