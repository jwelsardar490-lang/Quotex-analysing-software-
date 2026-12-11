import React, {useCallback, useEffect, useState} from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Flag,
  MessageSquarePlus,
  Pencil,
  Shield,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AdminClientReview,
  ClientReviewsResponse,
  ClientReviewsSummary,
  PublicClientReview,
  ReviewReportReason,
  ReviewSortMode,
} from '../../shared/experienceTypes';
import {apiRequest} from '../utils/api';
import {getInitials} from './ProfileModal';

interface DracoClientReviewsViewProps {
  token: string;
  userDisplayName: string;
  userAvatar?: string;
}

const SORT_OPTIONS: Array<{id: ReviewSortMode; label: string}> = [
  {id: 'latest', label: 'Latest'},
  {id: 'highest', label: 'Highest Rated'},
  {id: 'lowest', label: 'Lowest Rated'},
];

const REPORT_REASONS: Array<{id: ReviewReportReason; label: string}> = [
  {id: 'SPAM', label: 'Spam or promotion'},
  {id: 'ABUSIVE', label: 'Abusive language'},
  {id: 'MISLEADING', label: 'Misleading claim'},
  {id: 'OFF_TOPIC', label: 'Off topic'},
  {id: 'OTHER', label: 'Other'},
];

const EMPTY_SUMMARY: ClientReviewsSummary = {
  totalReviews: 0,
  averageRating: null,
  distribution: {1: 0, 2: 0, 3: 0, 4: 0, 5: 0},
};

function formatDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
}

const StarRow: React.FC<{rating: number; size?: 'sm' | 'md'}> = ({rating, size = 'sm'}) => {
  const dim = size === 'md' ? 'w-4 h-4' : 'w-3.5 h-3.5';
  return (
    <div className="flex items-center gap-0.5" aria-label={`${rating} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={`${dim} ${n <= rating ? 'text-amber-400 fill-amber-400' : 'text-zinc-600'}`}
        />
      ))}
    </div>
  );
};

export const DracoClientReviewsView: React.FC<DracoClientReviewsViewProps> = ({
  token,
  userDisplayName,
  userAvatar,
}) => {
  const [summary, setSummary] = useState<ClientReviewsSummary>(EMPTY_SUMMARY);
  const [reviews, setReviews] = useState<PublicClientReview[]>([]);
  const [myReview, setMyReview] = useState<PublicClientReview | null>(null);
  const [sort, setSort] = useState<ReviewSortMode>('latest');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Composer state
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [rating, setRating] = useState(5);
  const [hoverRating, setHoverRating] = useState(0);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [includeAvatar, setIncludeAvatar] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Inline delete confirm & report state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [reportingId, setReportingId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState<ReviewReportReason>('SPAM');
  const [reportNote, setReportNote] = useState('');
  const [reportBusy, setReportBusy] = useState(false);

  // Optional Admin Moderation state (kept strictly in React memory)
  const [canModerate, setCanModerate] = useState(false);
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [modOpen, setModOpen] = useState(false);
  const [adminLoginOpen, setAdminLoginOpen] = useState(false);
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPasscode, setAdminPasscode] = useState('');
  const [adminAuthError, setAdminAuthError] = useState<string | null>(null);
  const [adminReviews, setAdminReviews] = useState<AdminClientReview[]>([]);
  const [modLoading, setModLoading] = useState(false);

  const flash = useCallback((msg: string) => {
    setFeedback(msg);
    window.setTimeout(() => {
      setFeedback((curr) => (curr === msg ? null : curr));
    }, 3500);
  }, []);

  const authHeaders = useCallback((): Record<string, string> => {
    return adminToken ? {'X-Admin-Authorization': `Bearer ${adminToken}`} : {};
  }, [adminToken]);

  const fetchReviews = useCallback(
    async (targetSort: ReviewSortMode, targetPage: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await apiRequest<ClientReviewsResponse>(
          `/api/reviews?sort=${encodeURIComponent(targetSort)}&page=${targetPage}&limit=10`,
          {token, headers: authHeaders()},
        );
        setSummary(res.summary);
        setMyReview(res.myReview);
        setHasMore(res.hasMore);
        setPage(res.page);
        setCanModerate(res.canModerate);
        setReviews((prev) => (append ? [...prev, ...res.reviews] : res.reviews));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load client reviews.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [token, authHeaders],
  );

  useEffect(() => {
    void fetchReviews(sort, 1, false);
  }, [sort, fetchReviews]);

  const fetchAdminReviews = useCallback(async () => {
    setModLoading(true);
    try {
      const res = await apiRequest<{reviews: AdminClientReview[]; summary: ClientReviewsSummary}>(
        '/api/admin/reviews',
        {token, headers: authHeaders()},
      );
      setAdminReviews(res.reviews);
      setSummary(res.summary);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Unable to load moderation queue.');
    } finally {
      setModLoading(false);
    }
  }, [token, authHeaders, flash]);

  useEffect(() => {
    if (modOpen && (canModerate || adminToken)) {
      void fetchAdminReviews();
    }
  }, [modOpen, canModerate, adminToken, fetchAdminReviews]);

  const openNewComposer = () => {
    setEditingId(null);
    setRating(5);
    setTitle('');
    setContent('');
    setIncludeAvatar(true);
    setFormError(null);
    setComposerOpen(true);
  };

  const openEditComposer = (rev: PublicClientReview) => {
    setEditingId(rev.id);
    setRating(rev.rating);
    setTitle(rev.title);
    setContent(rev.content);
    setIncludeAvatar(Boolean(rev.avatar));
    setFormError(null);
    setComposerOpen(true);
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      if (editingId) {
        await apiRequest(`/api/reviews/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          token,
          body: {rating, title, content, includeAvatar},
        });
        flash('Your review has been updated.');
      } else {
        await apiRequest('/api/reviews', {
          method: 'POST',
          token,
          body: {rating, title, content, includeAvatar},
        });
        flash('Thank you — your verified client review is now published.');
      }
      setComposerOpen(false);
      setEditingId(null);
      await fetchReviews(sort, 1, false);
      if (modOpen) await fetchAdminReviews();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save review.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteOwnReview = async (id: string) => {
    try {
      await apiRequest(`/api/reviews/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        token,
        headers: authHeaders(),
      });
      setConfirmDeleteId(null);
      flash('Review deleted.');
      await fetchReviews(sort, 1, false);
      if (modOpen) await fetchAdminReviews();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Unable to delete review.');
    }
  };

  const handleSubmitReport = async (id: string) => {
    setReportBusy(true);
    try {
      await apiRequest(`/api/reviews/${encodeURIComponent(id)}/report`, {
        method: 'POST',
        token,
        body: {reason: reportReason, note: reportNote},
      });
      setReportingId(null);
      setReportNote('');
      flash('Report received. An administrator will review it.');
      await fetchReviews(sort, 1, false);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Could not submit report.');
    } finally {
      setReportBusy(false);
    }
  };

  const handleAdminUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminAuthError(null);
    try {
      const res = await apiRequest<{token: string}>('/api/admin/auth/login', {
        method: 'POST',
        body: {email: adminEmail.trim(), passcode: adminPasscode},
      });
      setAdminToken(res.token);
      setAdminPasscode('');
      setAdminLoginOpen(false);
      setCanModerate(true);
      setModOpen(true);
    } catch (err) {
      setAdminAuthError(err instanceof Error ? err.message : 'Administrator login failed.');
    }
  };

  const handleModerateStatus = async (id: string, status: 'APPROVED' | 'HIDDEN', clearReports = false) => {
    try {
      await apiRequest(`/api/admin/reviews/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        token,
        headers: authHeaders(),
        body: {status, clearReports},
      });
      flash(`Review marked as ${status}.`);
      await Promise.all([fetchAdminReviews(), fetchReviews(sort, 1, false)]);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Moderation update failed.');
    }
  };

  const handleAdminDelete = async (id: string) => {
    try {
      await apiRequest(`/api/admin/reviews/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        token,
        headers: authHeaders(),
      });
      setConfirmDeleteId(null);
      flash('Review permanently removed.');
      await Promise.all([fetchAdminReviews(), fetchReviews(sort, 1, false)]);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Could not remove review.');
    }
  };

  return (
    <section className="space-y-5 pb-8">
      {/* Header */}
      <div className="ra-glass rounded-3xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-red-600/20 border border-red-500/45 flex items-center justify-center text-red-300 shadow-[0_0_20px_rgba(239,68,68,0.28)] shrink-0">
            <Star className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-red-400">
              COMMUNITY
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-wide text-white mt-0.5">
              DRACO CLIENT REVIEWS
            </h1>
            <p className="text-xs sm:text-sm text-zinc-400 mt-1">
              Authentic feedback from verified RA DRACO X AI PRO members. One review per account, editable anytime.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-center shrink-0">
          {canModerate ? (
            <button
              type="button"
              onClick={() => setModOpen((v) => !v)}
              className={`px-3.5 py-2.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 cursor-pointer ${
                modOpen
                  ? 'bg-red-500/20 border-red-400/55 text-red-100'
                  : 'ra-btn-3d-dark text-zinc-200'
              }`}
            >
              <Shield className="w-3.5 h-3.5 text-red-400" />
              {modOpen ? 'Close Moderation' : 'Moderate'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setAdminLoginOpen((v) => !v)}
              className="ra-btn-3d-dark px-3 py-2.5 rounded-xl text-xs font-semibold text-zinc-300 flex items-center gap-1.5 cursor-pointer"
            >
              <Shield className="w-3.5 h-3.5 text-red-400" />
              Admin
            </button>
          )}

          {myReview ? (
            <button
              type="button"
              onClick={() => openEditComposer(myReview)}
              className="ra-btn-3d-red px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold text-white flex items-center gap-2 cursor-pointer"
            >
              <Pencil className="w-4 h-4" />
              Edit My Review
            </button>
          ) : (
            <button
              type="button"
              onClick={openNewComposer}
              className="ra-btn-3d-red px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold text-white flex items-center gap-2 cursor-pointer"
            >
              <MessageSquarePlus className="w-4 h-4" />
              Write a Review
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className="rounded-2xl bg-emerald-500/14 border border-emerald-400/40 px-4 py-2.5 text-xs sm:text-sm text-emerald-100 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Optional inline Admin login for moderation */}
      {adminLoginOpen && !canModerate && (
        <form onSubmit={(e) => void handleAdminUnlock(e)} className="ra-glass-subtle rounded-3xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold uppercase tracking-[0.15em] text-red-300">
              Administrator Moderation Sign-In
            </p>
            <button
              type="button"
              onClick={() => setAdminLoginOpen(false)}
              className="text-zinc-400 hover:text-white cursor-pointer"
              aria-label="Close admin sign-in"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
              placeholder="Admin email (if configured)"
              className="rounded-xl bg-black/45 border border-white/12 px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-red-500/60"
            />
            <input
              type="password"
              required
              value={adminPasscode}
              onChange={(e) => setAdminPasscode(e.target.value)}
              placeholder="Administrator password"
              className="rounded-xl bg-black/45 border border-white/12 px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-red-500/60"
            />
          </div>
          {adminAuthError && <p className="text-xs text-red-300">{adminAuthError}</p>}
          <button
            type="submit"
            className="ra-btn-3d-red px-4 py-2 rounded-xl text-xs font-bold text-white cursor-pointer"
          >
            Unlock Moderation
          </button>
        </form>
      )}

      {/* Admin Moderation Queue */}
      {modOpen && canModerate && (
        <div className="ra-glass rounded-3xl p-5 space-y-3 border border-red-400/50">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-[0.16em] text-red-300 flex items-center gap-2">
              <Shield className="w-4 h-4" />
              Moderation Queue ({adminReviews.length})
            </h2>
          </div>
          {modLoading ? (
            <p className="text-xs text-zinc-400 py-4">Loading reviews...</p>
          ) : adminReviews.length === 0 ? (
            <p className="text-xs text-zinc-400 py-4">No submitted reviews yet.</p>
          ) : (
            <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
              {adminReviews.map((rev) => (
                <div key={rev.id} className="rounded-2xl bg-black/45 border border-white/10 p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-white">{rev.displayName}</span>
                      <StarRow rating={rev.rating} />
                      <span
                        className={`px-2 py-0.5 rounded-full text-[9.5px] font-mono-tabular font-bold border ${
                          rev.status === 'APPROVED'
                            ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                            : 'bg-zinc-700/40 border-zinc-500/40 text-zinc-300'
                        }`}
                      >
                        {rev.status}
                      </span>
                      {rev.reportCount > 0 && (
                        <span className="px-2 py-0.5 rounded-full text-[9.5px] font-mono-tabular font-bold bg-amber-500/18 border border-amber-400/45 text-amber-200">
                          {rev.reportCount} report{rev.reportCount === 1 ? '' : 's'}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {rev.status === 'APPROVED' ? (
                        <button
                          type="button"
                          onClick={() => void handleModerateStatus(rev.id, 'HIDDEN')}
                          className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-amber-500/20 text-[11px] text-zinc-200 flex items-center gap-1 cursor-pointer"
                        >
                          <EyeOff className="w-3 h-3" /> Hide
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleModerateStatus(rev.id, 'APPROVED', true)}
                          className="px-2.5 py-1 rounded-lg bg-emerald-500/18 hover:bg-emerald-500/28 text-[11px] text-emerald-200 flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" /> Approve
                        </button>
                      )}
                      {confirmDeleteId === `admin-${rev.id}` ? (
                        <button
                          type="button"
                          onClick={() => void handleAdminDelete(rev.id)}
                          className="px-2.5 py-1 rounded-lg bg-red-600 text-[11px] font-bold text-white cursor-pointer"
                        >
                          Confirm Remove
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(`admin-${rev.id}`)}
                          className="px-2.5 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/28 text-[11px] text-red-200 flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" /> Remove
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-xs font-semibold text-zinc-100">{rev.title}</p>
                  <p className="text-[11px] text-zinc-400">{rev.content}</p>
                  {rev.reports.length > 0 && (
                    <div className="text-[10.5px] text-amber-200/90 bg-amber-500/10 border border-amber-500/25 rounded-xl px-2.5 py-1.5">
                      Reasons: {rev.reports.map((r) => (r.note ? `${r.reason} (${r.note})` : r.reason)).join(' · ')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Rating Summary + Distribution */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
        <div className="md:col-span-4 ra-glass-subtle rounded-3xl p-6 flex flex-col items-center justify-center text-center">
          <p className="text-[11px] uppercase tracking-[0.16em] text-zinc-400 font-bold">
            Average Rating
          </p>
          <p className="font-display text-5xl font-extrabold text-white mt-1 font-mono-tabular">
            {summary.averageRating !== null ? summary.averageRating.toFixed(1) : '—'}
          </p>
          <div className="mt-2">
            <StarRow rating={summary.averageRating !== null ? Math.round(summary.averageRating) : 0} size="md" />
          </div>
          <p className="text-xs text-zinc-400 mt-2">
            {summary.totalReviews} verified {summary.totalReviews === 1 ? 'review' : 'reviews'}
          </p>
        </div>

        <div className="md:col-span-8 ra-glass-subtle rounded-3xl p-5 sm:p-6 flex flex-col justify-center space-y-2">
          {([5, 4, 3, 2, 1] as const).map((star) => {
            const count = summary.distribution[star] || 0;
            const pct = summary.totalReviews > 0 ? Math.round((count / summary.totalReviews) * 100) : 0;
            return (
              <div key={star} className="flex items-center gap-3 text-xs">
                <span className="w-11 font-mono-tabular text-zinc-300 flex items-center gap-1 shrink-0">
                  {star} <Star className="w-3 h-3 text-amber-400 fill-amber-400" />
                </span>
                <div className="flex-1 h-2.5 rounded-full bg-white/[0.06] overflow-hidden">
                  <div
                    style={{width: `${pct}%`}}
                    className="h-full rounded-full bg-gradient-to-r from-red-700 via-red-500 to-amber-400 transition-all duration-300"
                  />
                </div>
                <span className="w-14 text-right font-mono-tabular text-zinc-400 shrink-0">
                  {count} ({pct}%)
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Review Composer Modal / Drawer */}
      {composerOpen && (
        <form onSubmit={(e) => void handleSubmitReview(e)} className="ra-glass rounded-3xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-xl font-extrabold tracking-wide text-white">
                {editingId ? 'EDIT YOUR REVIEW' : 'WRITE A CLIENT REVIEW'}
              </h2>
              <p className="text-xs text-zinc-400">
                Posting as <span className="text-zinc-200 font-semibold">{userDisplayName}</span> · Email stays private
              </p>
            </div>
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="w-8 h-8 rounded-lg bg-white/[0.05] hover:bg-red-500/20 flex items-center justify-center text-zinc-300 cursor-pointer"
              aria-label="Close review form"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-[0.14em] text-zinc-300 block">
              Star Rating
            </label>
            <div className="flex items-center gap-1.5">
              {[1, 2, 3, 4, 5].map((n) => {
                const active = n <= (hoverRating || rating);
                return (
                  <button
                    key={n}
                    type="button"
                    onMouseEnter={() => setHoverRating(n)}
                    onMouseLeave={() => setHoverRating(0)}
                    onClick={() => setRating(n)}
                    aria-label={`Rate ${n} out of 5 stars`}
                    className="p-1.5 rounded-xl bg-white/[0.04] border border-white/10 hover:border-amber-400/50 cursor-pointer"
                  >
                    <Star className={`w-6 h-6 ${active ? 'text-amber-400 fill-amber-400' : 'text-zinc-600'}`} />
                  </button>
                );
              })}
              <span className="text-xs font-mono-tabular text-amber-300 ml-2">{rating} / 5</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="draco-review-title" className="text-xs font-bold uppercase tracking-[0.14em] text-zinc-300 block">
              Review Title
            </label>
            <input
              id="draco-review-title"
              type="text"
              required
              minLength={3}
              maxLength={80}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Summarize your experience"
              className="w-full rounded-xl bg-black/45 border border-white/12 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500/65"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="draco-review-content" className="text-xs font-bold uppercase tracking-[0.14em] text-zinc-300 block">
              Written Review
            </label>
            <textarea
              id="draco-review-content"
              required
              minLength={10}
              maxLength={800}
              rows={4}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Share honest feedback about speed, usability, and analysis workflow..."
              className="w-full rounded-xl bg-black/45 border border-white/12 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500/65 resize-y"
            />
            <p className="text-[11px] font-mono-tabular text-zinc-500 text-right">{content.length} / 800</p>
          </div>

          {userAvatar && (
            <label className="flex items-center gap-2.5 text-xs text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeAvatar}
                onChange={(e) => setIncludeAvatar(e.target.checked)}
                className="accent-red-500 w-4 h-4 rounded"
              />
              Display my profile avatar alongside this review
            </label>
          )}

          {formError && <p className="text-xs text-red-300">{formError}</p>}

          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="ra-btn-3d-dark px-4 py-2.5 rounded-xl text-xs font-semibold text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="ra-btn-3d-red px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold text-white cursor-pointer disabled:opacity-50"
            >
              {submitting ? 'Saving...' : editingId ? 'Update Review' : 'Submit Review'}
            </button>
          </div>
        </form>
      )}

      {/* Owner Hidden Review Notice */}
      {myReview && myReview.status === 'HIDDEN' && (
        <div className="rounded-2xl bg-amber-500/12 border border-amber-400/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-100">
          <span>Your review &ldquo;{myReview.title}&rdquo; is currently hidden by a moderator. You may still edit or delete it.</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openEditComposer(myReview)}
              className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 font-semibold cursor-pointer"
            >
              Edit
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteOwnReview(myReview.id)}
              className="px-3 py-1.5 rounded-lg bg-red-500/25 hover:bg-red-500/35 font-semibold cursor-pointer"
            >
              Delete
            </button>
          </div>
        </div>
      )}

      {/* Sort Bar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-xs font-bold uppercase tracking-[0.15em] text-zinc-400">
          Published Reviews
        </p>
        <div className="flex items-center gap-1.5">
          {SORT_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setSort(opt.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                sort === opt.id
                  ? 'bg-red-500/20 border-red-400/55 text-white'
                  : 'bg-white/[0.03] border-white/10 text-zinc-400 hover:border-red-500/35'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Reviews Feed / Empty State */}
      {loading ? (
        <div className="ra-glass rounded-3xl p-10 text-center text-sm text-zinc-400">
          Loading verified reviews...
        </div>
      ) : error ? (
        <div className="ra-glass rounded-3xl p-8 text-center text-sm text-red-200">{error}</div>
      ) : reviews.length === 0 ? (
        <div className="ra-glass rounded-3xl p-10 sm:p-12 text-center space-y-3">
          <Star className="w-10 h-10 text-red-400/80 mx-auto" />
          <h2 className="font-display text-2xl font-extrabold text-white tracking-wide">
            NO CLIENT REVIEWS YET
          </h2>
          <p className="text-xs sm:text-sm text-zinc-400 max-w-md mx-auto">
            Only authentic reviews from signed-in members appear here. Be the first client to share your feedback on RA DRACO X AI PRO.
          </p>
          {!myReview && (
            <button
              type="button"
              onClick={openNewComposer}
              className="ra-btn-3d-red mt-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold text-white inline-flex items-center gap-2 cursor-pointer"
            >
              <MessageSquarePlus className="w-4 h-4" />
              Be the First to Review
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3.5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {reviews.map((rev) => (
              <article
                key={rev.id}
                className="ra-glass-subtle ra-card-interactive rounded-3xl p-5 flex flex-col justify-between gap-3.5"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-full p-[1.5px] bg-gradient-to-br from-red-400/85 to-red-950 shrink-0">
                        <div className="w-full h-full rounded-full overflow-hidden bg-[#1a050b] flex items-center justify-center">
                          {rev.avatar ? (
                            <img
                              src={rev.avatar}
                              alt={rev.displayName}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span className="font-display text-xs font-extrabold text-red-100">
                              {getInitials(rev.displayName)}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-white truncate">
                          {rev.displayName}
                          {rev.isOwner && (
                            <span className="ml-1.5 text-[10px] font-semibold text-red-300">(You)</span>
                          )}
                        </p>
                        <p className="text-[11px] text-zinc-400 truncate">
                          {rev.membershipLevel} · {formatDate(rev.createdAt)}
                        </p>
                      </div>
                    </div>
                    <StarRow rating={rev.rating} />
                  </div>

                  <div className="space-y-1">
                    <h3 className="text-sm sm:text-base font-bold text-zinc-100 leading-snug">
                      {rev.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-zinc-300/95 leading-relaxed whitespace-pre-line">
                      {rev.content}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-white/[0.07] pt-3">
                  <span className="text-[10px] font-mono-tabular text-zinc-500">
                    {rev.updatedAt !== rev.createdAt ? `Edited ${formatDate(rev.updatedAt)}` : 'Verified Member'}
                  </span>

                  {rev.isOwner ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openEditComposer(rev)}
                        className="text-[11px] font-semibold text-zinc-300 hover:text-white flex items-center gap-1 cursor-pointer"
                      >
                        <Pencil className="w-3 h-3 text-red-400" /> Edit
                      </button>
                      {confirmDeleteId === rev.id ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleDeleteOwnReview(rev.id)}
                            className="px-2 py-0.5 rounded-md bg-red-600 text-[10.5px] font-bold text-white cursor-pointer"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="text-[10.5px] text-zinc-400 hover:text-white cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(rev.id)}
                          className="text-[11px] font-semibold text-red-300/90 hover:text-red-200 flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" /> Delete
                        </button>
                      )}
                    </div>
                  ) : rev.hasReported ? (
                    <span className="text-[10.5px] text-amber-300/90">Reported</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setReportingId(reportingId === rev.id ? null : rev.id);
                        setReportReason('SPAM');
                        setReportNote('');
                      }}
                      className="text-[11px] font-semibold text-zinc-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer"
                    >
                      <Flag className="w-3 h-3" /> Report
                    </button>
                  )}
                </div>

                {reportingId === rev.id && (
                  <div className="rounded-2xl bg-black/55 border border-amber-500/35 p-3 space-y-2">
                    <select
                      value={reportReason}
                      onChange={(e) => setReportReason(e.target.value as ReviewReportReason)}
                      className="w-full rounded-lg bg-[#120306] border border-white/12 px-2.5 py-1.5 text-xs text-white"
                    >
                      {REPORT_REASONS.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      maxLength={200}
                      value={reportNote}
                      onChange={(e) => setReportNote(e.target.value)}
                      placeholder="Optional note for moderators"
                      className="w-full rounded-lg bg-[#120306] border border-white/12 px-2.5 py-1.5 text-xs text-white"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setReportingId(null)}
                        className="px-2.5 py-1 text-[11px] text-zinc-400 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={reportBusy}
                        onClick={() => void handleSubmitReport(rev.id)}
                        className="px-3 py-1 rounded-lg bg-amber-600/85 hover:bg-amber-500 text-[11px] font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        {reportBusy ? 'Sending...' : 'Submit Report'}
                      </button>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>

          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void fetchReviews(sort, page + 1, true)}
                className="ra-btn-3d-dark px-6 py-2.5 rounded-xl text-xs font-bold text-zinc-100 cursor-pointer disabled:opacity-50"
              >
                {loadingMore ? 'Loading more...' : 'Load More Reviews'}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
