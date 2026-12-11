import React, {useEffect, useState} from 'react';
import {ArrowLeft, CheckCircle2, ShieldAlert, ShieldCheck, XCircle} from 'lucide-react';
import type {PublicMemberVerificationData} from '../../shared/experienceTypes';

interface PublicMemberVerifyViewProps {
  verifyToken: string;
  onExit: () => void;
}

const LOGO_SRC = '/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg';

function formatDate(iso: string | null): string {
  if (!iso) return 'Not available';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Not available';
  return new Date(ms).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
}

export const PublicMemberVerifyView: React.FC<PublicMemberVerifyViewProps> = ({verifyToken, onExit}) => {
  const [data, setData] = useState<PublicMemberVerificationData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/public/verify-member/${encodeURIComponent(verifyToken)}`, {cache: 'no-store'})
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as {
          verification?: PublicMemberVerificationData;
          error?: string;
        };
        if (!res.ok || !body.verification) {
          throw new Error(body.error || 'Unable to verify this Digital ID token.');
        }
        if (!cancelled) setData(body.verification);
      })
      .catch((err) => {
        if (!cancelled) {
          setData(null);
          setError(err instanceof Error ? err.message : 'Verification failed.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [verifyToken]);

  const isActive = data?.valid && data.status === 'ACTIVE';

  return (
    <div className="min-h-dvh bg-[#130305] text-zinc-100 flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-lg ra-glass rounded-3xl p-6 sm:p-8 space-y-6">
        <div className="flex items-center gap-3 border-b border-red-500/25 pb-4">
          <img
            src={LOGO_SRC}
            alt="RA DRACO X AI PRO"
            className="w-11 h-11 rounded-xl object-contain bg-[#060608] border border-red-500/50"
          />
          <div>
            <p className="font-display text-xl font-extrabold tracking-wider text-white">
              RA DRACO <span className="text-red-500">X AI</span> PRO
            </p>
            <p className="text-[11px] uppercase tracking-[0.16em] text-zinc-400">
              Public Member Verification
            </p>
          </div>
        </div>

        {loading ? (
          <div className="py-10 text-center text-sm text-zinc-400">
            Checking verification registry...
          </div>
        ) : error || !data ? (
          <div className="py-6 text-center space-y-3">
            <XCircle className="w-12 h-12 text-red-400 mx-auto" />
            <h1 className="font-display text-2xl font-bold text-white">VERIFICATION INVALID</h1>
            <p className="text-xs sm:text-sm text-zinc-400">{error || 'This token could not be verified.'}</p>
          </div>
        ) : (
          <div className="space-y-4">
            <div
              className={`rounded-2xl p-4 border flex items-center gap-3 ${
                isActive
                  ? 'bg-emerald-500/12 border-emerald-400/45 text-emerald-200'
                  : 'bg-amber-500/12 border-amber-400/45 text-amber-200'
              }`}
            >
              {isActive ? (
                <CheckCircle2 className="w-7 h-7 text-emerald-400 shrink-0" />
              ) : (
                <ShieldAlert className="w-7 h-7 text-amber-400 shrink-0" />
              )}
              <div>
                <p className="font-display text-xl font-extrabold tracking-wide leading-none">
                  {isActive ? 'VERIFIED ACTIVE MEMBER' : `MEMBERSHIP ${data.status}`}
                </p>
                <p className="text-[11px] opacity-85 mt-1">
                  Checked live at {new Date(data.verifiedAt).toLocaleString()}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-2xl bg-white/[0.04] border border-red-500/35 p-3.5 sm:col-span-2">
                <p className="text-[10px] uppercase tracking-[0.15em] text-zinc-400">Member Name</p>
                <p className="font-display text-2xl font-extrabold text-white mt-0.5">{data.displayName}</p>
              </div>
              <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-3.5">
                <p className="text-[10px] uppercase tracking-[0.15em] text-zinc-400">Member ID</p>
                <p className="font-mono-tabular text-sm font-bold text-red-200 mt-0.5">{data.memberId}</p>
              </div>
              <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-3.5">
                <p className="text-[10px] uppercase tracking-[0.15em] text-zinc-400">Membership Level</p>
                <p className="text-sm font-semibold text-zinc-100 mt-0.5">{data.membershipLevel}</p>
              </div>
              <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-3.5">
                <p className="text-[10px] uppercase tracking-[0.15em] text-zinc-400">Account Status</p>
                <p className="text-sm font-bold text-zinc-100 mt-0.5">{data.status}</p>
              </div>
              <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-3.5">
                <p className="text-[10px] uppercase tracking-[0.15em] text-zinc-400">Registered</p>
                <p className="text-sm font-semibold text-zinc-100 mt-0.5">{formatDate(data.registeredAt)}</p>
              </div>
            </div>

            <div className="flex items-center gap-2 text-[11px] text-zinc-400 pt-1">
              <ShieldCheck className="w-4 h-4 text-red-400 shrink-0" />
              <span>Only permitted public membership details are shown on this page.</span>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={onExit}
          className="ra-btn-3d-dark w-full py-2.5 px-4 rounded-xl text-xs sm:text-sm font-semibold text-zinc-100 flex items-center justify-center gap-2 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 text-red-400" />
          Return to RA DRACO X AI PRO
        </button>
      </div>
    </div>
  );
};
