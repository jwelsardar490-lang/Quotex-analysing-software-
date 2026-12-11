import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Camera, Check, Loader2, Trash2, User, X} from 'lucide-react';
import {apiRequest} from '../utils/api';
import {soundEngine} from '../utils/soundEngine';

export interface UserProfileData {
  name: string;
  email: string;
  picture: string;
  label?: string;
  expiresAt?: string | null;
}

interface ProfileModalProps {
  open: boolean;
  token: string;
  initialName: string;
  initialPicture: string;
  email?: string;
  accessLabel?: string;
  expiresAt?: string | null;
  onSaved: (profile: {name: string; picture: string}) => void;
  onClose: () => void;
  useBodyPortal?: boolean;
}

const MAX_NAME_LENGTH = 48;
const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024; // 10 MB before client-side crop/resize
const AVATAR_OUTPUT_SIZE = 256;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

export function getInitials(label: string): string {
  const cleaned = label.trim();
  if (!cleaned) return 'RA';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

/**
 * Center-crops and scales any chosen image to a lightweight 256x256 JPEG data URL
 * so profile pictures upload instantly and render sharply on mobile & desktop.
 */
function resizeAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const minSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
        if (!minSide || minSide <= 0) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('Could not read image dimensions.'));
          return;
        }
        const sx = ((img.naturalWidth || img.width) - minSide) / 2;
        const sy = ((img.naturalHeight || img.height) - minSide) / 2;
        const canvas = document.createElement('canvas');
        canvas.width = AVATAR_OUTPUT_SIZE;
        canvas.height = AVATAR_OUTPUT_SIZE;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('Image processing is unavailable in this browser.'));
          return;
        }
        ctx.fillStyle = '#0d0205';
        ctx.fillRect(0, 0, AVATAR_OUTPUT_SIZE, AVATAR_OUTPUT_SIZE);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, AVATAR_OUTPUT_SIZE, AVATAR_OUTPUT_SIZE);
        let dataUrl = canvas.toDataURL('image/jpeg', 0.86);
        if (dataUrl.length > 320_000) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.72);
        }
        URL.revokeObjectURL(objectUrl);
        resolve(dataUrl);
      } catch {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Failed to process selected image.'));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Unable to load the selected image file.'));
    };
    img.src = objectUrl;
  });
}

export const ProfileModal: React.FC<ProfileModalProps> = ({
  open,
  token,
  initialName,
  initialPicture,
  email,
  accessLabel,
  expiresAt,
  onSaved,
  onClose,
  useBodyPortal = true,
}) => {
  const [name, setName] = useState(initialName);
  const [picture, setPicture] = useState(initialPicture);
  const [imgError, setImgError] = useState(false);
  const [processingImage, setProcessingImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setPicture(initialPicture);
    setImgError(false);
    setError(null);
    setSavedNotice(false);
  }, [open, initialName, initialPicture]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        soundEngine.play('popupClose');
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const trimmedName = name.replace(/\s+/g, ' ').trim();
  const hasChanges = trimmedName !== initialName.trim() || picture !== initialPicture;
  const showPhoto = Boolean(picture) && !imgError;

  const handlePickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError(null);
    setSavedNotice(false);

    if (!ALLOWED_MIME_TYPES.has(file.type.toLowerCase())) {
      setError('Please choose a JPG, PNG, or WebP photo.');
      soundEngine.play('keyError');
      return;
    }
    if (file.size > MAX_UPLOAD_FILE_BYTES) {
      setError('Image must be under 10 MB.');
      soundEngine.play('keyError');
      return;
    }

    setProcessingImage(true);
    try {
      const resized = await resizeAvatarFile(file);
      setPicture(resized);
      setImgError(false);
      soundEngine.play('click');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not process that image.');
      soundEngine.play('keyError');
    } finally {
      setProcessingImage(false);
    }
  };

  const handleRemovePhoto = () => {
    soundEngine.play('click');
    setPicture('');
    setImgError(false);
    setError(null);
    setSavedNotice(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || processingImage) return;

    if (!trimmedName) {
      setError('Please enter your display name.');
      soundEngine.play('keyError');
      return;
    }
    if (trimmedName.length > MAX_NAME_LENGTH) {
      setError(`Display name must be ${MAX_NAME_LENGTH} characters or fewer.`);
      soundEngine.play('keyError');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const res = await apiRequest<{success: boolean; profile: UserProfileData}>('/api/profile', {
        method: 'PATCH',
        token,
        body: {
          name: trimmedName,
          picture,
        },
      });
      const finalName = res.profile?.name || trimmedName;
      const finalPicture = res.profile?.picture ?? picture;
      onSaved({name: finalName, picture: finalPicture});
      setSavedNotice(true);
      soundEngine.play('click');
      closeTimerRef.current = window.setTimeout(() => {
        onClose();
      }, 480);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile changes.');
      soundEngine.play('keyError');
    } finally {
      setSaving(false);
    }
  };

  const expiryLabel = expiresAt
    ? new Date(expiresAt).toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'})
    : 'Active VIP Access';

  const dialogNode = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ra-profile-modal-title"
      onClick={() => {
        if (!saving) {
          soundEngine.play('popupClose');
          onClose();
        }
      }}
      className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/78 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md rounded-3xl bg-gradient-to-b from-[#1a050b]/98 via-[#100307]/98 to-[#0a0104]/99 border border-red-500/40 shadow-[0_24px_70px_rgba(0,0,0,0.85),0_0_36px_rgba(220,38,38,0.22),inset_0_1px_0_rgba(255,215,215,0.16)] overflow-hidden"
      >
        {/* Top Crimson Neon Edge */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-red-400/80 to-transparent"
        />

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5">
            <span className="ra-nav-icon-wrap ra-nav-icon-wrap-active w-8 h-8 rounded-lg flex items-center justify-center">
              <User className="w-4 h-4 text-red-300" />
            </span>
            <div>
              <h2
                id="ra-profile-modal-title"
                className="font-display text-xl font-extrabold tracking-wider text-white uppercase leading-none"
              >
                My Profile
              </h2>
              <p className="text-[11px] text-zinc-400 mt-0.5">Update your display name and photo</p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close profile editor"
            disabled={saving}
            onClick={() => {
              soundEngine.play('popupClose');
              onClose();
            }}
            className="w-9 h-9 rounded-xl bg-white/[0.05] hover:bg-red-500/18 border border-white/10 hover:border-red-500/45 flex items-center justify-center text-zinc-300 hover:text-white cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-5 space-y-5">
          {/* Avatar Picker */}
          <div className="flex flex-col items-center gap-3">
            <div className="relative">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={processingImage || saving}
                aria-label="Change profile picture"
                className="group relative w-24 h-24 rounded-full p-[2.5px] bg-gradient-to-br from-red-400 via-red-600 to-red-950 shadow-[0_0_26px_rgba(239,68,68,0.4)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
              >
                <div className="w-full h-full rounded-full overflow-hidden bg-gradient-to-b from-[#23070f] to-[#0b0204] flex items-center justify-center">
                  {processingImage ? (
                    <Loader2 className="w-7 h-7 text-red-400 animate-spin" />
                  ) : showPhoto ? (
                    <img
                      src={picture}
                      alt={trimmedName || 'Profile picture'}
                      referrerPolicy="no-referrer"
                      onError={() => setImgError(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="ra-nav-text-3d-active font-display text-3xl font-extrabold tracking-wider select-none">
                      {getInitials(trimmedName || accessLabel || 'RA')}
                    </span>
                  )}
                </div>
                <span className="absolute inset-[2.5px] rounded-full bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <Camera className="w-6 h-6 text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)]" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={processingImage || saving}
                aria-label="Upload new photo"
                className="absolute bottom-0 right-0 w-8 h-8 rounded-full bg-gradient-to-b from-red-500 to-red-700 hover:from-red-400 hover:to-red-600 border-2 border-[#100307] shadow-[0_0_12px_rgba(239,68,68,0.65)] flex items-center justify-center text-white cursor-pointer transition-transform active:scale-95"
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handlePickFile}
              className="hidden"
            />

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={processingImage || saving}
                className="px-3.5 py-1.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-xs font-semibold text-red-100 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Camera className="w-3.5 h-3.5 text-red-400" />
                <span>{showPhoto ? 'Change Photo' : 'Upload Photo'}</span>
              </button>

              {showPhoto && (
                <button
                  type="button"
                  onClick={handleRemovePhoto}
                  disabled={processingImage || saving}
                  className="px-3 py-1.5 rounded-xl bg-white/[0.04] hover:bg-red-950/60 border border-white/10 hover:border-red-500/35 text-xs font-medium text-zinc-300 hover:text-red-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove</span>
                </button>
              )}
            </div>
          </div>

          {/* Display Name */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="ra-profile-name-input"
                className="text-xs font-semibold tracking-wide text-zinc-200"
              >
                Display Name
              </label>
              <span className="font-mono-tabular text-[11px] text-zinc-500">
                {name.length}/{MAX_NAME_LENGTH}
              </span>
            </div>
            <input
              id="ra-profile-name-input"
              type="text"
              value={name}
              maxLength={MAX_NAME_LENGTH}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
                setSavedNotice(false);
              }}
              placeholder="Enter your display name"
              autoComplete="name"
              className="w-full h-11 px-3.5 rounded-xl bg-[#090204]/90 border border-white/12 focus:border-red-500/70 focus:outline-none focus:ring-2 focus:ring-red-500/25 text-sm font-medium text-white placeholder:text-zinc-500 transition-colors"
            />
          </div>

          {/* Account Info Summary */}
          <div className="rounded-2xl bg-white/[0.03] border border-white/[0.07] px-3.5 py-2.5 space-y-1.5 text-xs">
            {email && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400 shrink-0">Account</span>
                <span className="text-zinc-200 font-medium truncate">{email}</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400 shrink-0">Access</span>
              <span className="text-red-200 font-medium truncate">{expiryLabel}</span>
            </div>
          </div>

          {/* Inline Error / Success */}
          {error && (
            <p
              role="alert"
              className="rounded-xl bg-red-500/15 border border-red-500/40 px-3 py-2 text-xs text-red-200"
            >
              {error}
            </p>
          )}
          {savedNotice && (
            <p className="rounded-xl bg-emerald-500/15 border border-emerald-500/40 px-3 py-2 text-xs text-emerald-200 flex items-center gap-1.5">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>Profile updated successfully.</span>
            </p>
          )}

          {/* Actions */}
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                soundEngine.play('popupClose');
                onClose();
              }}
              className="ra-btn-3d-dark min-h-[44px] rounded-xl text-xs font-bold uppercase tracking-wider text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || processingImage || !trimmedName || !hasChanges}
              className="ra-btn-3d-red min-h-[44px] rounded-xl text-xs font-bold uppercase tracking-wider text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Saving</span>
                </>
              ) : (
                <span>Save Profile</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return useBodyPortal ? createPortal(dialogNode, document.body) : dialogNode;
};
