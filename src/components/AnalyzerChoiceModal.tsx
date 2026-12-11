import React from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {Activity, CandlestickChart as ChartIcon, X} from 'lucide-react';
import {soundEngine} from '../utils/soundEngine';

interface AnalyzerChoiceModalProps {
  open: boolean;
  onClose: () => void;
  onOpenRealAnalyzer: () => void;
}

export const AnalyzerChoiceModal: React.FC<AnalyzerChoiceModalProps> = ({
  open,
  onClose,
  onOpenRealAnalyzer,
}) => {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{opacity: 0}}
          animate={{opacity: 1}}
          exit={{opacity: 0}}
          transition={{duration: 0.18}}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4"
        >
          <motion.div
            initial={{opacity: 0, scale: 0.94, y: 12}}
            animate={{opacity: 1, scale: 1, y: 0}}
            exit={{opacity: 0, scale: 0.94, y: 12}}
            transition={{duration: 0.2, ease: [0.16, 1, 0.3, 1]}}
            className="ra-glass w-full max-w-sm rounded-3xl p-6 relative text-center"
          >
            <button
              type="button"
              aria-label="Close analyzer selection"
              onClick={() => {
                soundEngine.play('popupClose');
                onClose();
              }}
              className="absolute right-4 top-4 w-10 h-10 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <p className="text-xs font-semibold tracking-[0.22em] text-zinc-400 uppercase mb-6">
              CHOOSE ANALYZER
            </p>

            {/* Real Chart Analyzer Option Card */}
            <div className="rounded-2xl bg-black/55 border border-red-500/40 p-4 mb-6 shadow-[0_0_24px_rgba(220,38,38,0.16)] flex items-center gap-4 text-left">
              <div className="w-12 h-12 rounded-2xl ra-btn-3d-red flex items-center justify-center shrink-0">
                <Activity className="w-6 h-6 text-white" />
              </div>
              <div>
                <h3 className="font-display text-2xl font-bold tracking-wide text-white leading-tight">
                  Real Chart Analyzer
                </h3>
                <p className="text-xs text-zinc-400 mt-0.5">
                  QUANTEX LIVE &amp; Twelve Data OHLC Scan
                </p>
              </div>
            </div>

            <p className="text-xs text-zinc-400 mb-5">Analyze live real market charts</p>

            <button
              type="button"
              onClick={() => {
                soundEngine.play('click');
                onClose();
                onOpenRealAnalyzer();
              }}
              className="ra-btn-3d-red w-full h-12 rounded-xl flex items-center justify-center gap-2.5 text-sm font-bold tracking-wide text-white cursor-pointer"
            >
              <ChartIcon className="w-4 h-4 shrink-0" />
              <span>Open Real Chart Analyzer</span>
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
