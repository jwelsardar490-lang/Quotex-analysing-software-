import React from 'react';
import {ExternalLink} from 'lucide-react';
import {soundEngine} from '../utils/soundEngine';

const TELEGRAM_COMMUNITY_URL = 'https://t.me/+UzwrGQMiUl5hYzc1';

interface TelegramBannerButtonProps {
  compact?: boolean;
}

export const TelegramBannerButton: React.FC<TelegramBannerButtonProps> = ({compact = false}) => {
  return (
    <a
      href={TELEGRAM_COMMUNITY_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => soundEngine.play('click')}
      className={`ra-btn-telegram group relative flex items-center justify-between gap-3 rounded-2xl text-white overflow-hidden cursor-pointer ${
        compact ? 'px-4 py-2.5 min-h-[44px]' : 'px-4 py-3.5 min-h-[52px]'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-9 h-9 rounded-xl bg-sky-500/25 border border-sky-300/40 flex items-center justify-center shrink-0 shadow-[0_0_14px_rgba(56,189,248,0.45)]">
          <svg
            viewBox="0 0 24 24"
            className="w-5 h-5 text-white fill-current -translate-x-0.5"
            aria-hidden="true"
          >
            <path d="M21.9 3.6a1.4 1.4 0 0 0-1.5-.2L2.7 10.6a1.2 1.2 0 0 0 .1 2.2l4.4 1.5 1.7 5.2a1.1 1.1 0 0 0 1.8.4l2.7-2.6 4.4 3.2a1.3 1.3 0 0 0 2-.8l2.5-14.6a1.4 1.4 0 0 0-.4-1.5Zm-4.3 4.1-7.8 6.9-.4 3.4-1.2-3.8 9.4-6.5Z" />
          </svg>
        </div>
        <div className="min-w-0">
          <span className="block font-display text-base sm:text-lg font-bold tracking-wider leading-tight truncate">
            JOIN OUR TELEGRAM COMMUNITY
          </span>
          {!compact && (
            <span className="block text-[11px] text-sky-100/85 truncate">
              Official RA Trading VIP Alerts &amp; Market Updates
            </span>
          )}
        </div>
      </div>
      <ExternalLink className="w-4 h-4 text-sky-200 group-hover:translate-x-0.5 transition-transform shrink-0" />
    </a>
  );
};
