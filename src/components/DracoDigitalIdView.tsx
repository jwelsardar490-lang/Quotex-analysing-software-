import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  RefreshCw,
  RotateCw,
  Share2,
  ShieldCheck,
  ShieldAlert,
} from 'lucide-react';
import type {DigitalIdCardData} from '../../shared/experienceTypes';
import {apiRequest} from '../utils/api';
import {downloadDigitalIdPdf, downloadDigitalIdPng} from '../utils/digitalIdExport';
import {getInitials} from './ProfileModal';

interface DracoDigitalIdViewProps {
  token: string;
  reducedMotion: boolean;
  onPreviewVerification: (verifyToken: string) => void;
}

const LOGO_SRC = '/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg';

function formatDisplayDate(iso: string | null): string {
  if (!iso) return 'Not recorded';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Not recorded';
  return new Date(ms).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
}

function statusBadgeStyle(status: DigitalIdCardData['status']): string {
  if (status === 'ACTIVE') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-400/45 shadow-[0_0_16px_rgba(16,185,129,0.24)]';
  }
  if (status === 'EXPIRED') {
    return 'bg-amber-500/15 text-amber-300 border-amber-400/45';
  }
  return 'bg-red-500/18 text-red-300 border-red-400/50';
}

export const DracoDigitalIdView: React.FC<DracoDigitalIdViewProps> = ({
  token,
  reducedMotion,
  onPreviewVerification,
}) => {
  const [card, setCard] = useState<DigitalIdCardData | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'png' | 'pdf' | 'share' | 'rotate' | null>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [tilt, setTilt] = useState({rx: 0, ry: 0});
  const cardRef = useRef<HTMLDivElement | null>(null);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const loadCard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{card: DigitalIdCardData}>('/api/digital-id', {token});
      setCard(res.card);
      setAvatarFailed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your Digital ID.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadCard();
  }, [loadCard]);

  const verificationUrl = useMemo(() => {
    if (!card || typeof window === 'undefined') return '';
    return `${window.location.origin}${card.verificationPath}`;
  }, [card]);

  useEffect(() => {
    if (!verificationUrl) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(verificationUrl, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 320,
      color: {
        dark: '#090204',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [verificationUrl]);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (reducedMotion || e.pointerType !== 'mouse' || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width - 0.5;
    const py = (e.clientY - rect.top) / rect.height - 0.5;
    setTilt({rx: Number((-py * 8).toFixed(2)), ry: Number((px * 9).toFixed(2))});
  };

  const resetTilt = () => setTilt({rx: 0, ry: 0});

  const handleCopyMemberId = async () => {
    if (!card) return;
    try {
      await navigator.clipboard.writeText(card.memberId);
      setCopiedId(true);
      showNotice(`Copied ${card.memberId}`);
      window.setTimeout(() => setCopiedId(false), 2000);
    } catch {
      showNotice('Copy failed — please copy your Member ID manually.');
    }
  };

  const handleDownloadPng = async () => {
    if (!card || !qrDataUrl) return;
    setBusyAction('png');
    try {
      await downloadDigitalIdPng(card, qrDataUrl);
      showNotice('Digital ID downloaded as PNG.');
    } catch {
      showNotice('Could not generate PNG file.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadPdf = async () => {
    if (!card || !qrDataUrl) return;
    setBusyAction('pdf');
    try {
      await downloadDigitalIdPdf(card, qrDataUrl);
      showNotice('Digital ID downloaded as PDF.');
    } catch {
      showNotice('Could not generate PDF file.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleShare = async () => {
    if (!card || !verificationUrl) return;
    setBusyAction('share');
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: `RA DRACO Digital ID — ${card.memberId}`,
          text: `Verify RA DRACO X AI PRO membership for ${card.displayName} (${card.memberId}).`,
          url: verificationUrl,
        });
        showNotice('Verification link shared.');
      } else {
        await navigator.clipboard.writeText(verificationUrl);
        showNotice('Public verification URL copied to clipboard.');
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        try {
          await navigator.clipboard.writeText(verificationUrl);
          showNotice('Public verification URL copied to clipboard.');
        } catch {
          showNotice('Sharing is unavailable on this browser.');
        }
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRotateToken = async () => {
    setBusyAction('rotate');
    try {
      const res = await apiRequest<{card: DigitalIdCardData}>('/api/digital-id/rotate-token', {
        method: 'POST',
        token,
      });
      setCard(res.card);
      showNotice('QR verification token rotated. Previous QR links are now invalid.');
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Unable to rotate verification token.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section className="space-y-5 pb-8">
      <div className="ra-glass rounded-3xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-red-600/20 border border-red-500/45 flex items-center justify-center text-red-300 shadow-[0_0_20px_rgba(239,68,68,0.28)] shrink-0">
            <CreditCard className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-red-400">
              DRACO EXPERIENCE
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-wide text-white mt-0.5">
              DRACO DIGITAL ID
            </h1>
            <p className="text-xs sm:text-sm text-zinc-400 mt-1">
              Your private cryptographic member card synced live with backend account status and tokenized QR verification.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadCard()}
          disabled={loading}
          className="ra-btn-3d-dark self-start sm:self-center px-3.5 py-2.5 rounded-xl text-xs font-semibold text-zinc-200 flex items-center gap-2 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Status
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className="rounded-2xl bg-red-500/14 border border-red-400/40 px-4 py-2.5 text-xs sm:text-sm text-red-100 flex items-center gap-2"
        >
          <ShieldCheck className="w-4 h-4 text-red-300 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {loading && !card ? (
        <div className="ra-glass rounded-3xl p-10 text-center text-sm text-zinc-400">
          Issuing live member credentials...
        </div>
      ) : error || !card ? (
        <div className="ra-glass rounded-3xl p-8 text-center space-y-3">
          <ShieldAlert className="w-8 h-8 text-red-400 mx-auto" />
          <p className="text-sm text-red-200">{error || 'Digital ID unavailable.'}</p>
          <button
            type="button"
            onClick={() => void loadCard()}
            className="ra-btn-3d-red px-4 py-2 rounded-xl text-xs font-bold text-white cursor-pointer"
          >
            Try Again
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Interactive 3D Flip Card */}
          <div className="xl:col-span-8 flex flex-col items-center">
            <div
              ref={cardRef}
              onPointerMove={handlePointerMove}
              onPointerLeave={resetTilt}
              className="w-full max-w-[660px] [perspective:1400px]"
            >
              <div
                onClick={() => setFlipped((f) => !f)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setFlipped((f) => !f);
                  }
                }}
                aria-label={flipped ? 'Show front of Digital ID card' : 'Show back of Digital ID card with QR code'}
                style={{
                  transform: `rotateX(${tilt.rx}deg) rotateY(${flipped ? 180 + tilt.ry : tilt.ry}deg)`,
                  transformStyle: 'preserve-3d',
                  transition: reducedMotion ? 'none' : 'transform 560ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
                className="relative w-full min-h-[390px] sm:min-h-[405px] cursor-pointer select-none"
              >
                {/* FRONT FACE */}
                <div
                  style={{backfaceVisibility: 'hidden'}}
                  className="ra-id-neon-frame absolute inset-0 rounded-[28px] p-[1.5px]"
                >
                  <div className="relative h-full w-full rounded-[26.5px] bg-gradient-to-br from-[#20050c] via-[#0e0205] to-[#1a0409] p-5 sm:p-7 flex flex-col justify-between overflow-hidden">
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-20 -right-20 w-64 h-64 rounded-full bg-red-600/22 blur-3xl"
                    />
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -bottom-24 -left-16 w-60 h-60 rounded-full bg-red-900/28 blur-3xl"
                    />

                    {/* Card Top Brand Row */}
                    <div className="relative z-10 flex items-center justify-between gap-3 border-b border-red-500/22 pb-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <img
                          src={LOGO_SRC}
                          alt="RA DRACO X AI PRO"
                          className="w-10 h-10 rounded-xl object-contain bg-[#060608] border border-red-500/50 shrink-0"
                        />
                        <div className="min-w-0">
                          <p className="font-display text-lg sm:text-xl font-extrabold tracking-[0.09em] text-white leading-none truncate">
                            RA DRACO <span className="text-red-500">X AI</span> PRO
                          </p>
                          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-red-300/85 mt-1 truncate">
                            Verified Digital Identity
                          </p>
                        </div>
                      </div>
                      <span
                        className={`px-3 py-1 rounded-full text-[11px] font-mono-tabular font-bold tracking-wider border shrink-0 ${statusBadgeStyle(card.status)}`}
                      >
                        {card.status}
                      </span>
                    </div>

                    {/* Member Identity Row */}
                    <div className="relative z-10 flex items-center gap-4 sm:gap-5 py-4">
                      <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full p-[2px] bg-gradient-to-br from-red-300 via-red-600 to-red-950 shadow-[0_0_22px_rgba(239,68,68,0.45)] shrink-0">
                        <div className="w-full h-full rounded-full overflow-hidden bg-[#1a050b] flex items-center justify-center">
                          {card.avatar && !avatarFailed ? (
                            <img
                              src={card.avatar}
                              alt={card.displayName}
                              referrerPolicy="no-referrer"
                              onError={() => setAvatarFailed(true)}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span className="font-display text-2xl font-extrabold text-red-100">
                              {getInitials(card.displayName)}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-[10px] uppercase tracking-[0.16em] text-zinc-400">
                          Authenticated Holder
                        </p>
                        <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-white tracking-wide leading-tight truncate">
                          {card.displayName}
                        </h2>
                        <p className="text-xs sm:text-sm font-semibold text-red-300 truncate mt-0.5">
                          {card.membershipLevel}
                        </p>
                        <p className="text-[11px] sm:text-xs font-mono-tabular text-zinc-400 truncate mt-1">
                          {card.email || 'Terminal Key Account'}
                        </p>
                      </div>
                      {qrDataUrl && (
                        <div className="hidden sm:flex flex-col items-center bg-white p-1.5 rounded-xl border border-red-400/50 shadow-[0_0_18px_rgba(239,68,68,0.28)] shrink-0">
                          <img src={qrDataUrl} alt="Member verification QR code" className="w-20 h-20 block" />
                        </div>
                      )}
                    </div>

                    {/* Metadata Footer Grid */}
                    <div className="relative z-10 grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-2">
                      <div className="col-span-2 sm:col-span-1 rounded-2xl bg-white/[0.04] border border-red-500/35 px-3 py-2.5">
                        <p className="text-[9.5px] uppercase tracking-[0.15em] text-zinc-400">Member ID</p>
                        <p className="font-mono-tabular text-sm font-bold text-red-100 tracking-wide mt-0.5">
                          {card.memberId}
                        </p>
                      </div>
                      <div className="rounded-2xl bg-white/[0.03] border border-white/10 px-3 py-2.5">
                        <p className="text-[9.5px] uppercase tracking-[0.15em] text-zinc-400">Registered</p>
                        <p className="text-xs sm:text-sm font-semibold text-zinc-100 mt-0.5">
                          {formatDisplayDate(card.registeredAt)}
                        </p>
                      </div>
                      <div className="rounded-2xl bg-white/[0.03] border border-white/10 px-3 py-2.5">
                        <p className="text-[9.5px] uppercase tracking-[0.15em] text-zinc-400">Access Valid</p>
                        <p className="text-xs sm:text-sm font-semibold text-zinc-100 mt-0.5">
                          {card.expiresAt ? formatDisplayDate(card.expiresAt) : 'Active Term'}
                        </p>
                      </div>
                    </div>

                    <div className="relative z-10 flex items-center justify-between text-[10px] font-mono-tabular text-zinc-400/90 pt-3">
                      <span>TAP CARD TO FLIP FOR FULL QR</span>
                      <span>REGISTRY v1</span>
                    </div>
                  </div>
                </div>

                {/* BACK FACE */}
                <div
                  style={{backfaceVisibility: 'hidden', transform: 'rotateY(180deg)'}}
                  className="ra-id-neon-frame absolute inset-0 rounded-[28px] p-[1.5px]"
                >
                  <div className="relative h-full w-full rounded-[26.5px] bg-gradient-to-br from-[#180409] via-[#0a0104] to-[#1f060c] p-5 sm:p-7 flex flex-col items-center justify-between text-center overflow-hidden">
                    <div className="w-full flex items-center justify-between text-[10px] font-mono-tabular uppercase tracking-[0.16em] text-zinc-400">
                      <span>Public Verification Pass</span>
                      <span className="text-red-300 font-bold">{card.memberId}</span>
                    </div>

                    <div className="flex flex-col items-center gap-3 my-2">
                      <div className="bg-white p-3 rounded-2xl border-2 border-red-500/60 shadow-[0_0_32px_rgba(239,68,68,0.35)]">
                        {qrDataUrl ? (
                          <img src={qrDataUrl} alt="Scannable member verification QR code" className="w-44 h-44 sm:w-48 sm:h-48 block" />
                        ) : (
                          <div className="w-44 h-44 flex items-center justify-center text-xs text-zinc-600">
                            Generating QR...
                          </div>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-red-200 tracking-wide">
                        Scan with any camera to verify membership status
                      </p>
                      <p className="text-[11px] text-zinc-400 max-w-sm">
                        Encodes only a revocable public verification token. Private email, access keys, and credentials are never stored inside the QR code.
                      </p>
                    </div>

                    <div className="w-full flex items-center justify-between text-[10px] font-mono-tabular text-zinc-500 border-t border-white/10 pt-3">
                      <span>ISSUED {formatDisplayDate(card.issuedAt).toUpperCase()}</span>
                      <span>TAP TO FLIP FRONT</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Controls & Security Panel */}
          <div className="xl:col-span-4 space-y-4">
            <div className="ra-glass rounded-3xl p-5 space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-[0.16em] text-zinc-300 mb-3">
                Card Actions
              </h3>

              <button
                type="button"
                onClick={handleCopyMemberId}
                className="ra-btn-3d-red w-full py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold text-white flex items-center justify-center gap-2 cursor-pointer"
              >
                {copiedId ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copiedId ? 'Member ID Copied' : `Copy ${card.memberId}`}
              </button>

              <button
                type="button"
                onClick={() => setFlipped((f) => !f)}
                className="ra-btn-3d-dark w-full py-2.5 px-4 rounded-xl text-xs font-semibold text-zinc-100 flex items-center justify-center gap-2 cursor-pointer"
              >
                <RotateCw className="w-4 h-4 text-red-400" />
                {flipped ? 'View Card Front' : 'Flip to QR Pass'}
              </button>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => void handleDownloadPng()}
                  disabled={!qrDataUrl || busyAction !== null}
                  className="ra-btn-3d-dark py-2.5 px-3 rounded-xl text-xs font-semibold text-zinc-100 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5 text-red-400" />
                  {busyAction === 'png' ? 'Saving...' : 'PNG'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadPdf()}
                  disabled={!qrDataUrl || busyAction !== null}
                  className="ra-btn-3d-dark py-2.5 px-3 rounded-xl text-xs font-semibold text-zinc-100 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <FileText className="w-3.5 h-3.5 text-red-400" />
                  {busyAction === 'pdf' ? 'Saving...' : 'PDF'}
                </button>
              </div>

              <button
                type="button"
                onClick={() => void handleShare()}
                disabled={busyAction !== null}
                className="ra-btn-3d-dark w-full py-2.5 px-4 rounded-xl text-xs font-semibold text-zinc-100 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Share2 className="w-4 h-4 text-red-400" />
                Share Verification Link
              </button>

              <button
                type="button"
                onClick={() => onPreviewVerification(card.verificationToken)}
                className="ra-btn-3d-dark w-full py-2.5 px-4 rounded-xl text-xs font-semibold text-zinc-200 flex items-center justify-center gap-2 cursor-pointer"
              >
                <ExternalLink className="w-4 h-4 text-red-400" />
                Preview Public Verification
              </button>
            </div>

            <div className="ra-glass-subtle rounded-3xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-red-300">
                <ShieldCheck className="w-4 h-4" />
                QR Token Security
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Public verification reveals only your Member ID, display name, membership tier, live account status, and registration date. Your email and access credentials stay strictly private.
              </p>
              <button
                type="button"
                onClick={() => void handleRotateToken()}
                disabled={busyAction !== null}
                className="w-full py-2 px-3 rounded-xl text-xs font-semibold text-red-200 bg-red-500/12 hover:bg-red-500/20 border border-red-500/35 transition-colors cursor-pointer disabled:opacity-50"
              >
                {busyAction === 'rotate' ? 'Rotating Token...' : 'Rotate QR Verification Token'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
