import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {motion} from 'motion/react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  Eye,
  EyeOff,
  History,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserMinus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import {apiRequest, ApiRequestError} from '../utils/api';
import {copyToClipboard} from '../utils/clipboard';
import {soundEngine} from '../utils/soundEngine';

interface AdminSession {
  role: 'admin';
  keyId: string;
  email: string;
  label: string;
  expiresAt: string;
}

interface AdminAuthStatusResponse {
  bootstrapped: boolean;
  envConfigured: boolean;
  requiresEmail: boolean;
  suggestedEmail?: string | null;
  session: AdminSession | null;
  serverTime: string;
}

interface AdminKeyItem {
  id: string;
  label: string;
  prefix: string;
  active: boolean;
  revoked: boolean;
  revokedAt: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'EXPIRED' | 'REVOKED';
  createdAt: string;
  expiresAt: string | null;
  remainingDays: number | null;
  lastUsedAt: string | null;
  boundEmail: string | null;
  assignedUserId: string | null;
  canReveal: boolean;
}

interface AdminPasswordItem {
  id: string;
  label: string;
  prefix: string;
  active: boolean;
  revoked: boolean;
  revokedAt: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'EXPIRED' | 'REVOKED';
  createdAt: string;
  updatedAt: string | null;
  expiresAt: string | null;
  durationDays: number | null;
  remainingDays: number | null;
  lastUsedAt: string | null;
  usageCount: number;
  createdBy: string | null;
  canReveal: boolean;
}

interface AdminUserItem {
  id: string;
  email: string;
  name: string;
  picture?: string;
  status: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED' | 'REVOKED';
  computedStatus: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED' | 'REVOKED' | 'EXPIRED';
  assignedKeyId: string | null;
  assignedKeyLabel: string | null;
  keyStatus: string;
  keyPrefix: string | null;
  accessExpiresAt: string | null;
  remainingDays: number | null;
  registeredAt: string;
  lastLoginAt: string | null;
  lastActiveAt: string | null;
  signalCount: number;
}

interface AdminAuditLogItem {
  id: string;
  action: string;
  actorId?: string | null;
  actorEmail: string;
  targetType: 'ADMIN' | 'KEY' | 'PASSWORD' | 'USER' | 'SYSTEM';
  targetId?: string | null;
  summary: string;
  status?: 'SUCCESS' | 'FAILED';
  createdAt: string;
  ip?: string | null;
}

interface AdminDashboardResponse {
  serverTime: string;
  allowDefaultDemoKeys: boolean;
  stats: {
    totalUsers: number;
    activeUsers: number;
    inactiveUsers: number;
    suspendedUsers?: number;
    revokedUsers?: number;
    expiredUsers: number;
    totalKeys: number;
    activeKeys: number;
    expiredKeys: number;
    revokedKeys: number;
    inactiveKeys: number;
    totalPasswords: number;
    activePasswords: number;
    expiredPasswords: number;
    totalSignals: number;
  };
  runningKeys: AdminKeyItem[];
  runningPasswords: AdminPasswordItem[];
  recentUsers: Array<{
    id: string;
    email: string;
    name: string;
    status: string;
    registeredAt: string;
    lastLoginAt: string | null;
    assignedKeyLabel: string | null;
    accessExpiresAt: string | null;
    remainingDays: number | null;
  }>;
  recentKeyEvents?: AdminAuditLogItem[];
  expiringAccessOverview?: Array<{
    type: 'KEY' | 'PASSWORD';
    id: string;
    label: string;
    status: string;
    expiresAt: string;
    remainingDays: number | null;
  }>;
  recentAuditLogs: AdminAuditLogItem[];
}

type AdminTab = 'dashboard' | 'keys' | 'passwords' | 'users' | 'logs';

interface ConfirmDialogState {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

interface AdminConsoleViewProps {
  memberToken?: string;
  onClose: () => void;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRemaining(days: number | null, expiresAt: string | null): string {
  if (!expiresAt) return 'Unlimited';
  if (days === null) return '—';
  if (days <= 0) return 'Expired';
  return `${days}d left`;
}

function statusTone(status: string): string {
  switch (status) {
    case 'ACTIVE':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
    case 'EXPIRED':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
    case 'SUSPENDED':
      return 'bg-orange-500/15 text-orange-300 border-orange-500/40';
    case 'REVOKED':
      return 'bg-red-500/20 text-red-300 border-red-500/50';
    case 'INACTIVE':
      return 'bg-zinc-700/35 text-zinc-300 border-zinc-500/40';
    default:
      return 'bg-white/5 text-zinc-300 border-white/15';
  }
}

export const AdminConsoleView: React.FC<AdminConsoleViewProps> = ({memberToken, onClose}) => {
  // Admin Bearer token strictly held in React JS memory (never persisted to localStorage/sessionStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminSession, setAdminSession] = useState<AdminSession | null>(null);
  const [authStatusLoading, setAuthStatusLoading] = useState(true);
  const [bootstrapped, setBootstrapped] = useState(true);
  const [envConfigured, setEnvConfigured] = useState(false);
  const [requiresEmail, setRequiresEmail] = useState(true);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);

  // Auth Form State
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authConfirmPassword, setAuthConfirmPassword] = useState('');
  const [showAuthPassword, setShowAuthPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Countdown to Admin Session Expiry
  const [countdownLabel, setCountdownLabel] = useState<string>('04:00:00');

  // Navigation & Global State
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');
  const [dataLoading, setDataLoading] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [globalToast, setGlobalToast] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Data collections
  const [dashboard, setDashboard] = useState<AdminDashboardResponse | null>(null);
  const [keysList, setKeysList] = useState<AdminKeyItem[]>([]);
  const [passwordsList, setPasswordsList] = useState<AdminPasswordItem[]>([]);
  const [usersList, setUsersList] = useState<AdminUserItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);

  // Revealed secrets cache in memory only
  const [revealedKeys, setRevealedKeys] = useState<Record<string, string>>({});
  const [revealedPasswords, setRevealedPasswords] = useState<Record<string, string>>({});
  const [freshKeyBanner, setFreshKeyBanner] = useState<string | null>(null);
  const [freshPasswordBanner, setFreshPasswordBanner] = useState<string | null>(null);

  // Access Keys Form & Filters
  const [keySearch, setKeySearch] = useState('');
  const [keyStatusFilter, setKeyStatusFilter] = useState('ALL');
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [newKeyCustom, setNewKeyCustom] = useState('');
  const [newKeyDuration, setNewKeyDuration] = useState<'7' | '15' | '30' | '60' | 'custom' | 'unlimited'>('30');
  const [newKeyCustomDate, setNewKeyCustomDate] = useState('');
  const [newKeyAssignEmail, setNewKeyAssignEmail] = useState('');
  const [creatingKey, setCreatingKey] = useState(false);
  const [editingKey, setEditingKey] = useState<AdminKeyItem | null>(null);
  const [editKeyValue, setEditKeyValue] = useState('');
  const [editKeyLabel, setEditKeyLabel] = useState('');
  const [editKeyDuration, setEditKeyDuration] = useState<'keep' | '7' | '15' | '30' | '60' | 'unlimited'>('keep');

  // User Access Password Form State
  const [pwdLabel, setPwdLabel] = useState('Member VIP Access Password');
  const [pwdValue, setPwdValue] = useState('');
  const [pwdDuration, setPwdDuration] = useState<'7' | '15' | '30' | '60' | 'custom' | 'unlimited'>('30');
  const [pwdCustomDate, setPwdCustomDate] = useState('');
  const [pwdReplacePrev, setPwdReplacePrev] = useState(true);
  const [creatingPwd, setCreatingPwd] = useState(false);

  // Admin Login Password Change State
  const [admCurrentPwd, setAdmCurrentPwd] = useState('');
  const [admNewEmail, setAdmNewEmail] = useState('');
  const [admNewPwd, setAdmNewPwd] = useState('');
  const [admConfirmPwd, setAdmConfirmPwd] = useState('');
  const [showAdmPwd, setShowAdmPwd] = useState(false);
  const [changingAdmPwd, setChangingAdmPwd] = useState(false);

  // Users Search/Filter & Inspect/Edit Modals
  const [userSearch, setUserSearch] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState('ALL');
  const [selectedUserDetail, setSelectedUserDetail] = useState<AdminUserItem | null>(null);
  const [editingUserAssign, setEditingUserAssign] = useState<AdminUserItem | null>(null);
  const [assignKeyIdInput, setAssignKeyIdInput] = useState('');
  const [assignDaysInput, setAssignDaysInput] = useState<'keep' | '7' | '15' | '30' | '60' | 'unlimited' | 'custom'>('keep');
  const [assignCustomDateInput, setAssignCustomDateInput] = useState('');

  // Audit Log Filter State
  const [logTargetFilter, setLogTargetFilter] = useState('ALL');
  const [logSearch, setLogSearch] = useState('');

  const showToast = useCallback((msg: string) => {
    setGlobalToast(msg);
    window.setTimeout(() => {
      setGlobalToast((cur) => (cur === msg ? null : cur));
    }, 3600);
  }, []);

  const handleCopy = useCallback(
    async (text: string, tagId: string) => {
      const ok = await copyToClipboard(text);
      if (ok) {
        soundEngine.play('click');
        setCopiedId(tagId);
        showToast('Copied securely to clipboard.');
        window.setTimeout(() => setCopiedId((prev) => (prev === tagId ? null : prev)), 2000);
      }
    },
    [showToast],
  );

  const expireAdminSession = useCallback((message?: string) => {
    setAdminToken(null);
    setAdminSession(null);
    setDashboard(null);
    setKeysList([]);
    setPasswordsList([]);
    setUsersList([]);
    setAuditLogs([]);
    setRevealedKeys({});
    setRevealedPasswords({});
    if (message) {
      setAuthError(message);
    }
  }, []);

  // Probe server admin auth status on open
  useEffect(() => {
    let active = true;
    setAuthStatusLoading(true);
    apiRequest<AdminAuthStatusResponse>('/api/admin/auth/status', {
      headers: memberToken ? {'X-Member-Authorization': `Bearer ${memberToken}`} : undefined,
    })
      .then((res) => {
        if (!active) return;
        setBootstrapped(res.bootstrapped);
        setEnvConfigured(res.envConfigured);
        setRequiresEmail(res.requiresEmail);
        if (res.serverTime) {
          const srvMs = Date.parse(res.serverTime);
          if (Number.isFinite(srvMs)) {
            setServerOffsetMs(srvMs - Date.now());
          }
        }
        setAuthEmail((prev) => {
          if (prev.trim()) return prev;
          if (typeof res.suggestedEmail === 'string' && res.suggestedEmail.trim()) {
            return res.suggestedEmail.trim();
          }
          return !res.bootstrapped ? 'admin@radraco.pro' : '';
        });
      })
      .catch((err) => {
        if (!active) return;
        setAuthError(err instanceof Error ? err.message : 'Unable to reach admin auth service.');
      })
      .finally(() => {
        if (active) setAuthStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [memberToken]);

  // Session expiration countdown & automatic lock (clock-skew compensated via serverTime)
  useEffect(() => {
    if (!adminToken || !adminSession?.expiresAt) return;
    const expiryMs = Date.parse(adminSession.expiresAt);
    if (!Number.isFinite(expiryMs)) return;

    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const approxServerNow = Date.now() + serverOffsetMs;
      const diff = expiryMs - approxServerNow;
      if (diff <= 0) {
        expireAdminSession('Administrator session expired. Please sign in again.');
        return;
      }
      const totalSec = Math.floor(diff / 1000);
      const hrs = String(Math.floor(totalSec / 3600)).padStart(2, '0');
      const mins = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
      const secs = String(totalSec % 60).padStart(2, '0');
      const next = `${hrs}:${mins}:${secs}`;
      setCountdownLabel((prev) => (prev === next ? prev : next));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [adminToken, adminSession, serverOffsetMs, expireAdminSession]);

  const adminFetch = useCallback(
    async <T,>(url: string, options: {method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown} = {}): Promise<T> => {
      if (!adminToken) {
        throw new ApiRequestError('Administrator authorization required.', 401);
      }
      try {
        return await apiRequest<T>(url, {
          ...options,
          token: adminToken,
        });
      } catch (err) {
        if (err instanceof ApiRequestError && (err.status === 401 || err.status === 403)) {
          expireAdminSession(err.message);
        }
        throw err;
      }
    },
    [adminToken, expireAdminSession],
  );

  const loadAllAdminData = useCallback(async () => {
    if (!adminToken) return;
    setDataLoading(true);
    setGlobalError(null);
    try {
      const [dashRes, keysRes, pwdRes, usersRes, logsRes] = await Promise.all([
        adminFetch<AdminDashboardResponse>('/api/admin/dashboard'),
        adminFetch<{keys: AdminKeyItem[]}>('/api/admin/keys'),
        adminFetch<{passwords: AdminPasswordItem[]}>('/api/admin/passwords'),
        adminFetch<{users: AdminUserItem[]}>('/api/admin/users'),
        adminFetch<{logs: AdminAuditLogItem[]}>('/api/admin/audit-logs'),
      ]);
      setDashboard(dashRes);
      setKeysList(keysRes.keys || []);
      setPasswordsList(pwdRes.passwords || []);
      setUsersList(usersRes.users || []);
      setAuditLogs(logsRes.logs || []);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Failed to load admin console data.');
    } finally {
      setDataLoading(false);
    }
  }, [adminToken, adminFetch]);

  useEffect(() => {
    if (adminToken) {
      void loadAllAdminData();
    }
  }, [adminToken, loadAllAdminData]);

  // Admin Login / Bootstrap Submit
  const handleAdminAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    soundEngine.play('click');
    setAuthError(null);

    if ((requiresEmail || !bootstrapped) && !authEmail.trim()) {
      setAuthError('Admin email/username and password are required.');
      soundEngine.play('keyError');
      return;
    }
    if (!authPassword.trim()) {
      setAuthError('Administrator password is required.');
      soundEngine.play('keyError');
      return;
    }
    if (!bootstrapped && authPassword !== authConfirmPassword) {
      setAuthError('Password and confirm password do not match.');
      soundEngine.play('keyError');
      return;
    }

    setAuthSubmitting(true);
    try {
      const endpoint = bootstrapped ? '/api/admin/auth/login' : '/api/admin/auth/bootstrap';
      const payload = bootstrapped
        ? {email: authEmail.trim(), password: authPassword}
        : {email: authEmail.trim(), password: authPassword, confirmPassword: authConfirmPassword};
      const res = await apiRequest<{token: string; serverTime?: string; session: AdminSession}>(endpoint, {
        method: 'POST',
        body: payload,
      });
      if (res.serverTime) {
        const srvMs = Date.parse(res.serverTime);
        if (Number.isFinite(srvMs)) {
          setServerOffsetMs(srvMs - Date.now());
        }
      }
      soundEngine.play('keySuccess');
      setAdminToken(res.token);
      setAdminSession(res.session);
      setBootstrapped(true);
      setAuthPassword('');
      setAuthConfirmPassword('');
      setAdmNewEmail(res.session.email);
    } catch (err) {
      soundEngine.play('keyError');
      setAuthError(err instanceof Error ? err.message : 'Administrator authentication failed.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleAdminLogout = async () => {
    soundEngine.play('click');
    try {
      if (adminToken) {
        await apiRequest('/api/admin/auth/logout', {method: 'POST', token: adminToken});
      }
    } catch {
      // Clear local session regardless
    }
    expireAdminSession('Signed out from RA DRACO ADMIN securely.');
  };

  // --- Key Management Actions ---
  const handleGenerateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalError(null);
    if (!newKeyLabel.trim()) {
      setGlobalError('Key label / member name is required.');
      return;
    }
    setCreatingKey(true);
    try {
      const body: Record<string, unknown> = {
        label: newKeyLabel.trim(),
      };
      if (newKeyCustom.trim()) body.customKey = newKeyCustom.trim();
      if (newKeyAssignEmail.trim()) body.assignEmail = newKeyAssignEmail.trim();
      if (newKeyDuration === 'custom') {
        if (!newKeyCustomDate) {
          setGlobalError('Select a custom expiration date & time.');
          setCreatingKey(false);
          return;
        }
        body.customExpiresAt = new Date(newKeyCustomDate).toISOString();
      } else if (newKeyDuration !== 'unlimited') {
        body.expiresInDays = Number(newKeyDuration);
      }

      const res = await adminFetch<{rawKey: string; key: AdminKeyItem}>('/api/admin/keys', {
        method: 'POST',
        body,
      });
      soundEngine.play('keySuccess');
      setFreshKeyBanner(res.rawKey);
      setRevealedKeys((prev) => ({...prev, [res.key.id]: res.rawKey}));
      setNewKeyLabel('');
      setNewKeyCustom('');
      setNewKeyAssignEmail('');
      showToast(`Generated key "${res.key.label}".`);
      await loadAllAdminData();
    } catch (err) {
      soundEngine.play('keyError');
      setGlobalError(err instanceof Error ? err.message : 'Failed to create access key.');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRevealKey = async (id: string) => {
    if (revealedKeys[id]) {
      setRevealedKeys((prev) => {
        const next = {...prev};
        delete next[id];
        return next;
      });
      return;
    }
    try {
      const res = await adminFetch<{id: string; rawKey: string}>(`/api/admin/keys/${encodeURIComponent(id)}/reveal`, {
        method: 'POST',
      });
      soundEngine.play('click');
      setRevealedKeys((prev) => ({...prev, [id]: res.rawKey}));
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Unable to reveal key.');
    }
  };

  const handleSaveEditKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingKey) return;
    try {
      const body: Record<string, unknown> = {};
      if (editKeyLabel.trim()) body.label = editKeyLabel.trim();
      if (editKeyValue.trim()) body.newKey = editKeyValue.trim();
      if (editKeyDuration === 'unlimited') body.expiresInDays = null;
      else if (editKeyDuration !== 'keep') body.expiresInDays = Number(editKeyDuration);

      const res = await adminFetch<{rawKey?: string; key: AdminKeyItem}>(
        `/api/admin/keys/${encodeURIComponent(editingKey.id)}`,
        {method: 'PATCH', body},
      );
      if (res.rawKey) {
        setFreshKeyBanner(res.rawKey);
        setRevealedKeys((prev) => ({...prev, [res.key.id]: res.rawKey!}));
      }
      soundEngine.play('keySuccess');
      setEditingKey(null);
      setEditKeyValue('');
      showToast(`Updated key "${res.key.label}".`);
      await loadAllAdminData();
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Failed to update access key.');
    }
  };

  // --- Password Management Actions ---
  const handleCreateUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalError(null);
    setCreatingPwd(true);
    try {
      const body: Record<string, unknown> = {
        label: pwdLabel.trim() || 'User Panel Access Password',
        replacePrevious: pwdReplacePrev,
      };
      if (pwdValue.trim()) body.password = pwdValue.trim();
      if (pwdDuration === 'unlimited') {
        body.neverExpires = true;
      } else if (pwdDuration === 'custom') {
        if (!pwdCustomDate) {
          setGlobalError('Choose a custom expiration date for the access password.');
          setCreatingPwd(false);
          return;
        }
        body.customExpiresAt = new Date(pwdCustomDate).toISOString();
      } else {
        body.durationDays = Number(pwdDuration);
      }

      const res = await adminFetch<{rawPassword: string; password: AdminPasswordItem}>('/api/admin/passwords', {
        method: 'POST',
        body,
      });
      soundEngine.play('keySuccess');
      setFreshPasswordBanner(res.rawPassword);
      setRevealedPasswords((prev) => ({...prev, [res.password.id]: res.rawPassword}));
      setPwdValue('');
      showToast('User Panel access password created & activated.');
      await loadAllAdminData();
    } catch (err) {
      soundEngine.play('keyError');
      setGlobalError(err instanceof Error ? err.message : 'Failed to create access password.');
    } finally {
      setCreatingPwd(false);
    }
  };

  const handleRevealPassword = async (id: string) => {
    if (revealedPasswords[id]) {
      setRevealedPasswords((prev) => {
        const next = {...prev};
        delete next[id];
        return next;
      });
      return;
    }
    try {
      const res = await adminFetch<{id: string; rawPassword: string}>(
        `/api/admin/passwords/${encodeURIComponent(id)}/reveal`,
        {method: 'POST'},
      );
      soundEngine.play('click');
      setRevealedPasswords((prev) => ({...prev, [id]: res.rawPassword}));
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Unable to reveal access password.');
    }
  };

  const handleChangeAdminPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlobalError(null);
    if (!admCurrentPwd || !admNewPwd || !admConfirmPwd) {
      setGlobalError('Enter current password, new password, and confirmation.');
      return;
    }
    if (admNewPwd !== admConfirmPwd) {
      setGlobalError('New admin password and confirmation do not match.');
      return;
    }
    setChangingAdmPwd(true);
    try {
      const res = await adminFetch<{
        success: boolean;
        message: string;
        token: string;
        session: AdminSession;
      }>('/api/admin/auth/change-password', {
        method: 'POST',
        body: {
          currentPassword: admCurrentPwd,
          newPassword: admNewPwd,
          confirmPassword: admConfirmPwd,
          newEmail: admNewEmail.trim() || undefined,
        },
      });
      soundEngine.play('keySuccess');
      setAdminToken(res.token);
      setAdminSession(res.session);
      setAdmCurrentPwd('');
      setAdmNewPwd('');
      setAdmConfirmPwd('');
      showToast(res.message || 'Administrator password updated cleanly.');
      await loadAllAdminData();
    } catch (err) {
      soundEngine.play('keyError');
      setGlobalError(err instanceof Error ? err.message : 'Failed to update admin login password.');
    } finally {
      setChangingAdmPwd(false);
    }
  };

  // --- User Mutation Handlers ---
  const requestConfirmation = (cfg: ConfirmDialogState) => {
    soundEngine.play('click');
    setConfirmState(cfg);
  };

  const handleSaveUserAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUserAssign) return;
    try {
      const body: Record<string, unknown> = {
        assignKeyId: assignKeyIdInput === '' ? null : assignKeyIdInput,
      };
      if (assignDaysInput === 'unlimited') body.expiresInDays = null;
      else if (assignDaysInput === 'custom' && assignCustomDateInput) {
        body.customExpiresAt = new Date(assignCustomDateInput).toISOString();
      } else if (assignDaysInput !== 'keep') {
        body.expiresInDays = Number(assignDaysInput);
      }

      await adminFetch(`/api/admin/users/${encodeURIComponent(editingUserAssign.id)}`, {
        method: 'PATCH',
        body,
      });
      soundEngine.play('keySuccess');
      setEditingUserAssign(null);
      showToast(`Updated key & expiration for ${editingUserAssign.email}.`);
      await loadAllAdminData();
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Failed to assign user key/expiration.');
    }
  };

  const filteredKeys = useMemo(() => {
    const q = keySearch.trim().toLowerCase();
    return keysList.filter((k) => {
      if (keyStatusFilter !== 'ALL' && k.status !== keyStatusFilter) return false;
      if (!q) return true;
      return (
        k.label.toLowerCase().includes(q) ||
        k.prefix.toLowerCase().includes(q) ||
        k.id.toLowerCase().includes(q) ||
        (k.boundEmail && k.boundEmail.toLowerCase().includes(q))
      );
    });
  }, [keysList, keySearch, keyStatusFilter]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return usersList.filter((u) => {
      if (userStatusFilter !== 'ALL' && u.computedStatus !== userStatusFilter) return false;
      if (!q) return true;
      return (
        u.email.toLowerCase().includes(q) ||
        u.name.toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q)
      );
    });
  }, [usersList, userSearch, userStatusFilter]);

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return auditLogs.filter((l) => {
      if (logTargetFilter !== 'ALL' && l.targetType !== logTargetFilter) return false;
      if (!q) return true;
      return (
        l.action.toLowerCase().includes(q) ||
        l.summary.toLowerCase().includes(q) ||
        l.actorEmail.toLowerCase().includes(q) ||
        (l.targetId && l.targetId.toLowerCase().includes(q))
      );
    });
  }, [auditLogs, logTargetFilter, logSearch]);

  // --- ADMIN AUTHENTICATION SCREEN (UNAUTHENTICATED) ---
  if (!adminToken || !adminSession) {
    return (
      <motion.div
        initial={{opacity: 0, y: 12}}
        animate={{opacity: 1, y: 0}}
        transition={{duration: 0.25}}
        className="space-y-4 pb-8"
      >
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              soundEngine.play('click');
              onClose();
            }}
            className="min-h-[44px] px-3.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-xs font-semibold text-zinc-200 inline-flex items-center gap-2 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Tools</span>
          </button>
          <span className="text-[11px] font-mono-tabular uppercase tracking-widest text-red-400">
            Protected Admin Gateway
          </span>
        </div>

        <div className="mx-auto max-w-md ra-glass rounded-3xl p-5 sm:p-6 space-y-5 relative overflow-hidden">
          <div className="flex items-center gap-3.5">
            <img
              src="/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg"
              alt="RA DRACO ADMIN"
              className="w-14 h-14 rounded-2xl object-contain bg-[#060608] border border-red-500/50 shadow-[0_0_20px_rgba(220,38,38,0.4)] shrink-0"
            />
            <div>
              <span className="text-[10px] font-mono-tabular uppercase tracking-[0.24em] text-red-300/85 block">
                RA DRACO X AI PRO
              </span>
              <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-wide text-white leading-tight">
                RA DRACO <span className="text-red-400">ADMIN</span>
              </h1>
              <p className="text-xs text-zinc-400">
                {bootstrapped
                  ? 'Sign in with authorized Administrator credentials'
                  : 'First-Run Setup: Create Master Administrator account'}
              </p>
            </div>
          </div>

          {authStatusLoading ? (
            <div className="space-y-3 py-4">
              <div className="h-11 rounded-xl bg-white/5 animate-pulse" />
              <div className="h-11 rounded-xl bg-white/5 animate-pulse" />
              <div className="h-11 rounded-xl bg-red-500/15 animate-pulse" />
            </div>
          ) : (
            <form onSubmit={handleAdminAuthSubmit} className="space-y-3.5">
              {authError && (
                <div className="rounded-xl bg-red-950/55 border border-red-500/50 p-3 text-xs text-red-200 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span>{authError}</span>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-mono-tabular uppercase tracking-wider text-zinc-400 mb-1">
                  Admin Email / Username {requiresEmail ? '*' : '(Optional)'}
                </label>
                <input
                  type="text"
                  autoComplete="username"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder={requiresEmail ? 'Enter configured ADMIN_EMAIL' : 'admin@radraco.pro'}
                  className="w-full h-11 px-3.5 rounded-xl bg-black/65 border border-white/15 text-sm text-white focus:outline-none focus:border-red-500"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-mono-tabular uppercase tracking-wider text-zinc-400">
                    Administrator Password
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowAuthPassword((v) => !v)}
                    className="min-h-[32px] px-2 text-[11px] text-zinc-400 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                  >
                    {showAuthPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    <span>{showAuthPassword ? 'Hide' : 'Show'}</span>
                  </button>
                </div>
                <input
                  type={showAuthPassword ? 'text' : 'password'}
                  autoComplete={bootstrapped ? 'current-password' : 'new-password'}
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder={bootstrapped ? 'Enter administrator password' : 'Create password (min 8 chars)'}
                  className="w-full h-11 px-3.5 rounded-xl bg-black/65 border border-white/15 text-sm text-white focus:outline-none focus:border-red-500"
                />
              </div>

              {!bootstrapped && (
                <div>
                  <label className="block text-[11px] font-mono-tabular uppercase tracking-wider text-zinc-400 mb-1">
                    Confirm Master Password
                  </label>
                  <input
                    type={showAuthPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={authConfirmPassword}
                    onChange={(e) => setAuthConfirmPassword(e.target.value)}
                    placeholder="Re-enter administrator password"
                    className="w-full h-11 px-3.5 rounded-xl bg-black/65 border border-white/15 text-sm text-white focus:outline-none focus:border-red-500"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authSubmitting}
                className="ra-btn-3d-red w-full h-12 rounded-xl text-sm font-bold tracking-wide text-white inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Shield className="w-4 h-4" />
                <span>
                  {authSubmitting
                    ? 'Verifying Credentials...'
                    : bootstrapped
                    ? 'Verify & Enter RA DRACO ADMIN'
                    : 'Initialize Admin Console'}
                </span>
              </button>
            </form>
          )}
        </div>
      </motion.div>
    );
  }

  const navTabs: Array<{id: AdminTab; label: string; Icon: React.ElementType}> = [
    {id: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard},
    {id: 'keys', label: 'Access Keys', Icon: KeyRound},
    {id: 'passwords', label: 'Passwords', Icon: Lock},
    {id: 'users', label: 'Users', Icon: Users},
    {id: 'logs', label: 'Audit Logs', Icon: History},
  ];

  // --- AUTHENTICATED RA DRACO ADMIN WORKSPACE ---
  return (
    <motion.div
      initial={{opacity: 0, y: 10}}
      animate={{opacity: 1, y: 0}}
      transition={{duration: 0.24}}
      className="space-y-4 pb-10"
    >
      {/* Top Admin Header */}
      <div className="ra-glass rounded-3xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            aria-label="Back to Tools"
            onClick={() => {
              soundEngine.play('click');
              onClose();
            }}
            className="w-11 h-11 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 flex items-center justify-center text-zinc-200 shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <img
            src="/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg"
            alt="RA DRACO ADMIN"
            className="w-11 h-11 rounded-xl object-contain bg-[#060608] border border-red-500/45 shrink-0"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="font-display text-xl sm:text-2xl font-extrabold tracking-wide text-white leading-none">
                RA DRACO <span className="text-red-400">ADMIN</span>
              </h1>
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-[10px] font-mono-tabular text-emerald-300">
                AUTHORIZED
              </span>
            </div>
            <p className="text-[11px] font-mono-tabular text-zinc-400 truncate mt-1">
              {adminSession.email} · Session expires in {countdownLabel}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              soundEngine.play('click');
              void loadAllAdminData();
            }}
            disabled={dataLoading}
            className="min-h-[44px] px-3.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${dataLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => void handleAdminLogout()}
            className="min-h-[44px] px-3.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-xs font-semibold text-red-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Logout</span>
          </button>
        </div>
      </div>

      {/* Admin Sub-Navigation Bar */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {navTabs.map((tab) => {
          const TabIcon = tab.Icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                soundEngine.play('click');
                setActiveTab(tab.id);
              }}
              className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer border transition-all ${
                active
                  ? 'bg-red-600/25 border-red-400/65 text-white shadow-[0_0_18px_rgba(220,38,38,0.25)]'
                  : 'bg-black/45 border-white/10 text-zinc-400 hover:text-white hover:border-white/20'
              }`}
            >
              <TabIcon className={`w-4 h-4 ${active ? 'text-red-400' : ''}`} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Toast & Global Error Banners */}
      {globalToast && (
        <div className="rounded-2xl bg-emerald-950/60 border border-emerald-500/45 px-4 py-2.5 text-xs text-emerald-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{globalToast}</span>
          </div>
          <button type="button" onClick={() => setGlobalToast(null)} className="text-emerald-300 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {globalError && (
        <div className="rounded-2xl bg-red-950/60 border border-red-500/50 px-4 py-3 text-xs text-red-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{globalError}</span>
          </div>
          <button type="button" onClick={() => setGlobalError(null)} className="text-red-300 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ================= TAB 1: DASHBOARD ================= */}
      {activeTab === 'dashboard' && (
        <div className="space-y-4">
          {dataLoading && !dashboard ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {Array.from({length: 8}).map((_, i) => (
                <div key={i} className="h-24 rounded-2xl bg-white/5 border border-white/10 animate-pulse" />
              ))}
            </div>
          ) : dashboard ? (
            <>
              {/* 8 Statistics Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  {label: 'Total Users', value: dashboard.stats.totalUsers, tone: 'text-white'},
                  {label: 'Active Users', value: dashboard.stats.activeUsers, tone: 'text-emerald-400'},
                  {
                    label: 'Inactive / Suspended',
                    value:
                      dashboard.stats.inactiveUsers +
                      (dashboard.stats.suspendedUsers || 0) +
                      (dashboard.stats.revokedUsers || 0),
                    tone: 'text-orange-300',
                  },
                  {label: 'Expired Users', value: dashboard.stats.expiredUsers, tone: 'text-amber-400'},
                  {label: 'Total Access Keys', value: dashboard.stats.totalKeys, tone: 'text-white'},
                  {label: 'Active Keys', value: dashboard.stats.activeKeys, tone: 'text-emerald-400'},
                  {label: 'Expired Keys', value: dashboard.stats.expiredKeys, tone: 'text-amber-400'},
                  {label: 'Active Passwords', value: dashboard.stats.activePasswords, tone: 'text-red-300'},
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="ra-glass-subtle rounded-2xl p-3.5 border border-white/10 flex flex-col justify-between"
                  >
                    <span className="text-[11px] uppercase tracking-wider text-zinc-400">{stat.label}</span>
                    <span className={`text-2xl font-mono-tabular font-extrabold mt-2 ${stat.tone}`}>
                      {stat.value}
                    </span>
                  </div>
                ))}
              </div>

              {/* Legacy Fallback Key Control */}
              <div className="ra-glass rounded-3xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-white">Default Fallback Access Keys</h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    When disabled, members can only enter using keys or access passwords created inside RA DRACO ADMIN.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    requestConfirmation({
                      title: dashboard.allowDefaultDemoKeys
                        ? 'Disable Fallback Demo Keys?'
                        : 'Enable Fallback Demo Keys?',
                      message: dashboard.allowDefaultDemoKeys
                        ? 'Members will strictly require Admin-issued Access Keys or Access Passwords.'
                        : 'Built-in fallback demo keys will be accepted again on User Panel.',
                      confirmLabel: dashboard.allowDefaultDemoKeys ? 'Disable Fallback Keys' : 'Enable Fallback Keys',
                      danger: dashboard.allowDefaultDemoKeys,
                      onConfirm: async () => {
                        await adminFetch('/api/admin/settings', {
                          method: 'PATCH',
                          body: {allowDefaultDemoKeys: !dashboard.allowDefaultDemoKeys},
                        });
                        showToast('Updated server access policy.');
                        await loadAllAdminData();
                      },
                    })
                  }
                  className={`min-h-[44px] px-4 rounded-xl text-xs font-bold border shrink-0 cursor-pointer ${
                    dashboard.allowDefaultDemoKeys
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                      : 'bg-red-500/15 text-red-200 border-red-500/40'
                  }`}
                >
                  {dashboard.allowDefaultDemoKeys ? 'FALLBACK KEYS: ON' : 'FALLBACK KEYS: OFF'}
                </button>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Recent User Registrations */}
                <div className="ra-glass rounded-3xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-white flex items-center gap-2">
                      <Users className="w-4 h-4 text-red-400" />
                      <span>Recent Registered Users</span>
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('users')}
                      className="text-xs text-red-300 hover:text-red-200 cursor-pointer"
                    >
                      View All
                    </button>
                  </div>
                  {dashboard.recentUsers.length === 0 ? (
                    <p className="text-xs text-zinc-400 py-4 text-center">No registered users yet.</p>
                  ) : (
                    <div className="divide-y divide-white/10">
                      {dashboard.recentUsers.slice(0, 5).map((u) => (
                        <div key={u.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <p className="font-semibold text-white truncate">{u.email}</p>
                            <p className="text-[11px] font-mono-tabular text-zinc-400">
                              Reg: {formatDateTime(u.registeredAt)} · {formatRemaining(u.remainingDays, u.accessExpiresAt)}
                            </p>
                          </div>
                          <span className={`px-2 py-0.5 rounded-md border text-[10px] font-mono-tabular ${statusTone(u.status)}`}>
                            {u.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Access Expiration Overview */}
                <div className="ra-glass rounded-3xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-white flex items-center gap-2">
                      <Clock className="w-4 h-4 text-red-400" />
                      <span>Access &amp; Credential Expirations</span>
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('keys')}
                      className="text-xs text-red-300 hover:text-red-200 cursor-pointer"
                    >
                      Manage Keys
                    </button>
                  </div>
                  {!dashboard.expiringAccessOverview || dashboard.expiringAccessOverview.length === 0 ? (
                    <p className="text-xs text-zinc-400 py-4 text-center">No timed credentials configured yet.</p>
                  ) : (
                    <div className="divide-y divide-white/10">
                      {dashboard.expiringAccessOverview.slice(0, 5).map((item) => (
                        <div key={`${item.type}-${item.id}`} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <p className="font-semibold text-white truncate">
                              [{item.type}] {item.label}
                            </p>
                            <p className="text-[11px] font-mono-tabular text-zinc-400">
                              Expires: {formatDateTime(item.expiresAt)}
                            </p>
                          </div>
                          <span className={`px-2 py-0.5 rounded-md border text-[10px] font-mono-tabular ${statusTone(item.status)}`}>
                            {formatRemaining(item.remainingDays, item.expiresAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Recent Key Changes & Admin Activities */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="ra-glass rounded-3xl p-4 space-y-3">
                  <h2 className="text-sm font-bold text-white flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-red-400" />
                    <span>Recent Access-Key &amp; Password Changes</span>
                  </h2>
                  {!dashboard.recentKeyEvents || dashboard.recentKeyEvents.length === 0 ? (
                    <p className="text-xs text-zinc-400 py-4 text-center">No key or password mutations logged yet.</p>
                  ) : (
                    <div className="divide-y divide-white/10">
                      {dashboard.recentKeyEvents.slice(0, 6).map((ev) => (
                        <div key={ev.id} className="py-2 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono-tabular font-bold text-red-300">{ev.action}</span>
                            <span className="text-[10px] font-mono-tabular text-zinc-400">{formatDateTime(ev.createdAt)}</span>
                          </div>
                          <p className="text-zinc-300 mt-0.5">{ev.summary}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="ra-glass rounded-3xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-white flex items-center gap-2">
                      <Activity className="w-4 h-4 text-red-400" />
                      <span>Recent Admin Activities</span>
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('logs')}
                      className="text-xs text-red-300 hover:text-red-200 cursor-pointer"
                    >
                      Full Log
                    </button>
                  </div>
                  {dashboard.recentAuditLogs.length === 0 ? (
                    <p className="text-xs text-zinc-400 py-4 text-center">No admin activity recorded yet.</p>
                  ) : (
                    <div className="divide-y divide-white/10">
                      {dashboard.recentAuditLogs.slice(0, 6).map((ev) => (
                        <div key={ev.id} className="py-2 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono-tabular font-bold text-white">{ev.action}</span>
                            <span className="text-[10px] font-mono-tabular text-zinc-400">{formatDateTime(ev.createdAt)}</span>
                          </div>
                          <p className="text-zinc-400 mt-0.5">{ev.summary}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* ================= TAB 2: ACCESS KEY MANAGEMENT ================= */}
      {activeTab === 'keys' && (
        <div className="space-y-4">
          {freshKeyBanner && (
            <div className="rounded-2xl bg-emerald-950/65 border border-emerald-400/50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <span className="text-[10px] font-mono-tabular uppercase tracking-wider text-emerald-300 block">
                  New / Updated Access Key Secret
                </span>
                <code className="text-sm sm:text-base font-mono-tabular font-bold text-white select-all">
                  {freshKeyBanner}
                </code>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopy(freshKeyBanner, 'fresh-key')}
                  className="min-h-[40px] px-3.5 rounded-xl bg-emerald-500/20 border border-emerald-400/50 text-xs font-bold text-emerald-100 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedId === 'fresh-key' ? 'Copied' : 'Copy Key'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFreshKeyBanner(null)}
                  className="w-10 h-10 rounded-xl bg-white/5 text-zinc-300 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Create / Issue Access Key Form */}
          <form onSubmit={handleGenerateKey} className="ra-glass rounded-3xl p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center gap-2">
              <Plus className="w-4 h-4 text-red-400" />
              <h2 className="text-sm font-bold text-white">Generate or Issue New Access Key</h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Member / Key Label *</label>
                <input
                  type="text"
                  required
                  value={newKeyLabel}
                  onChange={(e) => setNewKeyLabel(e.target.value)}
                  placeholder="e.g. VIP Trader #12"
                  className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">
                  Custom Key (leave empty to auto-generate)
                </label>
                <input
                  type="text"
                  value={newKeyCustom}
                  onChange={(e) => setNewKeyCustom(e.target.value)}
                  placeholder="Auto (RA-XXXX-XXXX-XXXX)"
                  className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs font-mono-tabular text-white focus:outline-none focus:border-red-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Validity Period</label>
                <select
                  value={newKeyDuration}
                  onChange={(e) => setNewKeyDuration(e.target.value as typeof newKeyDuration)}
                  className="w-full h-11 px-3 rounded-xl bg-black/80 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                >
                  <option value="7">7 Days</option>
                  <option value="15">15 Days</option>
                  <option value="30">30 Days</option>
                  <option value="60">60 Days</option>
                  <option value="custom">Custom Date</option>
                  <option value="unlimited">Unlimited</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">
                  Assign to Gmail (optional)
                </label>
                <input
                  type="email"
                  value={newKeyAssignEmail}
                  onChange={(e) => setNewKeyAssignEmail(e.target.value)}
                  placeholder="user@gmail.com"
                  className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                />
              </div>
            </div>

            {newKeyDuration === 'custom' && (
              <div className="max-w-xs">
                <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Custom Expiration Date/Time</label>
                <input
                  type="datetime-local"
                  value={newKeyCustomDate}
                  onChange={(e) => setNewKeyCustomDate(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={creatingKey}
              className="ra-btn-3d-red min-h-[44px] px-5 rounded-xl text-xs font-bold text-white inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <KeyRound className="w-4 h-4" />
              <span>{creatingKey ? 'Issuing Key...' : 'Generate Access Key'}</span>
            </button>
          </form>

          {/* Search & Status Filter */}
          <div className="ra-glass rounded-3xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={keySearch}
                  onChange={(e) => setKeySearch(e.target.value)}
                  placeholder="Search by label, prefix, ID, or assigned Gmail..."
                  className="w-full h-11 pl-9 pr-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                />
              </div>
              <select
                value={keyStatusFilter}
                onChange={(e) => setKeyStatusFilter(e.target.value)}
                className="h-11 px-3.5 rounded-xl bg-black/80 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
              >
                <option value="ALL">All Statuses ({keysList.length})</option>
                <option value="ACTIVE">Active</option>
                <option value="EXPIRED">Expired</option>
                <option value="REVOKED">Revoked</option>
                <option value="INACTIVE">Inactive</option>
              </select>
            </div>

            {filteredKeys.length === 0 ? (
              <div className="py-8 text-center text-xs text-zinc-400">
                No access keys match the selected search or status filter.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredKeys.map((k) => {
                  const revealed = revealedKeys[k.id];
                  return (
                    <div
                      key={k.id}
                      className="rounded-2xl bg-black/50 border border-white/10 p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-white">{k.label}</span>
                          <span className={`px-2 py-0.5 rounded-md border text-[10px] font-mono-tabular ${statusTone(k.status)}`}>
                            {k.status}
                          </span>
                          <code className="px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-xs font-mono-tabular text-red-200 select-all">
                            {revealed || k.prefix}
                          </code>
                        </div>
                        <p className="text-[11px] font-mono-tabular text-zinc-400 flex flex-wrap gap-x-3 gap-y-0.5">
                          <span>Assigned: {k.boundEmail || 'Unbound'}</span>
                          <span>Created: {formatDateTime(k.createdAt)}</span>
                          <span>Expiry: {formatRemaining(k.remainingDays, k.expiresAt)}</span>
                          <span>Last Used: {formatDateTime(k.lastUsedAt)}</span>
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {k.canReveal && (
                          <button
                            type="button"
                            onClick={() => void handleRevealKey(k.id)}
                            className="min-h-[38px] px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            <span>{revealed ? 'Mask' : 'Reveal'}</span>
                          </button>
                        )}
                        {revealed && (
                          <button
                            type="button"
                            onClick={() => void handleCopy(revealed, `key-${k.id}`)}
                            className="min-h-[38px] px-3 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            <span>{copiedId === `key-${k.id}` ? 'Copied' : 'Copy'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingKey(k);
                            setEditKeyLabel(k.label);
                            setEditKeyValue('');
                            setEditKeyDuration('keep');
                          }}
                          className="min-h-[38px] px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs text-zinc-200 cursor-pointer"
                        >
                          Change Key
                        </button>
                        {!k.revoked && (
                          <button
                            type="button"
                            onClick={() =>
                              requestConfirmation({
                                title: k.active ? 'Deactivate Access Key?' : 'Activate Access Key?',
                                message: `Key "${k.label}" (${k.prefix}) will be ${k.active ? 'disabled immediately' : 're-activated'}.`,
                                confirmLabel: k.active ? 'Deactivate' : 'Activate',
                                danger: k.active,
                                onConfirm: async () => {
                                  await adminFetch(`/api/admin/keys/${encodeURIComponent(k.id)}`, {
                                    method: 'PATCH',
                                    body: {active: !k.active},
                                  });
                                  showToast(`Key ${!k.active ? 'activated' : 'deactivated'}.`);
                                  await loadAllAdminData();
                                },
                              })
                            }
                            className="min-h-[38px] px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs text-zinc-200 cursor-pointer"
                          >
                            {k.active ? 'Deactivate' : 'Activate'}
                          </button>
                        )}
                        {!k.revoked && (
                          <button
                            type="button"
                            onClick={() =>
                              requestConfirmation({
                                title: 'Revoke Access Key?',
                                message: `Revoking "${k.label}" immediately blocks any member session using it.`,
                                confirmLabel: 'Revoke Key',
                                danger: true,
                                onConfirm: async () => {
                                  await adminFetch(`/api/admin/keys/${encodeURIComponent(k.id)}`, {
                                    method: 'PATCH',
                                    body: {revoke: true},
                                  });
                                  showToast(`Revoked key "${k.label}".`);
                                  await loadAllAdminData();
                                },
                              })
                            }
                            className="min-h-[38px] px-3 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-xs text-red-200 cursor-pointer"
                          >
                            Revoke
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Delete key ${k.label}`}
                          onClick={() =>
                            requestConfirmation({
                              title: 'Delete Key Permanently?',
                              message: `This permanently deletes "${k.label}".`,
                              confirmLabel: 'Delete Key',
                              danger: true,
                              onConfirm: async () => {
                                await adminFetch(`/api/admin/keys/${encodeURIComponent(k.id)}`, {method: 'DELETE'});
                                showToast(`Deleted key "${k.label}".`);
                                await loadAllAdminData();
                              },
                            })
                          }
                          className="min-h-[38px] px-2.5 rounded-lg bg-red-950/50 hover:bg-red-900/60 border border-red-500/35 text-xs text-red-300 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================= TAB 3: PASSWORDS & EXPIRATION ================= */}
      {activeTab === 'passwords' && (
        <div className="space-y-4">
          {freshPasswordBanner && (
            <div className="rounded-2xl bg-emerald-950/65 border border-emerald-400/50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <span className="text-[10px] font-mono-tabular uppercase tracking-wider text-emerald-300 block">
                  New User Panel Access Password
                </span>
                <code className="text-sm sm:text-base font-mono-tabular font-bold text-white select-all">
                  {freshPasswordBanner}
                </code>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopy(freshPasswordBanner, 'fresh-pwd')}
                  className="min-h-[40px] px-3.5 rounded-xl bg-emerald-500/20 border border-emerald-400/50 text-xs font-bold text-emerald-100 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedId === 'fresh-pwd' ? 'Copied' : 'Copy Password'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFreshPasswordBanner(null)}
                  className="w-10 h-10 rounded-xl bg-white/5 text-zinc-300 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Category A: User Panel Access Password */}
            <form onSubmit={handleCreateUserPassword} className="ra-glass rounded-3xl p-4 sm:p-5 space-y-3.5">
              <div>
                <span className="text-[10px] font-mono-tabular uppercase tracking-widest text-red-300">
                  Category A · Member Entry Gate
                </span>
                <h2 className="text-base font-bold text-white mt-0.5">
                  User Panel Access Password &amp; Expiration
                </h2>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Password Label</label>
                  <input
                    type="text"
                    value={pwdLabel}
                    onChange={(e) => setPwdLabel(e.target.value)}
                    placeholder="Member VIP Access Password"
                    className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">
                    Access Password (leave blank to auto-generate)
                  </label>
                  <input
                    type="text"
                    value={pwdValue}
                    onChange={(e) => setPwdValue(e.target.value)}
                    placeholder="Auto (RADRACO-XXXX-XXXXXX)"
                    className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs font-mono-tabular text-white focus:outline-none focus:border-red-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Server Validity Duration</label>
                  <select
                    value={pwdDuration}
                    onChange={(e) => setPwdDuration(e.target.value as typeof pwdDuration)}
                    className="w-full h-11 px-3 rounded-xl bg-black/80 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                  >
                    <option value="7">7 Days</option>
                    <option value="15">15 Days</option>
                    <option value="30">30 Days</option>
                    <option value="60">60 Days</option>
                    <option value="custom">Custom Expiration Date</option>
                    <option value="unlimited">Unlimited</option>
                  </select>
                </div>

                {pwdDuration === 'custom' && (
                  <div>
                    <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Custom Expiration Date/Time</label>
                    <input
                      type="datetime-local"
                      value={pwdCustomDate}
                      onChange={(e) => setPwdCustomDate(e.target.value)}
                      className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                    />
                  </div>
                )}

                <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={pwdReplacePrev}
                    onChange={(e) => setPwdReplacePrev(e.target.checked)}
                    className="accent-red-500 w-4 h-4"
                  />
                  <span>Replace &amp; revoke previous active User Panel passwords</span>
                </label>
              </div>

              <button
                type="submit"
                disabled={creatingPwd}
                className="ra-btn-3d-red w-full h-11 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50"
              >
                {creatingPwd ? 'Creating Access Password...' : 'Set / Generate User Access Password'}
              </button>
            </form>

            {/* Category B: Admin Login Password */}
            <form onSubmit={handleChangeAdminPassword} className="ra-glass rounded-3xl p-4 sm:p-5 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-[10px] font-mono-tabular uppercase tracking-widest text-red-300">
                    Category B · Administrator Security
                  </span>
                  <h2 className="text-base font-bold text-white mt-0.5">Change Admin Login Password</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAdmPwd((v) => !v)}
                  className="text-xs text-zinc-400 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                >
                  {showAdmPwd ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  <span>{showAdmPwd ? 'Hide' : 'Show'}</span>
                </button>
              </div>

              {envConfigured ? (
                <div className="rounded-2xl bg-amber-950/45 border border-amber-500/40 p-3.5 text-xs text-amber-200">
                  Administrator password is locked via server environment Secrets (<code>ADMIN_PASSWORD</code>). Update the server Secret to modify it.
                </div>
              ) : (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Admin Email / Username</label>
                    <input
                      type="text"
                      value={admNewEmail}
                      onChange={(e) => setAdmNewEmail(e.target.value)}
                      placeholder={adminSession.email}
                      className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Current Admin Password *</label>
                    <input
                      type={showAdmPwd ? 'text' : 'password'}
                      value={admCurrentPwd}
                      onChange={(e) => setAdmCurrentPwd(e.target.value)}
                      placeholder="Verify current password"
                      className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">New Admin Password (min 8 chars) *</label>
                    <input
                      type={showAdmPwd ? 'text' : 'password'}
                      value={admNewPwd}
                      onChange={(e) => setAdmNewPwd(e.target.value)}
                      placeholder="Strong new admin password"
                      className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Confirm New Password *</label>
                    <input
                      type={showAdmPwd ? 'text' : 'password'}
                      value={admConfirmPwd}
                      onChange={(e) => setAdmConfirmPwd(e.target.value)}
                      placeholder="Re-enter new admin password"
                      className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={changingAdmPwd}
                    className="ra-btn-3d-dark w-full h-11 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                  >
                    {changingAdmPwd ? 'Updating & Rotating Session...' : 'Update Admin Login Password'}
                  </button>
                </div>
              )}
            </form>
          </div>

          {/* Active & Historical User Panel Access Passwords Table */}
          <div className="ra-glass rounded-3xl p-4 space-y-3">
            <h3 className="text-sm font-bold text-white">Issued User Panel Access Passwords</h3>
            {passwordsList.length === 0 ? (
              <p className="text-xs text-zinc-400 py-6 text-center">No User Panel access passwords issued yet.</p>
            ) : (
              <div className="space-y-2.5">
                {passwordsList.map((p) => {
                  const revealed = revealedPasswords[p.id];
                  return (
                    <div
                      key={p.id}
                      className="rounded-2xl bg-black/50 border border-white/10 p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-white">{p.label}</span>
                          <span className={`px-2 py-0.5 rounded-md border text-[10px] font-mono-tabular ${statusTone(p.status)}`}>
                            {p.status}
                          </span>
                          <code className="px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-xs font-mono-tabular text-red-200 select-all">
                            {revealed || p.prefix}
                          </code>
                        </div>
                        <p className="text-[11px] font-mono-tabular text-zinc-400 flex flex-wrap gap-x-3 gap-y-0.5">
                          <span>Created: {formatDateTime(p.createdAt)}</span>
                          <span>Expires: {p.expiresAt ? formatDateTime(p.expiresAt) : 'Unlimited'}</span>
                          <span>Validity: {formatRemaining(p.remainingDays, p.expiresAt)}</span>
                          <span>Uses: {p.usageCount}</span>
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {p.canReveal && (
                          <button
                            type="button"
                            onClick={() => void handleRevealPassword(p.id)}
                            className="min-h-[38px] px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            <span>{revealed ? 'Mask' : 'Reveal'}</span>
                          </button>
                        )}
                        {revealed && (
                          <button
                            type="button"
                            onClick={() => void handleCopy(revealed, `pwd-${p.id}`)}
                            className="min-h-[38px] px-3 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            <span>{copiedId === `pwd-${p.id}` ? 'Copied' : 'Copy'}</span>
                          </button>
                        )}
                        {!p.revoked && (
                          <button
                            type="button"
                            onClick={() =>
                              requestConfirmation({
                                title: 'Extend Validity +30 Days?',
                                message: `Extend "${p.label}" expiration by 30 days from now on the server clock.`,
                                confirmLabel: 'Extend 30 Days',
                                onConfirm: async () => {
                                  await adminFetch(`/api/admin/passwords/${encodeURIComponent(p.id)}`, {
                                    method: 'PATCH',
                                    body: {durationDays: 30, active: true, revoke: false},
                                  });
                                  showToast('Password validity extended by 30 days.');
                                  await loadAllAdminData();
                                },
                              })
                            }
                            className="min-h-[38px] px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs text-zinc-200 cursor-pointer"
                          >
                            +30d
                          </button>
                        )}
                        {!p.revoked && (
                          <button
                            type="button"
                            onClick={() =>
                              requestConfirmation({
                                title: 'Revoke Access Password?',
                                message: `Members using "${p.label}" will lose terminal access immediately.`,
                                confirmLabel: 'Revoke Password',
                                danger: true,
                                onConfirm: async () => {
                                  await adminFetch(`/api/admin/passwords/${encodeURIComponent(p.id)}`, {
                                    method: 'PATCH',
                                    body: {revoke: true},
                                  });
                                  showToast('Access password revoked.');
                                  await loadAllAdminData();
                                },
                              })
                            }
                            className="min-h-[38px] px-3 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-xs text-red-200 cursor-pointer"
                          >
                            Revoke
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Delete password ${p.label}`}
                          onClick={() =>
                            requestConfirmation({
                              title: 'Delete Access Password?',
                              message: `Permanently delete "${p.label}"?`,
                              confirmLabel: 'Delete',
                              danger: true,
                              onConfirm: async () => {
                                await adminFetch(`/api/admin/passwords/${encodeURIComponent(p.id)}`, {
                                  method: 'DELETE',
                                });
                                showToast('Access password deleted.');
                                await loadAllAdminData();
                              },
                            })
                          }
                          className="min-h-[38px] px-2.5 rounded-lg bg-red-950/50 hover:bg-red-900/60 border border-red-500/35 text-xs text-red-300 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================= TAB 4: USERS MANAGEMENT ================= */}
      {activeTab === 'users' && (
        <div className="ra-glass rounded-3xl p-4 space-y-3.5">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search by Gmail address, name, or User ID..."
                className="w-full h-11 pl-9 pr-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
              />
            </div>
            <select
              value={userStatusFilter}
              onChange={(e) => setUserStatusFilter(e.target.value)}
              className="h-11 px-3.5 rounded-xl bg-black/80 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
            >
              <option value="ALL">All Users ({usersList.length})</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
              <option value="SUSPENDED">Suspended</option>
              <option value="EXPIRED">Expired</option>
              <option value="REVOKED">Revoked</option>
            </select>
          </div>

          {filteredUsers.length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-400">
              No registered accounts match your current search or filter.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredUsers.map((u) => (
                <div
                  key={u.id}
                  className="rounded-2xl bg-black/50 border border-white/10 p-3.5 flex flex-col xl:flex-row xl:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-white truncate">{u.email}</span>
                      <span className={`px-2 py-0.5 rounded-md border text-[10px] font-mono-tabular ${statusTone(u.computedStatus)}`}>
                        {u.computedStatus}
                      </span>
                      <span className="text-[10px] font-mono-tabular text-zinc-400">
                        Signals: {u.signalCount}
                      </span>
                    </div>
                    <p className="text-[11px] font-mono-tabular text-zinc-400 flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>ID: {u.id.slice(0, 12)}...</span>
                      <span>Key: {u.assignedKeyLabel ? `${u.assignedKeyLabel} (${u.keyStatus})` : 'None'}</span>
                      <span>Registered: {formatDateTime(u.registeredAt)}</span>
                      <span>Last Login: {formatDateTime(u.lastLoginAt)}</span>
                      <span>Expiry: {formatRemaining(u.remainingDays, u.accessExpiresAt)}</span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        soundEngine.play('click');
                        setSelectedUserDetail(u);
                      }}
                      className="min-h-[38px] px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs text-zinc-200 cursor-pointer"
                    >
                      Details
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        soundEngine.play('click');
                        setEditingUserAssign(u);
                        setAssignKeyIdInput(u.assignedKeyId || '');
                        setAssignDaysInput('keep');
                        setAssignCustomDateInput('');
                      }}
                      className="min-h-[38px] px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs text-zinc-200 cursor-pointer"
                    >
                      Key &amp; Expiry
                    </button>

                    {u.computedStatus !== 'ACTIVE' ? (
                      <button
                        type="button"
                        onClick={() =>
                          requestConfirmation({
                            title: u.status === 'SUSPENDED' || u.status === 'REVOKED' ? 'Restore User Access?' : 'Activate User?',
                            message: `Restore ACTIVE terminal access for ${u.email}?`,
                            confirmLabel: u.status === 'SUSPENDED' || u.status === 'REVOKED' ? 'Restore User' : 'Activate User',
                            onConfirm: async () => {
                              await adminFetch(`/api/admin/users/${encodeURIComponent(u.id)}`, {
                                method: 'PATCH',
                                body: {status: 'ACTIVE'},
                              });
                              showToast(`Restored access for ${u.email}.`);
                              await loadAllAdminData();
                            },
                          })
                        }
                        className="min-h-[38px] px-3 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-xs text-emerald-200 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>{u.status === 'SUSPENDED' || u.status === 'REVOKED' ? 'Restore' : 'Activate'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          requestConfirmation({
                            title: 'Deactivate User Account?',
                            message: `${u.email} will be blocked until re-activated by an administrator.`,
                            confirmLabel: 'Deactivate',
                            danger: true,
                            onConfirm: async () => {
                              await adminFetch(`/api/admin/users/${encodeURIComponent(u.id)}`, {
                                method: 'PATCH',
                                body: {status: 'INACTIVE'},
                              });
                              showToast(`Deactivated ${u.email}.`);
                              await loadAllAdminData();
                            },
                          })
                        }
                        className="min-h-[38px] px-3 rounded-lg bg-zinc-700/35 hover:bg-zinc-700/55 border border-zinc-500/40 text-xs text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <UserMinus className="w-3.5 h-3.5" />
                        <span>Deactivate</span>
                      </button>
                    )}

                    {u.status !== 'SUSPENDED' && (
                      <button
                        type="button"
                        onClick={() =>
                          requestConfirmation({
                            title: 'Suspend User Account?',
                            message: `Temporarily suspend ${u.email}? All active requests will receive HTTP 403 immediately.`,
                            confirmLabel: 'Suspend User',
                            danger: true,
                            onConfirm: async () => {
                              await adminFetch(`/api/admin/users/${encodeURIComponent(u.id)}`, {
                                method: 'PATCH',
                                body: {status: 'SUSPENDED'},
                              });
                              showToast(`Suspended ${u.email}.`);
                              await loadAllAdminData();
                            },
                          })
                        }
                        className="min-h-[38px] px-3 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-xs text-orange-200 cursor-pointer"
                      >
                        Suspend
                      </button>
                    )}

                    {u.status !== 'REVOKED' && (
                      <button
                        type="button"
                        onClick={() =>
                          requestConfirmation({
                            title: 'Revoke User Access?',
                            message: `Permanently revoke access for ${u.email}?`,
                            confirmLabel: 'Revoke Access',
                            danger: true,
                            onConfirm: async () => {
                              await adminFetch(`/api/admin/users/${encodeURIComponent(u.id)}`, {
                                method: 'PATCH',
                                body: {status: 'REVOKED'},
                              });
                              showToast(`Revoked ${u.email}.`);
                              await loadAllAdminData();
                            },
                          })
                        }
                        className="min-h-[38px] px-3 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-xs text-red-200 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <UserX className="w-3.5 h-3.5" />
                        <span>Revoke</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 5: AUDIT LOGS ================= */}
      {activeTab === 'logs' && (
        <div className="ra-glass rounded-3xl p-4 space-y-3.5">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Search action type, summary, actor, or target ID..."
                className="w-full h-11 pl-9 pr-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
              />
            </div>
            <select
              value={logTargetFilter}
              onChange={(e) => setLogTargetFilter(e.target.value)}
              className="h-11 px-3.5 rounded-xl bg-black/80 border border-white/15 text-xs text-white focus:outline-none focus:border-red-500"
            >
              <option value="ALL">All Categories ({auditLogs.length})</option>
              <option value="ADMIN">Admin Auth</option>
              <option value="KEY">Access Keys</option>
              <option value="PASSWORD">Passwords</option>
              <option value="USER">Users</option>
              <option value="SYSTEM">System</option>
            </select>
          </div>

          {filteredLogs.length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-400">
              No audit log entries match your filter.
            </div>
          ) : (
            <div className="divide-y divide-white/10">
              {filteredLogs.map((log) => (
                <div key={log.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono-tabular font-bold text-red-300">{log.action}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono-tabular border ${
                          log.status === 'FAILED'
                            ? 'bg-red-500/20 text-red-200 border-red-500/40'
                            : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                        }`}
                      >
                        {log.status || 'SUCCESS'}
                      </span>
                      <span className="text-[10px] font-mono-tabular text-zinc-400">
                        Actor: {log.actorEmail} ({log.actorId || 'admin-owner'})
                      </span>
                      {log.targetId && (
                        <span className="text-[10px] font-mono-tabular text-zinc-500">
                          Target: {log.targetId.slice(0, 12)}
                        </span>
                      )}
                    </div>
                    <p className="text-zinc-200">{log.summary}</p>
                  </div>
                  <span className="text-[11px] font-mono-tabular text-zinc-400 shrink-0">
                    {formatDateTime(log.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================= EDIT KEY MODAL ================= */}
      {editingKey && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setEditingKey(null)}
        >
          <form
            onSubmit={handleSaveEditKey}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md ra-glass rounded-3xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Change Key: {editingKey.label}</h3>
              <button type="button" onClick={() => setEditingKey(null)} className="text-zinc-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Label</label>
                <input
                  type="text"
                  value={editKeyLabel}
                  onChange={(e) => setEditKeyLabel(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">
                  New Secret Key (leave blank to keep existing key)
                </label>
                <input
                  type="text"
                  value={editKeyValue}
                  onChange={(e) => setEditKeyValue(e.target.value)}
                  placeholder="Enter replacement key (6-64 chars)"
                  className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Update Validity</label>
                <select
                  value={editKeyDuration}
                  onChange={(e) => setEditKeyDuration(e.target.value as typeof editKeyDuration)}
                  className="w-full h-11 px-3 rounded-xl bg-black/80 border border-white/15 text-xs text-white"
                >
                  <option value="keep">Keep Current Expiration</option>
                  <option value="7">Reset to 7 Days</option>
                  <option value="15">Reset to 15 Days</option>
                  <option value="30">Reset to 30 Days</option>
                  <option value="60">Reset to 60 Days</option>
                  <option value="unlimited">Unlimited</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingKey(null)}
                className="min-h-[42px] px-4 rounded-xl bg-white/5 text-xs text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button type="submit" className="ra-btn-3d-red min-h-[42px] px-5 rounded-xl text-xs font-bold text-white cursor-pointer">
                Save Key Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================= USER DETAILS MODAL ================= */}
      {selectedUserDetail && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setSelectedUserDetail(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md ra-glass rounded-3xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">User Account Details</h3>
              <button type="button" onClick={() => setSelectedUserDetail(null)} className="text-zinc-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="rounded-2xl bg-black/55 border border-white/10 p-3.5 text-xs font-mono-tabular space-y-2">
              <div className="flex justify-between gap-2">
                <span className="text-zinc-400">User ID</span>
                <button
                  type="button"
                  onClick={() => void handleCopy(selectedUserDetail.id, 'usr-id')}
                  className="text-white hover:text-red-300 truncate max-w-[210px] cursor-pointer"
                >
                  {selectedUserDetail.id}
                </button>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-zinc-400">Gmail</span>
                <span className="text-white truncate">{selectedUserDetail.email}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-zinc-400">Status</span>
                <span className="text-white">{selectedUserDetail.computedStatus}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-zinc-400">Assigned Key</span>
                <span className="text-white">{selectedUserDetail.assignedKeyLabel || 'None'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-zinc-400">Registered</span>
                <span className="text-zinc-300">{formatDateTime(selectedUserDetail.registeredAt)}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-zinc-400">Last Login</span>
                <span className="text-zinc-300">{formatDateTime(selectedUserDetail.lastLoginAt)}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-zinc-400">Access Expiration</span>
                <span className="text-zinc-300">
                  {selectedUserDetail.accessExpiresAt ? formatDateTime(selectedUserDetail.accessExpiresAt) : 'Unlimited'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-zinc-400">Private Signals</span>
                <span className="text-emerald-300">{selectedUserDetail.signalCount}</span>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedUserDetail(null)}
                className="min-h-[42px] px-4 rounded-xl bg-white/10 text-xs font-bold text-white cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================= ASSIGN KEY / EXPIRY TO USER MODAL ================= */}
      {editingUserAssign && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setEditingUserAssign(null)}
        >
          <form
            onSubmit={handleSaveUserAssignment}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md ra-glass rounded-3xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white truncate">Assign Key: {editingUserAssign.email}</h3>
              <button type="button" onClick={() => setEditingUserAssign(null)} className="text-zinc-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Assign Access Key</label>
                <select
                  value={assignKeyIdInput}
                  onChange={(e) => setAssignKeyIdInput(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-black/80 border border-white/15 text-xs text-white"
                >
                  <option value="">No Personal Key Assigned</option>
                  {keysList.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label} ({k.prefix}) — {k.status}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Account Access Expiration</label>
                <select
                  value={assignDaysInput}
                  onChange={(e) => setAssignDaysInput(e.target.value as typeof assignDaysInput)}
                  className="w-full h-11 px-3 rounded-xl bg-black/80 border border-white/15 text-xs text-white"
                >
                  <option value="keep">Keep Current / Sync From Key</option>
                  <option value="7">7 Days</option>
                  <option value="15">15 Days</option>
                  <option value="30">30 Days</option>
                  <option value="60">60 Days</option>
                  <option value="custom">Custom Expiration Date</option>
                  <option value="unlimited">Unlimited Access</option>
                </select>
              </div>
              {assignDaysInput === 'custom' && (
                <div>
                  <label className="block text-[11px] font-mono-tabular text-zinc-400 mb-1">Custom Date/Time</label>
                  <input
                    type="datetime-local"
                    value={assignCustomDateInput}
                    onChange={(e) => setAssignCustomDateInput(e.target.value)}
                    className="w-full h-11 px-3 rounded-xl bg-black/60 border border-white/15 text-xs text-white"
                  />
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingUserAssign(null)}
                className="min-h-[42px] px-4 rounded-xl bg-white/5 text-xs text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button type="submit" className="ra-btn-3d-red min-h-[42px] px-5 rounded-xl text-xs font-bold text-white cursor-pointer">
                Save Assignment
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================= CONFIRMATION DIALOG ================= */}
      {confirmState && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !confirmBusy && setConfirmState(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm ra-glass rounded-3xl p-5 space-y-4 border border-red-500/45"
          >
            <div className="flex items-start gap-3">
              <ShieldCheck className={`w-6 h-6 shrink-0 ${confirmState.danger ? 'text-red-400' : 'text-emerald-400'}`} />
              <div>
                <h3 className="text-base font-bold text-white">{confirmState.title}</h3>
                <p className="text-xs text-zinc-300 mt-1">{confirmState.message}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmState(null)}
                className="min-h-[42px] px-4 rounded-xl bg-white/5 text-xs text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => {
                  setConfirmBusy(true);
                  void confirmState
                    .onConfirm()
                    .catch((err) => setGlobalError(err instanceof Error ? err.message : 'Operation failed.'))
                    .finally(() => {
                      setConfirmBusy(false);
                      setConfirmState(null);
                    });
                }}
                className={`min-h-[42px] px-4 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50 ${
                  confirmState.danger ? 'ra-btn-3d-red' : 'bg-emerald-600 hover:bg-emerald-500'
                }`}
              >
                {confirmBusy ? 'Applying...' : confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </motion.div>
  );
};
