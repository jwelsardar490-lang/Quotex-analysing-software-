import React, {useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {CheckCircle2, Download, Share, Smartphone, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {soundEngine} from '../utils/soundEngine';

interface PWAInstallButtonProps {
  compact?: boolean;
  floatingTopRight?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  floatingTopRight = false,
}) => {
  const {isInstallable, isInstalled, isIOS, isAndroid, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  const handleInstallClick = async () => {
    soundEngine.play('click');
    if (isInstalled) return;
    if (isInstallable) {
      const outcome = await install();
      if (outcome === 'accepted') {
        soundEngine.play('keySuccess');
      }
      return;
    }
    soundEngine.play('popupOpen');
    setShowGuide(true);
  };

  const guideModal = (
    <AnimatePresence>
      {showGuide && (
        <motion.div
          initial={{opacity: 0}}
          animate={{opacity: 1}}
          exit={{opacity: 0}}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
        >
          <motion.div
            initial={{opacity: 0, scale: 0.94, y: 12}}
            animate={{opacity: 1, scale: 1, y: 0}}
            exit={{opacity: 0, scale: 0.94, y: 12}}
            className="ra-glass w-full max-w-sm rounded-3xl p-6 relative"
          >
            <button
              type="button"
              aria-label="Close install guide"
              onClick={() => {
                soundEngine.play('popupClose');
                setShowGuide(false);
              }}
              className="absolute right-4 top-4 w-10 h-10 rounded-full bg-white/5 hover:bg-white/10 flex items-center justify-center text-zinc-300 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <img
                src="/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg"
                alt="RA DRACO X AI PRO"
                className="w-11 h-11 rounded-xl object-contain bg-[#060608] border border-red-500/45 shrink-0"
              />
              <div>
                <h3 className="font-display text-xl font-bold tracking-wide text-white leading-tight">
                  INSTALL RA DRACO X AI PRO
                </h3>
                <p className="text-xs text-zinc-400">Add to Home Screen Instructions</p>
              </div>
            </div>

            {isIOS ? (
              <ol className="space-y-2.5 text-sm text-zinc-300">
                <li className="flex items-start gap-2.5">
                  <span className="font-mono-tabular text-red-400 font-semibold">1.</span>
                  <span>
                    Tap the <Share className="inline w-4 h-4 text-sky-400 mx-0.5" /> <strong>Share</strong> button in
                    Safari&apos;s toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono-tabular text-red-400 font-semibold">2.</span>
                  <span>
                    Scroll down and select <strong>Add to Home Screen</strong>.
                  </span>
                </li>
              </ol>
            ) : isAndroid ? (
              <ol className="space-y-2.5 text-sm text-zinc-300">
                <li className="flex items-start gap-2.5">
                  <span className="font-mono-tabular text-red-400 font-semibold">1.</span>
                  <span>
                    Open your Android browser menu (<strong>⋮</strong> at top-right).
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono-tabular text-red-400 font-semibold">2.</span>
                  <span>
                    Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                  </span>
                </li>
              </ol>
            ) : (
              <div className="space-y-2 text-sm text-zinc-300">
                <p className="flex items-start gap-2">
                  <Smartphone className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span>
                    Use Chrome or Edge&apos;s address-bar install icon, or open this page in Android Chrome to install as a standalone app.
                  </span>
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                soundEngine.play('popupClose');
                setShowGuide(false);
              }}
              className="ra-btn-3d-red w-full mt-5 py-2.5 rounded-xl text-sm font-bold text-white cursor-pointer"
            >
              Got It
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (floatingTopRight) {
    if (isInstalled) {
      return (
        <div
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0e1512]/90 backdrop-blur-xl border border-emerald-500/45 shadow-[0_6px_18px_rgba(16,185,129,0.22),inset_0_1px_0_rgba(255,255,255,0.16)] text-[11px] font-display font-bold tracking-wider text-emerald-300 whitespace-nowrap shrink-0"
          style={{textShadow: '0 2px 6px rgba(0,0,0,0.85)'}}
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>APP INSTALLED</span>
        </div>
      );
    }

    return (
      <>
        <motion.button
          type="button"
          onClick={() => void handleInstallClick()}
          animate={{y: [0, -2.5, 0]}}
          transition={{duration: 3.2, repeat: Infinity, ease: 'easeInOut'}}
          whileTap={{y: 2, scale: 0.96}}
          className="relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-b from-red-600/35 via-[#180a0d]/90 to-[#0b0709]/95 backdrop-blur-xl border border-red-500/55 shadow-[0_4px_0_#3f0808,0_8px_22px_rgba(220,38,38,0.35),inset_0_1px_0_rgba(255,255,255,0.28)] hover:border-red-400 text-xs font-display font-extrabold tracking-wider text-white whitespace-nowrap shrink-0 cursor-pointer"
          style={{
            textShadow: '0 2px 0 rgba(92,12,12,0.95), 0 0 10px rgba(239,68,68,0.55)',
          }}
        >
          <Download className="w-3.5 h-3.5 text-red-400 shrink-0 drop-shadow-[0_0_6px_rgba(248,113,113,0.75)]" />
          <span>INSTALL APP</span>
        </motion.button>
        {guideModal}
      </>
    );
  }

  if (isInstalled) {
    return (
      <div
        className={`inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500/12 border border-emerald-500/40 text-xs font-bold text-emerald-300 whitespace-nowrap shrink-0 ${
          compact ? 'px-3 py-2 min-h-[40px]' : 'w-full px-4 py-3 min-h-[44px]'
        }`}
      >
        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
        <span>APP INSTALLED</span>
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handleInstallClick()}
        className={`ra-btn-3d-dark inline-flex items-center justify-center gap-2 rounded-xl text-xs font-semibold text-zinc-100 whitespace-nowrap shrink-0 cursor-pointer ${
          compact ? 'px-3 py-2 min-h-[40px]' : 'w-full px-4 py-3 min-h-[44px]'
        }`}
      >
        <Download className="w-4 h-4 text-red-400 shrink-0" />
        <span>INSTALL APP</span>
      </button>
      {guideModal}
    </>
  );
};
