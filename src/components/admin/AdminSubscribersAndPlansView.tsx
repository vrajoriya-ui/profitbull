import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CircleUser,
  ClipboardCheck,
  CreditCard,
  Eye,
  EyeOff,
  Globe2,
  History,
  KeyRound,
  LogOut,
  Plus,
  Search,
  ShieldCheck,
  Target,
  UserCheck,
  UserX,
  X,
  XCircle,
} from 'lucide-react';
import { IconBadge, PB_ICON_STROKE } from '../ui/PremiumIcon';
import {
  AdminDashboardData,
  AdminFOMonitorOverview,
  ApprovedEmailRecord,
  SubscriptionPlanCode,
  SubscriptionRequestRecord,
} from '../../types/scanner';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import {
  ConfirmDialogState,
  ToggleSwitch,
  formatDateShort,
  formatDateTimeShort,
  formatInrCompact,
} from './AdminConsoleShared';
import { writeSubscriberExecutionStateFromAdmin } from '../../services/firebaseConfigService';
import {
  AdminProfitLockOverrideModal,
  AdminProfitLockTargetSubscriber,
} from './AdminProfitLockOverrideModal';

interface AdminSubscribersAndPlansViewProps {
  section: 'subscribers' | 'plans';
  initialSubTab?: 'directory' | 'approvals';
  data: AdminDashboardData | null;
  foOverview?: AdminFOMonitorOverview | null;
  loading: boolean;
  onDataUpdated: (next: AdminDashboardData) => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
  onViewSubscriberTrades: (subscriberId: string, label: string) => void;
}

export const AdminSubscribersAndPlansView: React.FC<AdminSubscribersAndPlansViewProps> = ({
  section,
  initialSubTab = 'directory',
  data,
  foOverview,
  loading,
  onDataUpdated,
  onNotify,
  onConfirm,
  onViewSubscriberTrades,
}) => {
  const [subTab, setSubTab] = useState<'directory' | 'approvals'>(initialSubTab);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'PENDING' | 'EXPIRED' | 'DEACTIVATED'>('ALL');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Add subscriber quick form
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newMobile, setNewMobile] = useState('');
  const [newPlan, setNewPlan] = useState<SubscriptionPlanCode>('MONTHLY');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [addingSub, setAddingSub] = useState(false);

  // Admin Set / Reset Subscriber Password Modal state
  const [passwordModalTarget, setPasswordModalTarget] = useState<ApprovedEmailRecord | null>(null);
  const [modalPassword, setModalPassword] = useState('');
  const [modalPasswordConfirm, setModalPasswordConfirm] = useState('');
  const [showModalPassword, setShowModalPassword] = useState(false);
  const [passwordModalError, setPasswordModalError] = useState<string | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);

  const openPasswordModal = (rec: ApprovedEmailRecord) => {
    setPasswordModalTarget(rec);
    setModalPassword('');
    setModalPasswordConfirm('');
    setShowModalPassword(false);
    setPasswordModalError(null);
  };

  const closePasswordModal = () => {
    if (savingPassword) return;
    setPasswordModalTarget(null);
    setModalPassword('');
    setModalPasswordConfirm('');
    setPasswordModalError(null);
  };

  const handleSaveSubscriberPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordModalTarget) return;
    if (modalPassword.trim().length < 6) {
      setPasswordModalError('Password must be at least 6 characters long.');
      return;
    }
    if (modalPassword !== modalPasswordConfirm) {
      setPasswordModalError('Passwords do not match.');
      return;
    }

    setSavingPassword(true);
    setPasswordModalError(null);
    try {
      const res = await authFetch(
        `/api/admin/subscribers/${encodeURIComponent(passwordModalTarget.id)}/password`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: modalPassword }),
        }
      );
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Could not save subscriber password.');
      }
      if (json.dashboard) onDataUpdated(json.dashboard);
      const label =
        passwordModalTarget.fullName ||
        passwordModalTarget.mobileNumber ||
        passwordModalTarget.email;
      onNotify(
        'success',
        `${passwordModalTarget.hasPassword ? 'Reset' : 'Set'} password for ${label}. Saved securely to Firestore.`
      );
      setPasswordModalTarget(null);
      setModalPassword('');
      setModalPasswordConfirm('');
    } catch (err: any) {
      setPasswordModalError(err?.message || 'Failed to update subscriber password.');
    } finally {
      setSavingPassword(false);
    }
  };

  // Profit Lock & Dynamic TSL Override / Global Defaults Modal state
  const [profitLockModalOpen, setProfitLockModalOpen] = useState(false);
  const [profitLockModalMode, setProfitLockModalMode] = useState<'SUBSCRIBER' | 'GLOBAL'>('GLOBAL');
  const [profitLockTargetSub, setProfitLockTargetSub] =
    useState<AdminProfitLockTargetSubscriber | null>(null);

  // Admin "Test Proxy & 1-Lot Verification" modal state
  const [proxyTestResult, setProxyTestResult] = useState<{
    open: boolean;
    loading: boolean;
    targetLabel: string;
    data: any | null;
    error: string | null;
  }>({ open: false, loading: false, targetLabel: '', data: null, error: null });

  const handleTestProxyAndOneLot = async (rec: ApprovedEmailRecord) => {
    const label = rec.fullName || rec.mobileNumber || rec.email;
    setProxyTestResult({
      open: true,
      loading: true,
      targetLabel: label,
      data: null,
      error: null,
    });
    setBusyId(`proxy-test-${rec.id}`);
    try {
      const res = await authFetch(
        `/api/admin/subscribers/${encodeURIComponent(rec.id)}/test-proxy-and-1lot`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbol: 'NIFTY' }),
        }
      );
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Proxy & 1-lot check failed.');
      }
      setProxyTestResult({
        open: true,
        loading: false,
        targetLabel: label,
        data: json,
        error: null,
      });
    } catch (err: any) {
      setProxyTestResult({
        open: true,
        loading: false,
        targetLabel: label,
        data: null,
        error: err?.message || 'Could not reach proxy verification endpoint.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const openGlobalProfitLockModal = () => {
    setProfitLockTargetSub(null);
    setProfitLockModalMode('GLOBAL');
    setProfitLockModalOpen(true);
  };

  const openSubscriberProfitLockModal = (subscriberId: string, label: string) => {
    setProfitLockTargetSub({ subscriberId, label });
    setProfitLockModalMode('SUBSCRIBER');
    setProfitLockModalOpen(true);
  };

  // Approval plan selector map
  const [reqPlanMap, setReqPlanMap] = useState<Record<string, SubscriptionPlanCode>>({});

  // Plan pricing editor state
  const monthlyPlan = data?.plans.find((p) => p.code === 'MONTHLY');
  const quarterlyPlan = data?.plans.find((p) => p.code === 'QUARTERLY');
  const [monthlyPrice, setMonthlyPrice] = useState<string>(String(monthlyPlan?.priceInr ?? 2499));
  const [quarterlyPrice, setQuarterlyPrice] = useState<string>(String(quarterlyPlan?.priceInr ?? 6499));
  const [monthlyDesc, setMonthlyDesc] = useState<string>(
    monthlyPlan?.description ?? '1-Month full F&O signals & automated execution access'
  );
  const [quarterlyDesc, setQuarterlyDesc] = useState<string>(
    quarterlyPlan?.description ?? '3-Month full F&O signals & automated execution access'
  );
  const [savingPlans, setSavingPlans] = useState(false);

  const deriveSubscriberState = (rec: ApprovedEmailRecord): 'ACTIVE' | 'PENDING' | 'EXPIRED' | 'DEACTIVATED' => {
    if (!rec.isActive || rec.status === 'BLOCKED' || rec.status === 'REJECTED') return 'DEACTIVATED';
    if (rec.status === 'PENDING') return 'PENDING';
    if (rec.latestSubscription?.status === 'EXPIRED' || rec.latestSubscription?.status === 'CANCELLED') {
      return 'EXPIRED';
    }
    return 'ACTIVE';
  };

  const filteredSubscribers = useMemo(() => {
    const list = data?.approvedEmails || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((rec) => {
      const state = deriveSubscriberState(rec);
      if (statusFilter !== 'ALL' && state !== statusFilter) return false;
      if (!q) return true;
      return (
        String(rec.mobileNumber || '').toLowerCase().includes(q) ||
        String(rec.fullName || '').toLowerCase().includes(q) ||
        String(rec.email || '').toLowerCase().includes(q)
      );
    });
  }, [data?.approvedEmails, searchQuery, statusFilter]);

  const handleAddSubscriber = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMobile.trim()) {
      onNotify('error', 'Enter a valid 10-digit mobile number.');
      return;
    }
    if (newPassword.trim().length > 0 && newPassword.trim().length < 6) {
      onNotify('error', 'Initial password must be at least 6 characters long.');
      return;
    }
    setAddingSub(true);
    try {
      const res = await authFetch('/api/admin/approved-emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mobileNumber: newMobile.trim(),
          fullName: newName.trim() || undefined,
          status: 'APPROVED',
          isActive: true,
          planCode: newPlan,
          password: newPassword.trim().length > 0 ? newPassword : undefined,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Could not add subscriber.');
      if (json.dashboard) onDataUpdated(json.dashboard);
      const hadInitialPassword = newPassword.trim().length > 0;
      setNewName('');
      setNewMobile('');
      setNewPassword('');
      setShowNewPassword(false);
      setShowAddForm(false);
      onNotify(
        'success',
        `Subscriber added and assigned ${newPlan === 'QUARTERLY' ? '3-Month' : '1-Month'} plan${
          hadInitialPassword ? ' with password configured.' : '.'
        }`
      );
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to add subscriber.');
    } finally {
      setAddingSub(false);
    }
  };

  const handleToggleActive = (rec: ApprovedEmailRecord, activate: boolean) => {
    const label = rec.fullName || rec.mobileNumber || rec.email;
    onConfirm({
      title: activate ? `Activate ${label}?` : `Deactivate ${label}?`,
      message: activate
        ? `Restore access for ${label} so they can sign in and use their assigned subscription plan.`
        : `Deactivate ${label} and automatically log out any active subscriber sessions immediately.`,
      confirmLabel: activate ? 'Activate Subscriber' : 'Deactivate & Logout',
      tone: activate ? 'primary' : 'danger',
      onConfirm: async () => {
        setBusyId(`toggle-${rec.id}`);
        try {
          const res = await authFetch(`/api/admin/approved-emails/${encodeURIComponent(rec.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              status: activate ? 'APPROVED' : 'BLOCKED',
              isActive: activate,
            }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Update failed.');
          if (!activate) {
            await authFetch('/api/admin/subscribers/logout', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                approvedId: rec.id,
                mobileNumber: rec.mobileNumber || undefined,
                email: rec.email,
              }),
            }).catch(() => {});
          }
          if (json.dashboard) onDataUpdated(json.dashboard);
          onNotify(
            'success',
            activate
              ? `${label} activated.`
              : `${label} deactivated and automatically logged out.`
          );
        } catch (err: any) {
          onNotify('error', err?.message || 'Action failed.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleToggleSubscriberAutoTrading = async (rec: ApprovedEmailRecord, nextEnabled: boolean) => {
    const label = rec.fullName || rec.mobileNumber || rec.email;
    setBusyId(`autotrade-${rec.id}`);
    try {
      const res = await authFetch(
        `/api/admin/subscribers/${encodeURIComponent(rec.id)}/auto-trading`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: nextEnabled }),
        }
      );
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Could not update subscriber auto-trading permission.');
      }

      // Also push directly from Admin client SDK when verified Google Auth is active for instant Firestore onSnapshot sync
      const targetIds = [json.subscriberId, rec.subscriberId, rec.id].filter(
        (v): v is string => typeof v === 'string' && v.trim().length > 0
      );
      await writeSubscriberExecutionStateFromAdmin({
        subscriberIds: targetIds,
        autoTradingEnabled: nextEnabled,
        globalAutoTradingEnabled: Boolean(json.globalAutoTradingEnabled ?? true),
        executionMode: json.executionMode === 'LIVE' ? 'LIVE' : 'PAPER',
        updatedBy: 'admin',
      }).catch(() => {});

      if (json.dashboard) onDataUpdated(json.dashboard);
      onNotify(
        'success',
        `Auto-Trading ${nextEnabled ? 'ENABLED' : 'DISABLED'} for ${label} (synced in real time).`
      );
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to update auto-trading permission.');
    } finally {
      setBusyId(null);
    }
  };

  const handleAssignPlan = (rec: ApprovedEmailRecord, planCode: SubscriptionPlanCode) => {
    const label = rec.fullName || rec.mobileNumber || rec.email;
    onConfirm({
      title: `Assign ${planCode === 'QUARTERLY' ? '3-Month' : '1-Month'} Plan to ${label}?`,
      message: `Activates a ${planCode === 'QUARTERLY' ? '3-Month Quarterly' : '1-Month Monthly'} subscription starting today for ${label}.`,
      confirmLabel: 'Assign Plan',
      tone: 'primary',
      onConfirm: async () => {
        setBusyId(`plan-${rec.id}-${planCode}`);
        try {
          const res = await authFetch(`/api/admin/subscribers/${encodeURIComponent(rec.id)}/approve-plan`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ planCode }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Plan assignment failed.');
          if (json.dashboard) onDataUpdated(json.dashboard);
          onNotify('success', `Assigned ${planCode === 'QUARTERLY' ? '3-Month' : '1-Month'} plan to ${label}.`);
        } catch (err: any) {
          onNotify('error', err?.message || 'Plan assignment failed.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleForceLogout = (rec: ApprovedEmailRecord) => {
    const label = rec.fullName || rec.mobileNumber || rec.email;
    onConfirm({
      title: `Force Logout ${label}?`,
      message: `Immediately terminates active browser/app sessions for ${label}.`,
      confirmLabel: 'Force Logout',
      tone: 'warning',
      onConfirm: async () => {
        setBusyId(`logout-${rec.id}`);
        try {
          const res = await authFetch('/api/admin/subscribers/logout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              approvedId: rec.id,
              mobileNumber: rec.mobileNumber || undefined,
              email: rec.email,
            }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Logout failed.');
          if (json.dashboard) onDataUpdated(json.dashboard);
          onNotify('success', `Logged out active sessions for ${label}.`);
        } catch (err: any) {
          onNotify('error', err?.message || 'Logout failed.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleApproveRequest = (req: SubscriptionRequestRecord) => {
    const chosenPlan: SubscriptionPlanCode =
      reqPlanMap[req.id] || req.selectedPlanCode || 'MONTHLY';
    onConfirm({
      title: `Approve ${req.mobileNumber}?`,
      message: `Approve subscription request for ${req.subscriberName || req.mobileNumber} with the ${
        chosenPlan === 'QUARTERLY' ? '3-Month Quarterly' : '1-Month Monthly'
      } plan.`,
      confirmLabel: 'Approve Request',
      tone: 'primary',
      onConfirm: async () => {
        setBusyId(`approve-${req.id}`);
        try {
          const res = await authFetch(`/api/admin/subscription-requests/${encodeURIComponent(req.id)}/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ planCode: chosenPlan }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Approval failed.');
          if (json.dashboard) onDataUpdated(json.dashboard);
          onNotify('success', `Approved ${req.mobileNumber} (${chosenPlan === 'QUARTERLY' ? '3 Months' : '1 Month'}).`);
        } catch (err: any) {
          onNotify('error', err?.message || 'Approval failed.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleRejectRequest = (req: SubscriptionRequestRecord) => {
    onConfirm({
      title: `Reject ${req.mobileNumber}?`,
      message: `Reject this subscription request for ${req.subscriberName || req.mobileNumber}.`,
      confirmLabel: 'Reject Request',
      tone: 'danger',
      onConfirm: async () => {
        setBusyId(`reject-${req.id}`);
        try {
          const res = await authFetch(`/api/admin/subscription-requests/${encodeURIComponent(req.id)}/reject`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason: 'Rejected by Administrator' }),
          });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Rejection failed.');
          if (json.dashboard) onDataUpdated(json.dashboard);
          onNotify('success', `Rejected subscription request for ${req.mobileNumber}.`);
        } catch (err: any) {
          onNotify('error', err?.message || 'Rejection failed.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleSavePlans = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPlans(true);
    try {
      const res = await authFetch('/api/admin/plans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          monthlyPrice: Number(monthlyPrice),
          quarterlyPrice: Number(quarterlyPrice),
          monthlyDescription: monthlyDesc.trim(),
          quarterlyDescription: quarterlyDesc.trim(),
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Could not update plans.');
      if (json.dashboard) onDataUpdated(json.dashboard);
      onNotify('success', 'Subscription plan pricing updated.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Plan update failed.');
    } finally {
      setSavingPlans(false);
    }
  };

  // =========================================================================
  // 2. SUBSCRIBER MANAGEMENT (Directory + Merged Subscription Approval)
  // =========================================================================
  if (section === 'subscribers') {
    const allRequests = data?.subscriptionRequests || [];
    const pendingRequests = allRequests.filter((r) => r.status === 'PENDING');
    const historyRequests = allRequests.filter((r) => r.status !== 'PENDING');

    const renderSubTabHeader = () => (
      <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5" role="tablist" aria-label="Subscriber Management views">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'directory'}
            onClick={() => setSubTab('directory')}
            className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors ${
              subTab === 'directory'
                ? 'bg-orange-500/20 text-orange-200 border border-orange-500/45'
                : 'text-slate-400 hover:text-white border border-transparent hover:bg-slate-800/60'
            }`}
          >
            <CircleUser size={14} />
            <span>Subscribers Directory</span>
            <span className="font-mono tabular-nums text-[11px] opacity-80">
              ({data?.approvedEmails?.length || 0})
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'approvals'}
            onClick={() => setSubTab('approvals')}
            className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors ${
              subTab === 'approvals'
                ? 'bg-orange-500/20 text-orange-200 border border-orange-500/45'
                : 'text-slate-400 hover:text-white border border-transparent hover:bg-slate-800/60'
            }`}
          >
            <ClipboardCheck size={14} />
            <span>Subscription Approval</span>
            <span
              className={`font-mono tabular-nums text-[11px] font-bold px-1.5 py-0.5 rounded-md ${
                pendingRequests.length > 0
                  ? 'bg-orange-500 text-slate-950'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {pendingRequests.length}
            </span>
          </button>
        </div>
        <div className="text-[11px] text-slate-400 px-2 hidden sm:block">
          Active plans: <strong className="font-mono text-emerald-400">{data?.summary.activeSubscriptionsCount ?? 0}</strong>
          {' · '}
          Pending: <strong className="font-mono text-orange-400">{pendingRequests.length}</strong>
        </div>
      </div>
    );

    if (subTab === 'approvals') {
      return (
        <div className="space-y-4 pb-fade-in">
          {renderSubTabHeader()}
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
            <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex items-start gap-3">
              <IconBadge
                icon={ClipboardCheck}
                tone={pendingRequests.length > 0 ? 'orange' : 'green'}
                size="md"
                className="mt-0.5"
              />
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Pending Subscription Requests ({pendingRequests.length})
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Choose a 1-month or 3-month plan and approve or reject incoming subscriber requests.
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#0F182B]/50 border-b border-slate-800/90 text-slate-400 font-semibold">
                    <th className="py-2.5 px-4">Mobile &amp; Name</th>
                    <th className="py-2.5 px-4">Requested At</th>
                    <th className="py-2.5 px-4">Assign Plan</th>
                    <th className="py-2.5 px-4 text-right">Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {pendingRequests.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-slate-400">
                        <span className="inline-flex items-center gap-1.5">
                          <CheckCircle2 size={15} className="text-emerald-400" />
                          <span>All caught up — no pending approval requests.</span>
                        </span>
                      </td>
                    </tr>
                  ) : (
                    pendingRequests.map((req) => {
                      const chosenPlan = reqPlanMap[req.id] || req.selectedPlanCode || 'MONTHLY';
                      return (
                        <tr key={req.id} className="hover:bg-[#0F182B]/60 transition-colors">
                          <td className="py-3 px-4">
                            <div className="font-mono font-semibold text-white">
                              {req.mobileNumber}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {req.subscriberName || req.email || 'New Subscriber'}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-300">
                            {formatDateTimeShort(req.requestedAt)}
                          </td>
                          <td className="py-3 px-4">
                            <select
                              value={chosenPlan}
                              onChange={(e) =>
                                setReqPlanMap((prev) => ({
                                  ...prev,
                                  [req.id]: e.target.value as SubscriptionPlanCode,
                                }))
                              }
                              className="h-8 px-2.5 rounded-md border border-slate-700 bg-[#070D19] text-xs text-white focus:outline-none focus:border-orange-500"
                            >
                              <option value="MONTHLY">1-Month Plan</option>
                              <option value="QUARTERLY">3-Month Plan</option>
                            </select>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                disabled={busyId === `approve-${req.id}`}
                                onClick={() => handleApproveRequest(req)}
                                className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 transition-colors"
                              >
                                <CheckCircle2 size={12} />
                                <span>Approve</span>
                              </button>
                              <button
                                type="button"
                                disabled={busyId === `reject-${req.id}`}
                                onClick={() => handleRejectRequest(req)}
                                className="px-3 py-1.5 rounded-md border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 transition-colors"
                              >
                                <XCircle size={12} />
                                <span>Reject</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {historyRequests.length > 0 && (
            <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 bg-[#0F182B]/70 border-b border-slate-800/90">
                <h3 className="text-sm font-bold text-white">
                  Recent Approval Decisions ({historyRequests.length})
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#0F182B]/50 border-b border-slate-800/90 text-slate-400 font-semibold">
                      <th className="py-2 px-4">Mobile</th>
                      <th className="py-2 px-4">Plan</th>
                      <th className="py-2 px-4">Decision</th>
                      <th className="py-2 px-4">Validity</th>
                      <th className="py-2 px-4 text-right">Password</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {historyRequests.slice(0, 15).map((req) => {
                      const matchedApproved =
                        req.status === 'APPROVED'
                          ? (data?.approvedEmails || []).find(
                              (rec) =>
                                (rec.mobileNumber &&
                                  req.mobileNumber &&
                                  rec.mobileNumber.replace(/\D/g, '').slice(-10) ===
                                    req.mobileNumber.replace(/\D/g, '').slice(-10)) ||
                                (req.email &&
                                  rec.email.toLowerCase() === req.email.toLowerCase())
                            ) || null
                          : null;
                      return (
                        <tr key={req.id} className="hover:bg-[#0F182B]/50 transition-colors">
                          <td className="py-2.5 px-4 font-mono text-white">{req.mobileNumber}</td>
                          <td className="py-2.5 px-4 text-slate-300">{req.selectedPlanName || '—'}</td>
                          <td className="py-2.5 px-4">
                            <span
                              className={`font-semibold ${
                                req.status === 'APPROVED' ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {req.status}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-400">
                            {req.expiryDate ? `Until ${formatDateShort(req.expiryDate)}` : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            {matchedApproved ? (
                              <button
                                type="button"
                                onClick={() => openPasswordModal(matchedApproved)}
                                className={`px-2.5 py-1 rounded border font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
                                  matchedApproved.hasPassword
                                    ? 'border-orange-500/35 bg-orange-500/10 hover:bg-orange-500/20 text-orange-300'
                                    : 'border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200'
                                }`}
                              >
                                <KeyRound size={12} />
                                <span>
                                  {matchedApproved.hasPassword ? 'Reset Password' : 'Set Password'}
                                </span>
                              </button>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {passwordModalTarget && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
              <div className="w-full max-w-md bg-[#0B1221] border border-slate-700/90 rounded-2xl shadow-2xl overflow-hidden">
                <div className="px-5 py-4 bg-[#0F182B] border-b border-slate-800 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <IconBadge icon={KeyRound} tone="orange" size="sm" />
                    <div>
                      <h3 className="font-display text-sm font-bold text-white">
                        {passwordModalTarget.hasPassword
                          ? 'Reset Subscriber Password'
                          : 'Set Subscriber Password'}
                      </h3>
                      <p className="text-[11px] text-slate-400 font-mono">
                        {passwordModalTarget.fullName
                          ? `${passwordModalTarget.fullName} · `
                          : ''}
                        {passwordModalTarget.mobileNumber || passwordModalTarget.email}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={closePasswordModal}
                    aria-label="Close modal"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <X size={16} />
                  </button>
                </div>
                <form onSubmit={handleSaveSubscriberPassword} className="p-5 space-y-4">
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Passwords are stored securely as salted cryptographic hashes in Firestore.
                  </p>
                  {passwordModalError && (
                    <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                      {passwordModalError}
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      New Password <span className="text-rose-400">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type={showModalPassword ? 'text' : 'password'}
                        required
                        minLength={6}
                        autoComplete="new-password"
                        value={modalPassword}
                        onChange={(e) => {
                          setModalPassword(e.target.value);
                          if (passwordModalError) setPasswordModalError(null);
                        }}
                        placeholder="Minimum 6 characters"
                        className="w-full h-10 pl-3 pr-10 rounded-lg border border-slate-700 bg-[#070D19] text-sm text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowModalPassword((v) => !v)}
                        aria-label={showModalPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                      >
                        {showModalPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Confirm Password <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type={showModalPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={modalPasswordConfirm}
                      onChange={(e) => {
                        setModalPasswordConfirm(e.target.value);
                        if (passwordModalError) setPasswordModalError(null);
                      }}
                      placeholder="Re-enter password"
                      className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                    <button
                      type="button"
                      onClick={closePasswordModal}
                      disabled={savingPassword}
                      className="h-9 px-4 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingPassword}
                      className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <KeyRound size={13} />
                      <span>{savingPassword ? 'Saving...' : 'Save Password'}</span>
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      );
    }

    return (
      <div className="space-y-4 pb-fade-in">
        {renderSubTabHeader()}
        <div className="bg-[#131A26] border border-[#1E293B] rounded-xl overflow-hidden">
          <div className="px-5 py-4 bg-[#0B0F19]/50 border-b border-[#1E293B] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-[#0B0F19] border border-[#1E293B] flex items-center justify-center text-[#10B981] shrink-0 mt-0.5">
                <CircleUser size={18} strokeWidth={PB_ICON_STROKE} />
              </div>
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Subscriber Management ({filteredSubscribers.length})
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Manage subscriber SmartAPI readiness, static IP proxy routing, auto-trading switches, plans, and login checks.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={openGlobalProfitLockModal}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Globe2 size={14} className="text-emerald-400" />
                <span>Global Target Defaults</span>
              </button>
              <button
                type="button"
                onClick={() => setShowAddForm((v) => !v)}
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Plus size={14} />
                <span>{showAddForm ? 'Close Form' : 'Add Subscriber'}</span>
              </button>
            </div>
          </div>

          {showAddForm && (
            <form
              onSubmit={handleAddSubscriber}
              className="px-5 py-4 bg-[#0F182B]/40 border-b border-slate-800/90 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end"
            >
              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1">Subscriber Name</label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Full name"
                  className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1">Mobile Number *</label>
                <input
                  type="tel"
                  required
                  value={newMobile}
                  onChange={(e) => setNewMobile(e.target.value)}
                  placeholder="10-digit mobile"
                  className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1">Subscription Plan</label>
                <select
                  value={newPlan}
                  onChange={(e) => setNewPlan(e.target.value as SubscriptionPlanCode)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white focus:outline-none focus:border-orange-500"
                >
                  <option value="MONTHLY">1-Month Plan</option>
                  <option value="QUARTERLY">3-Month Plan</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1">
                  Initial Password (Min 6 chars)
                </label>
                <div className="relative">
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Set login password"
                    autoComplete="new-password"
                    className="w-full h-9 pl-3 pr-8 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((v) => !v)}
                    aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showNewPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </div>
              </div>
              <button
                type="submit"
                disabled={addingSub}
                className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 transition-colors"
              >
                {addingSub ? 'Saving...' : 'Approve & Assign'}
              </button>
            </form>
          )}

          {/* Filter & Mobile Search Bar */}
          <div className="px-5 py-3 border-b border-[#1E293B] bg-[#0B0F19]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-xs">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by mobile number or name..."
                className="w-full h-9 pl-8 pr-3 rounded-lg border border-[#1E293B] bg-[#0B0F19] text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#10B981]"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {(['ALL', 'ACTIVE', 'PENDING', 'EXPIRED', 'DEACTIVATED'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 rounded-md font-medium cursor-pointer border transition-colors ${
                    statusFilter === st
                      ? 'bg-[#10B981]/15 border-[#10B981]/45 text-[#10B981]'
                      : 'bg-[#0B0F19] border-[#1E293B] text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  {st === 'ALL' ? 'All' : st.charAt(0) + st.slice(1).toLowerCase()}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#0B0F19]/70 border-b border-[#1E293B] text-slate-400 font-semibold">
                  <th className="py-3 px-5">Subscriber Name</th>
                  <th className="py-3 px-4">SmartAPI Status</th>
                  <th className="py-3 px-4">Assigned Static IP</th>
                  <th className="py-3 px-4">Auto-Trading</th>
                  <th className="py-3 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]">
                {loading && filteredSubscribers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-400">
                      Loading subscribers...
                    </td>
                  </tr>
                ) : filteredSubscribers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-400">
                      No matching subscribers found.
                    </td>
                  </tr>
                ) : (
                  filteredSubscribers.map((rec) => {
                    const state = deriveSubscriberState(rec);
                    const sub = rec.latestSubscription;
                    const label = rec.fullName || rec.mobileNumber || rec.email;
                    const foRow = (foOverview?.subscribers || []).find(
                      (s) =>
                        (rec.subscriberId && s.subscriberId === rec.subscriberId) ||
                        s.subscriberId === rec.id ||
                        (rec.mobileNumber && s.mobileNumber === rec.mobileNumber)
                    );
                    const isSmartApiReady = Boolean(foRow?.brokerConnected);
                    const assignedStaticIp =
                      foRow?.role === 'ADMIN'
                        ? foOverview?.angelConnectivityStatus?.reservedStaticIp ||
                          foOverview?.angelConnectivityStatus?.registeredStaticIp ||
                          '34.93.207.42'
                        : '82.38.233.67';
                    const subAutoOn =
                      rec.autoTradingEnabled !== false && state !== 'DEACTIVATED';
                    const isAutoBusy = busyId === `autotrade-${rec.id}`;

                    return (
                      <tr key={rec.id} className="hover:bg-[#1E293B]/35 transition-colors">
                        {/* 1. Subscriber Name */}
                        <td className="py-3.5 px-5 align-middle">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-white text-sm">
                              {rec.fullName || 'Subscriber'}
                            </span>
                            <span
                              className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                                state === 'ACTIVE'
                                  ? 'bg-[#10B981]/12 border-[#10B981]/35 text-[#10B981]'
                                  : state === 'PENDING'
                                  ? 'bg-amber-500/12 border-amber-500/35 text-amber-300'
                                  : 'bg-[#EF4444]/12 border-[#EF4444]/35 text-[#EF4444]'
                              }`}
                            >
                              {state === 'ACTIVE'
                                ? 'Active'
                                : state === 'PENDING'
                                ? 'Pending'
                                : state === 'EXPIRED'
                                ? 'Expired'
                                : 'Deactivated'}
                            </span>
                            {rec.sessionInfo?.isOnline && (
                              <span className="text-[10px] font-mono text-[#10B981]">
                                · Online
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-slate-400 mt-0.5 tabular-nums">
                            {rec.mobileNumber || rec.email}
                            {foRow?.brokerClientCode ? ` · ${foRow.brokerClientCode}` : ''}
                            {sub ? ` · ${sub.planName} (${sub.daysRemaining}d left, ends ${formatDateShort(sub.expiryDate)})` : ' · No active plan'}
                          </div>
                          {!rec.hasPassword && (
                            <div className="text-[10px] font-medium text-amber-400 mt-0.5">
                              No login password set
                            </div>
                          )}
                        </td>

                        {/* 2. SmartAPI Status */}
                        <td className="py-3.5 px-4 whitespace-nowrap align-middle">
                          <div className="inline-flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                                isSmartApiReady ? 'bg-[#10B981]' : 'bg-[#EF4444]'
                              }`}
                            />
                            <span
                              className={`text-xs font-semibold ${
                                isSmartApiReady ? 'text-[#10B981]' : 'text-[#EF4444]'
                              }`}
                            >
                              {isSmartApiReady ? 'Ready' : 'Needs Attention'}
                            </span>
                          </div>
                        </td>

                        {/* 3. Assigned Static IP */}
                        <td className="py-3.5 px-4 whitespace-nowrap align-middle">
                          <span className="font-mono text-xs tabular-nums text-slate-200 px-2.5 py-1 rounded-lg bg-[#0B0F19] border border-[#1E293B]">
                            {assignedStaticIp}
                          </span>
                        </td>

                        {/* 4. Inline Auto-Trading ON/OFF Toggle */}
                        <td className="py-3.5 px-4 whitespace-nowrap align-middle">
                          <ToggleSwitch
                            checked={subAutoOn}
                            disabled={isAutoBusy || state === 'DEACTIVATED'}
                            onChange={(nextVal) =>
                              handleToggleSubscriberAutoTrading(rec, nextVal)
                            }
                            label={`Auto-Trading for ${label}`}
                          />
                        </td>

                        {/* 5. Action: Primary Test Login + Preserved Subscriber Controls */}
                        <td className="py-3.5 px-5 text-right whitespace-nowrap align-middle">
                          <div className="flex flex-col items-end gap-2">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busyId === `proxy-test-${rec.id}`}
                                onClick={() => handleTestProxyAndOneLot(rec)}
                                title="Verify dedicated static IP proxy egress & SmartAPI login readiness (dry-run)"
                                className="min-h-[34px] px-3.5 py-1.5 rounded-lg bg-[#10B981]/15 hover:bg-[#10B981]/25 border border-[#10B981]/45 text-[#10B981] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                              >
                                <ShieldCheck size={13} />
                                <span>
                                  {busyId === `proxy-test-${rec.id}` ? 'Testing...' : 'Test Login'}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openSubscriberProfitLockModal(rec.subscriberId || rec.id, label)
                                }
                                title="Configure subscriber Daily Profit Target, TSL & Admin Override"
                                className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-[#1E293B] bg-[#0B0F19] hover:bg-[#1E293B] text-slate-200 font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                              >
                                <Target size={12} />
                                <span>Target / TSL</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openPasswordModal(rec)}
                                title={
                                  rec.hasPassword
                                    ? 'Reset subscriber login password'
                                    : 'Set subscriber login password'
                                }
                                className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-[#1E293B] bg-[#0B0F19] hover:bg-[#1E293B] text-slate-200 font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                              >
                                <KeyRound size={12} />
                                <span>{rec.hasPassword ? 'Reset Password' : 'Set Password'}</span>
                              </button>
                            </div>

                            <div className="inline-flex items-center gap-1.5 text-[11px]">
                              <button
                                type="button"
                                disabled={busyId === `plan-${rec.id}-MONTHLY`}
                                onClick={() => handleAssignPlan(rec, 'MONTHLY')}
                                className="px-2 py-1 rounded border border-[#1E293B] bg-[#0B0F19] hover:bg-[#1E293B] text-slate-300 font-medium cursor-pointer disabled:opacity-50 transition-colors"
                              >
                                +1M
                              </button>
                              <button
                                type="button"
                                disabled={busyId === `plan-${rec.id}-QUARTERLY`}
                                onClick={() => handleAssignPlan(rec, 'QUARTERLY')}
                                className="px-2 py-1 rounded border border-[#1E293B] bg-[#0B0F19] hover:bg-[#1E293B] text-slate-300 font-medium cursor-pointer disabled:opacity-50 transition-colors"
                              >
                                +3M
                              </button>
                              {rec.subscriberId && (
                                <button
                                  type="button"
                                  onClick={() => onViewSubscriberTrades(rec.subscriberId!, label)}
                                  className="px-2 py-1 rounded border border-[#1E293B] bg-[#0B0F19] hover:bg-[#1E293B] text-slate-300 font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                                >
                                  <History size={11} />
                                  <span>Trades</span>
                                </button>
                              )}
                              {state === 'DEACTIVATED' ? (
                                <button
                                  type="button"
                                  disabled={busyId === `toggle-${rec.id}`}
                                  onClick={() => handleToggleActive(rec, true)}
                                  className="px-2 py-1 rounded bg-[#10B981] hover:bg-emerald-500 text-slate-950 font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 transition-colors"
                                >
                                  <UserCheck size={11} />
                                  <span>Activate</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busyId === `toggle-${rec.id}`}
                                  onClick={() => handleToggleActive(rec, false)}
                                  className="px-2 py-1 rounded border border-[#EF4444]/35 bg-[#EF4444]/10 hover:bg-[#EF4444]/20 text-[#EF4444] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 transition-colors"
                                >
                                  <UserX size={11} />
                                  <span>Deactivate</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busyId === `logout-${rec.id}`}
                                onClick={() => handleForceLogout(rec)}
                                title="Force logout subscriber"
                                className="p-1 rounded border border-[#1E293B] bg-[#0B0F19] text-slate-400 hover:bg-[#1E293B] hover:text-white cursor-pointer disabled:opacity-50 transition-colors"
                              >
                                <LogOut size={11} />
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        <AdminProfitLockOverrideModal
          isOpen={profitLockModalOpen}
          initialMode={profitLockModalMode}
          subscriber={profitLockTargetSub}
          onClose={() => setProfitLockModalOpen(false)}
          onNotify={onNotify}
        />

        {passwordModalTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
            <div className="w-full max-w-md bg-[#0B1221] border border-slate-700/90 rounded-2xl shadow-2xl overflow-hidden">
              <div className="px-5 py-4 bg-[#0F182B] border-b border-slate-800 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <IconBadge icon={KeyRound} tone="orange" size="sm" />
                  <div>
                    <h3 className="font-display text-sm font-bold text-white">
                      {passwordModalTarget.hasPassword
                        ? 'Reset Subscriber Password'
                        : 'Set Subscriber Password'}
                    </h3>
                    <p className="text-[11px] text-slate-400 font-mono">
                      {passwordModalTarget.fullName
                        ? `${passwordModalTarget.fullName} · `
                        : ''}
                      {passwordModalTarget.mobileNumber || passwordModalTarget.email}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closePasswordModal}
                  aria-label="Close modal"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
              <form onSubmit={handleSaveSubscriberPassword} className="p-5 space-y-4">
                <p className="text-xs text-slate-400 leading-relaxed">
                  Passwords are stored securely as salted cryptographic hashes in Firestore. The
                  subscriber must enter this password along with their registered Email or Mobile
                  Number to log in.
                </p>

                {passwordModalError && (
                  <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                    {passwordModalError}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    New Password <span className="text-rose-400">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showModalPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={modalPassword}
                      onChange={(e) => {
                        setModalPassword(e.target.value);
                        if (passwordModalError) setPasswordModalError(null);
                      }}
                      placeholder="Minimum 6 characters"
                      className="w-full h-10 pl-3 pr-10 rounded-lg border border-slate-700 bg-[#070D19] text-sm text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowModalPassword((v) => !v)}
                      aria-label={showModalPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                    >
                      {showModalPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Confirm Password <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type={showModalPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={modalPasswordConfirm}
                    onChange={(e) => {
                      setModalPasswordConfirm(e.target.value);
                      if (passwordModalError) setPasswordModalError(null);
                    }}
                    placeholder="Re-enter password"
                    className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={closePasswordModal}
                    disabled={savingPassword}
                    className="h-9 px-4 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingPassword}
                    className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <KeyRound size={13} />
                    <span>{savingPassword ? 'Saving...' : 'Save Password'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Dedicated Static Proxy & 1-Lot Verification Modal */}
        {proxyTestResult.open && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
            <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#0B1220] shadow-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck size={16} className="text-sky-400" />
                  <h3 className="text-sm font-bold text-white">
                    {proxyTestResult.data?.isAdminDirect
                      ? `Direct Cloud NAT & 1-Lot Verification — ${proxyTestResult.targetLabel}`
                      : `Proxy & 1-Lot Verification — ${proxyTestResult.targetLabel}`}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setProxyTestResult({
                      open: false,
                      loading: false,
                      targetLabel: '',
                      data: null,
                      error: null,
                    })
                  }
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
              <div className="p-4 space-y-3 text-xs">
                {proxyTestResult.loading ? (
                  <div className="py-6 text-center text-slate-300">
                    Checking route &amp; static IP egress, live session &amp; 1-lot contract...
                  </div>
                ) : proxyTestResult.error ? (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-rose-200">
                    {proxyTestResult.error}
                  </div>
                ) : proxyTestResult.data ? (
                  <>
                    <div
                      className={`rounded-lg border px-3 py-2 font-semibold ${
                        proxyTestResult.data.ready
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                          : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                      }`}
                    >
                      {proxyTestResult.data.ready
                        ? proxyTestResult.data.isAdminDirect
                          ? 'READY: Direct Cloud NAT static IP verified, live session active, auto-trading synced & 1-lot contract valid.'
                          : 'READY: Strict proxy IP verified, live session active, auto-trading synced & 1-lot contract valid.'
                        : !proxyTestResult.data.sessionLive && proxyTestResult.data.isAdminDirect
                        ? 'NOT READY: Connect SmartAPI session using MPIN first.'
                        : 'NOT READY (Fail-Closed): Review the failed checks below before live trading.'}
                    </div>
                    <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                      <div className="rounded bg-[#070D19] border border-slate-800 p-2">
                        <div className="text-slate-500">Client ID</div>
                        <div className="text-white font-bold">
                          {proxyTestResult.data.clientId || 'Not Linked'}
                        </div>
                      </div>
                      <div className="rounded bg-[#070D19] border border-slate-800 p-2">
                        <div className="text-slate-500">Expected Static IP</div>
                        <div className="text-sky-300 font-bold">
                          {proxyTestResult.data.expectedIp || 'Any Verified'}
                        </div>
                      </div>
                      <div className="rounded bg-[#070D19] border border-slate-800 p-2">
                        <div className="text-slate-500">
                          {proxyTestResult.data.isAdminDirect
                            ? 'Actual Cloud NAT Egress IP'
                            : 'Actual Proxy Egress IP'}
                        </div>
                        <div
                          className={`font-bold ${
                            proxyTestResult.data.ipMatch ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          {proxyTestResult.data.isAdminDirect
                            ? proxyTestResult.data.proxyIpUsed
                              ? `${proxyTestResult.data.proxyIpUsed}${proxyTestResult.data.ipMatch ? ' (PASS)' : ' (MISMATCH)'}`
                              : 'UNREACHABLE'
                            : proxyTestResult.data.proxyIpUsed || 'BLOCKED'}
                        </div>
                      </div>
                      <div className="rounded bg-[#070D19] border border-slate-800 p-2">
                        <div className="text-slate-500">
                          {proxyTestResult.data.isAdminDirect ? 'Outbound Route' : 'Proxy Host / Port'}
                        </div>
                        <div className="text-slate-200">
                          {proxyTestResult.data.isAdminDirect
                            ? 'Direct Cloud NAT (No Proxy)'
                            : proxyTestResult.data.proxyHost
                            ? `${proxyTestResult.data.proxyHost}:${proxyTestResult.data.proxyPort || '—'}`
                            : 'Missing'}
                        </div>
                      </div>
                      <div className="rounded bg-[#070D19] border border-slate-800 p-2">
                        <div className="text-slate-500">Auto-Trade Sync</div>
                        <div
                          className={
                            proxyTestResult.data.autoTradingEnabled &&
                            proxyTestResult.data.globalAutoTradingEnabled &&
                            proxyTestResult.data.executionMode === 'LIVE'
                              ? 'text-emerald-300 font-semibold'
                              : 'text-amber-300 font-semibold'
                          }
                        >
                          {proxyTestResult.data.isAdminDirect
                            ? `master=${String(proxyTestResult.data.globalAutoTradingEnabled)} · ${proxyTestResult.data.executionMode}`
                            : `sub=${String(proxyTestResult.data.autoTradingEnabled)} · global=${String(proxyTestResult.data.globalAutoTradingEnabled)} · ${proxyTestResult.data.executionMode}`}
                        </div>
                      </div>
                      <div className="rounded bg-[#070D19] border border-slate-800 p-2">
                        <div className="text-slate-500">SmartAPI Session / RMS</div>
                        <div
                          className={
                            proxyTestResult.data.sessionLive ? 'text-emerald-300 font-semibold' : 'text-rose-300 font-semibold'
                          }
                        >
                          {proxyTestResult.data.sessionLive ? 'LIVE' : 'NOT LIVE'}
                          {typeof proxyTestResult.data.rmsAvailable === 'number'
                            ? ` · ₹${proxyTestResult.data.rmsAvailable.toLocaleString('en-IN')}`
                            : ''}
                        </div>
                      </div>
                    </div>
                    <div className="rounded bg-[#070D19] border border-slate-800 p-2 text-[11px]">
                      <div className="text-slate-500">1-Lot Scrip Master Check (Dry-Run)</div>
                      <div
                        className={
                          proxyTestResult.data.oneLotReady
                            ? 'text-emerald-300 font-mono'
                            : !proxyTestResult.data.sessionLive && proxyTestResult.data.isAdminDirect
                            ? 'text-amber-300'
                            : 'text-rose-300'
                        }
                      >
                        {proxyTestResult.data.oneLotReady
                          ? proxyTestResult.data.oneLotContract
                          : !proxyTestResult.data.sessionLive && proxyTestResult.data.isAdminDirect
                          ? 'Connect SmartAPI session using MPIN first'
                          : proxyTestResult.data.oneLotError || 'Unavailable'}
                      </div>
                    </div>
                    {(proxyTestResult.data.proxyError ||
                      proxyTestResult.data.firestoreError ||
                      proxyTestResult.data.rmsError) && (
                      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-[11px] text-rose-200 space-y-1">
                        {proxyTestResult.data.proxyError && (
                          <div>
                            {proxyTestResult.data.isAdminDirect ? 'Cloud NAT' : 'Proxy'}:{' '}
                            {proxyTestResult.data.proxyError}
                          </div>
                        )}
                        {proxyTestResult.data.firestoreError && (
                          <div>Firestore: {proxyTestResult.data.firestoreError}</div>
                        )}
                        {proxyTestResult.data.rmsError && <div>RMS: {proxyTestResult.data.rmsError}</div>}
                      </div>
                    )}
                    <div className="text-[10px] text-slate-500 font-mono">
                      Checked at {proxyTestResult.data.checkedAtIst} · Dry-run check only (no order placed). Password is never displayed.
                    </div>
                  </>
                ) : null}
                <div className="flex justify-end pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() =>
                      setProxyTestResult({
                        open: false,
                        loading: false,
                        targetLabel: '',
                        data: null,
                        error: null,
                      })
                    }
                    className="h-8 px-4 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-200 text-xs font-semibold cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }


  // =========================================================================
  // 4. SUBSCRIPTION PLANS
  // =========================================================================
  return (
    <div className="space-y-5 pb-fade-in">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {(data?.plans || []).map((plan) => (
          <div key={plan.id} className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <IconBadge
                  icon={CreditCard}
                  tone={plan.validityMonths > 1 ? 'orange' : 'blue'}
                  size="sm"
                />
                <h3 className="font-display text-sm font-bold text-white">{plan.name}</h3>
              </div>
              <span className="font-mono text-xs font-semibold text-emerald-400">
                {plan.validityMonths} Month{plan.validityMonths > 1 ? 's' : ''}
              </span>
            </div>
            <div className="mt-2.5 font-mono text-2xl font-bold text-white tabular-nums">
              {formatInrCompact(plan.priceInr)}
            </div>
            <p className="text-xs text-slate-400 mt-1.5">{plan.description}</p>
          </div>
        ))}
      </div>

      <form
        onSubmit={handleSavePlans}
        className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-5 space-y-4"
      >
        <div className="flex items-start gap-3">
          <IconBadge icon={CreditCard} tone="orange" size="md" className="mt-0.5" />
          <div>
            <h2 className="font-display text-base font-bold text-white">Update Plan Pricing</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Configure the 1-Month and 3-Month subscription prices shown to subscribers.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                1-Month Plan Price (₹)
              </label>
              <input
                type="number"
                min={1}
                required
                value={monthlyPrice}
                onChange={(e) => setMonthlyPrice(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono text-white focus:outline-none focus:border-orange-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                1-Month Description
              </label>
              <input
                type="text"
                value={monthlyDesc}
                onChange={(e) => setMonthlyDesc(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white focus:outline-none focus:border-orange-500"
              />
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                3-Month Plan Price (₹)
              </label>
              <input
                type="number"
                min={1}
                required
                value={quarterlyPrice}
                onChange={(e) => setQuarterlyPrice(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-sm font-mono text-white focus:outline-none focus:border-orange-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                3-Month Description
              </label>
              <input
                type="text"
                value={quarterlyDesc}
                onChange={(e) => setQuarterlyDesc(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white focus:outline-none focus:border-orange-500"
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end pt-3 border-t border-slate-800/90">
          <button
            type="submit"
            disabled={savingPlans}
            className="min-h-[38px] px-5 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 transition-colors"
          >
            {savingPlans ? 'Saving...' : 'Save Plan Pricing'}
          </button>
        </div>
      </form>
    </div>
  );
};
