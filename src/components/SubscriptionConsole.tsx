import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  AdminDashboardData,
  ApprovedEmailRecord,
  ApprovedEmailStatus,
  InviteTargetPlan,
  SubscriberInviteLinkRecord,
  SubscriptionPlanCode,
  SubscriptionRequestRecord,
} from '../types/scanner';
import { authFetch, safeJsonResponse, subscribeAdminEvents } from '../utils/authClient';
import { alertSoundManager } from '../utils/audioAlert';
import {
  ApprovalPendingBannerSection,
  ApprovalPendingTabTable,
  ApprovedSubscribersTabTable,
  SubscriptionSliceTable,
  RejectedRequestsTabTable,
  ActivityAndAuditLogView,
  AdminApprovePlanModal,
} from './AdminApprovalWorkflowSections';
import {
  Users,
  ShieldCheck,
  Search,
  RefreshCw,
  Download,
  UserPlus,
  Ban,
  Check,
  Trash2,
  CalendarPlus,
  PauseCircle,
  PlayCircle,
  XCircle,
  IndianRupee,
  Clock,
  Receipt,
  Bell,
  History,
  Save,
  Minimize2,
  Maximize2,
  LogOut,
  Smartphone,
  Copy,
  Link2,
  Share2,
  ExternalLink,
  Pencil,
  Power,
  RotateCw,
  CandlestickChart,
  Activity,
  WifiOff,
} from 'lucide-react';
import { AdminTradeHistoryTab } from './AdminTradeHistoryTab';
import { AdminFOMonitorTab } from './AdminFOMonitorTab';
import { AdminSensexControlsPanel } from './AdminSensexControlsPanel';
import { AdminStaticIpManagementPanel } from './admin/AdminStaticIpManagementPanel';

function displayEmailLabel(email: string): string {
  return email.endsWith('@mobile.profitbull.local') ? 'Mobile-only account' : email;
}

function getDefaultPublicBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  const origin = window.location.origin;
  if (origin.includes('://ais-dev-')) {
    return origin.replace('://ais-dev-', '://ais-pre-');
  }
  return origin;
}

function getTodayDateInput(): string {
  return new Date().toISOString().slice(0, 10);
}

function calculateExpiryDatePreview(startDateStr: string, months: 1 | 3): string {
  if (!startDateStr) return '—';
  const parsed = new Date(`${startDateStr}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return '—';
  const y = parsed.getUTCFullYear();
  const m = parsed.getUTCMonth() + months;
  const origDay = parsed.getUTCDate();
  const lastDayOfMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const clampedDay = Math.min(origDay, lastDayOfMonth);
  return new Date(Date.UTC(y, m, clampedDay)).toISOString().slice(0, 10);
}

function formatDateShort(iso?: string | null): string {
  if (!iso) return '—';
  return iso.slice(0, 10);
}

function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

interface SubscriptionConsoleProps {
  onLogout?: () => void;
  onStatsChange?: (stats: { pendingApprovals: number }) => void;
}

type SubscriberDirectoryFilter =
  | 'ALL'
  | 'ONLINE'
  | 'APPROVED'
  | 'PENDING'
  | 'BLOCKED'
  | 'REJECTED'
  | 'ACTIVE'
  | 'INACTIVE';

export const SubscriptionConsole: React.FC<SubscriptionConsoleProps> = ({
  onLogout,
  onStatsChange,
}) => {
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [activeSubTab, setActiveSubTab] = useState<
    | 'approval-pending'
    | 'approved-subscribers'
    | 'active-subscriptions'
    | 'expired-subscriptions'
    | 'rejected-requests'
    | 'subscribers'
    | 'subscriptions'
    | 'fo-monitor'
    | 'sensex-options'
    | 'static-ip'
    | 'trades'
    | 'payments'
    | 'notifications'
    | 'audit'
  >('approval-pending');
  const [reviewingRequest, setReviewingRequest] = useState<SubscriptionRequestRecord | null>(null);
  const [processingReview, setProcessingReview] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [subscriberFilter, setSubscriberFilter] = useState<SubscriberDirectoryFilter>('ALL');
  const [subFilter, setSubFilter] = useState<
    'ALL' | 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED' | 'SUSPENDED'
  >('ALL');

  const [isPlansMin, setIsPlansMin] = useState<boolean>(() => {
    try {
      return localStorage.getItem('min_admin_plans') === 'true';
    } catch {
      return false;
    }
  });

  // Plan Pricing form
  const [monthlyPrice, setMonthlyPrice] = useState<string>('10000');
  const [quarterlyPrice, setQuarterlyPrice] = useState<string>('25000');
  const [savingPlans, setSavingPlans] = useState<boolean>(false);

  // Add Subscriber Mobile Number form
  const [newMobile, setNewMobile] = useState<string>('');
  const [newFullName, setNewFullName] = useState<string>('');
  const [newEmail, setNewEmail] = useState<string>('');
  const [newEmailNotes, setNewEmailNotes] = useState<string>('');
  const [newApprovalStatus, setNewApprovalStatus] = useState<'APPROVED' | 'PENDING'>('APPROVED');
  const [newPlanCode, setNewPlanCode] = useState<'NONE' | SubscriptionPlanCode>('MONTHLY');
  const [newPlanStartDate, setNewPlanStartDate] = useState<string>(() => getTodayDateInput());
  const [addingSubscriber, setAddingSubscriber] = useState<boolean>(false);

  // Edit existing subscriber modal/inline row state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editMobile, setEditMobile] = useState<string>('');
  const [editName, setEditName] = useState<string>('');
  const [editEmail, setEditEmail] = useState<string>('');
  const [editNotes, setEditNotes] = useState<string>('');
  const [editStatus, setEditStatus] = useState<ApprovedEmailStatus>('APPROVED');
  const [editIsActive, setEditIsActive] = useState<boolean>(true);
  const [savingEdit, setSavingEdit] = useState<boolean>(false);

  // Manual Subscription Assign / Renew form
  const [assignIdentifier, setAssignIdentifier] = useState<string>('');
  const [assignPlan, setAssignPlan] = useState<SubscriptionPlanCode>('MONTHLY');
  const [assignStartDate, setAssignStartDate] = useState<string>(() => getTodayDateInput());
  const [assignAmount, setAssignAmount] = useState<string>('10000');
  const [assignTxId, setAssignTxId] = useState<string>('');
  const [assignNotes, setAssignNotes] = useState<string>('');
  const [assigning, setAssigning] = useState<boolean>(false);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmLogoutAll, setConfirmLogoutAll] = useState<boolean>(false);
  const [forcingLogoutAll, setForcingLogoutAll] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [sseConnected, setSseConnected] = useState<boolean>(false);
  const [recentlyArrivedIds, setRecentlyArrivedIds] = useState<Record<string, boolean>>({});

  // Shareable Subscriber Invite Link state
  const [shareBaseUrl, setShareBaseUrl] = useState<string>(() => getDefaultPublicBaseUrl());
  const [inviteCampaignName, setInviteCampaignName] = useState<string>('');
  const [inviteTargetPlan, setInviteTargetPlan] = useState<InviteTargetPlan>('ALL');
  const [inviteTargetMobile, setInviteTargetMobile] = useState<string>('');
  const [inviteWelcomeNote, setInviteWelcomeNote] = useState<string>('');
  const [creatingInvite, setCreatingInvite] = useState<boolean>(false);
  const [copiedInviteKey, setCopiedInviteKey] = useState<string | null>(null);

  const newPlanCalculatedExpiry = useMemo(() => {
    if (newPlanCode === 'NONE') return '—';
    return calculateExpiryDatePreview(newPlanStartDate, newPlanCode === 'QUARTERLY' ? 3 : 1);
  }, [newPlanCode, newPlanStartDate]);

  const assignCalculatedExpiry = useMemo(() => {
    return calculateExpiryDatePreview(assignStartDate, assignPlan === 'QUARTERLY' ? 3 : 1);
  }, [assignStartDate, assignPlan]);

  const [syncWarning, setSyncWarning] = useState<string | null>(null);
  const loadInFlightRef = useRef<boolean>(false);
  const lastValidDataRef = useRef<AdminDashboardData | null>(null);

  const loadDashboard = useCallback(async (silent: boolean = false) => {
    if (loadInFlightRef.current && silent) return;
    loadInFlightRef.current = true;
    try {
      const res = await authFetch(`/api/admin/subscriptions?_ts=${Date.now()}`, {
        cache: 'no-store',
      });
      const json = await safeJsonResponse(res);
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);

      const isValidPayload = Boolean(
        json &&
          typeof json === 'object' &&
          json.summary &&
          Array.isArray(json.approvedEmails) &&
          Array.isArray(json.subscriptions) &&
          Array.isArray(json.plans)
      );
      if (!isValidPayload) {
        throw new Error('Received empty or invalid subscriber payload from server.');
      }

      const prev = lastValidDataRef.current;
      const prevHadRows =
        Boolean(prev) &&
        ((prev?.approvedEmails?.length || 0) > 0 || (prev?.subscriptions?.length || 0) > 0);
      if (
        silent &&
        prevHadRows &&
        json.approvedEmails.length === 0 &&
        json.subscriptions.length === 0 &&
        json.plans.length === 0
      ) {
        setSyncWarning(
          'Auto-refresh returned an unexpectedly empty response. Preserving existing subscriber records.'
        );
        return;
      }

      lastValidDataRef.current = json;
      setData(json);
      setLastSyncedAt(new Date().toLocaleTimeString('en-IN', { hour12: false }));
      if (!silent) {
        const m = json.plans.find((p: any) => p.code === 'MONTHLY');
        const q = json.plans.find((p: any) => p.code === 'QUARTERLY');
        if (m) setMonthlyPrice(String(m.priceInr));
        if (q) setQuarterlyPrice(String(q.priceInr));
      }
      setError(null);
      setSyncWarning(null);
    } catch (err: any) {
      const msg = err?.message || 'Unable to sync subscriber data';
      if (lastValidDataRef.current) {
        // Preserve existing valid subscriber rows and display subtle connection warning
        setSyncWarning(`Connection warning (${msg}). Preserving displayed subscriber records.`);
      } else if (!silent) {
        setError(msg);
      }
    } finally {
      loadInFlightRef.current = false;
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadDashboard(false);
  }, [loadDashboard]);

  // Shared Admin SSE subscription + debounced sync + 30s fallback polling
  useEffect(() => {
    let active = true;
    let debounceTimer: number | null = null;

    const scheduleSilentLoad = () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (active) loadDashboard(true);
      }, 250);
    };

    const markArrived = (id?: string) => {
      if (!id) return;
      setRecentlyArrivedIds((prev) => ({ ...prev, [id]: true }));
      window.setTimeout(() => {
        setRecentlyArrivedIds((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }, 15000);
    };

    const unsubscribe = subscribeAdminEvents((evt) => {
      if (!active) return;
      if (evt.eventType === 'connected') {
        setSseConnected(true);
        return;
      }
      const payload = (evt.data || {}) as {
        type?: string;
        id?: string;
        mobileNumber?: string | null;
        fullName?: string | null;
        email?: string | null;
      };
      if (payload.type === 'APPROVAL_REQUESTED' || payload.type === 'SUBSCRIPTION_REQUESTED') {
        markArrived(payload.id);
        const who = payload.mobileNumber || payload.email || 'Subscriber';
        setBanner({
          type: 'success',
          text: `New Subscription Request from ${who}${
            payload.fullName ? ` (${payload.fullName})` : ''
          }. Review & approve below.`,
        });
        try {
          alertSoundManager.playBuyCallSound();
        } catch {
          // Audio context may require prior gesture
        }
      }
      scheduleSilentLoad();
    });

    const handleVisibleSync = () => {
      if (document.visibilityState === 'visible') {
        scheduleSilentLoad();
      }
    };
    window.addEventListener('focus', handleVisibleSync);
    document.addEventListener('visibilitychange', handleVisibleSync);

    return () => {
      active = false;
      if (debounceTimer) window.clearTimeout(debounceTimer);
      unsubscribe();
      setSseConnected(false);
      window.removeEventListener('focus', handleVisibleSync);
      document.removeEventListener('visibilitychange', handleVisibleSync);
    };
  }, [loadDashboard]);

  // Adaptive fallback polling: 10s when SSE is disconnected, 25s when SSE is live
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadDashboard(true);
      }
    }, sseConnected ? 25_000 : 10_000);
    return () => window.clearInterval(timer);
  }, [loadDashboard, sseConnected]);

  useEffect(() => {
    if (!data || !onStatsChange) return;
    const pendingCount =
      data.summary?.pendingApprovalCount ??
      Math.max(
        data.approvedEmails.filter((e) => e.status === 'PENDING').length,
        (data.subscriptionRequests || []).filter((r) => r.status === 'PENDING').length
      );
    onStatsChange({
      pendingApprovals: pendingCount,
    });
  }, [data, onStatsChange]);

  useEffect(() => {
    if (!data) return;
    const found = data.plans.find((p) => p.code === assignPlan);
    if (found) setAssignAmount(String(found.priceInr));
  }, [assignPlan, data]);

  const handleSavePlans = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPlans(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/plans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          monthlyPrice: Number(monthlyPrice) || 0,
          quarterlyPrice: Number(quarterlyPrice) || 0,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to save plan pricing');
      setData(json.dashboard);
      setBanner({ type: 'success', text: '1-Month & 3-Months plan pricing updated.' });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to update plan pricing' });
    } finally {
      setSavingPlans(false);
    }
  };

  const handleAddSubscriber = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanMobileDigits = newMobile.replace(/\D/g, '');
    const cleanEmail = newEmail.trim().toLowerCase();
    if (!cleanMobileDigits || cleanMobileDigits.length < 10) {
      setBanner({
        type: 'error',
        text: 'Please enter a valid 10-digit subscriber mobile number.',
      });
      return;
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setBanner({ type: 'error', text: 'Please enter a valid email address.' });
      return;
    }

    setAddingSubscriber(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/approved-emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mobileNumber: newMobile.trim(),
          email: cleanEmail || undefined,
          fullName: newFullName.trim() || undefined,
          status: newApprovalStatus,
          isActive: newApprovalStatus === 'APPROVED',
          notes: newEmailNotes.trim() || undefined,
          planCode:
            newApprovalStatus === 'APPROVED' && newPlanCode !== 'NONE'
              ? newPlanCode
              : undefined,
          startDate:
            newApprovalStatus === 'APPROVED' && newPlanCode !== 'NONE' && newPlanStartDate
              ? `${newPlanStartDate}T00:00:00.000Z`
              : undefined,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to add subscriber');
      setData(json.dashboard);
      const label = json.record.mobileNumber || json.record.email;
      setBanner({
        type: 'success',
        text: json.subscription
          ? `Added & approved ${label} with ${json.subscription.planName} (${json.subscription.startDate.slice(0, 10)} → ${json.subscription.expiryDate.slice(0, 10)}).`
          : `Saved ${label} (${json.record.status}${json.record.isActive ? ' · Active' : ' · Inactive'}).`,
      });
      setNewMobile('');
      setNewFullName('');
      setNewEmail('');
      setNewEmailNotes('');
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to add subscriber' });
    } finally {
      setAddingSubscriber(false);
    }
  };

  const handlePatchSubscriber = async (
    id: string,
    payload: {
      mobileNumber?: string;
      fullName?: string | null;
      email?: string;
      notes?: string | null;
      status?: ApprovedEmailStatus;
      isActive?: boolean;
    },
    successText: string
  ) => {
    setBusyId(id);
    setBanner(null);
    try {
      const res = await authFetch(`/api/admin/approved-emails/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Update failed');
      setData(json.dashboard);
      setBanner({ type: 'success', text: successText });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Subscriber update failed' });
    } finally {
      setBusyId(null);
    }
  };

  const openEditSubscriber = (rec: ApprovedEmailRecord) => {
    setEditingId(rec.id);
    setEditMobile(rec.mobileNumber || '');
    setEditName(rec.fullName || '');
    setEditEmail(rec.email.endsWith('@mobile.profitbull.local') ? '' : rec.email);
    setEditNotes(rec.notes || '');
    setEditStatus(rec.status);
    setEditIsActive(rec.isActive);
  };

  const handleSaveEditSubscriber = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId) return;
    setSavingEdit(true);
    setBanner(null);
    try {
      const res = await authFetch(`/api/admin/approved-emails/${editingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mobileNumber: editMobile.trim() || undefined,
          fullName: editName.trim() || null,
          email: editEmail.trim() || '',
          notes: editNotes.trim() || null,
          status: editStatus,
          isActive: editIsActive,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to update subscriber');
      setData(json.dashboard);
      setEditingId(null);
      setBanner({
        type: 'success',
        text: `Updated subscriber ${json.record.mobileNumber || json.record.email}.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Could not update subscriber' });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteSubscriber = async (id: string, label: string) => {
    setBusyId(id);
    setBanner(null);
    try {
      const res = await authFetch(`/api/admin/approved-emails/${id}`, { method: 'DELETE' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to delete subscriber');
      setData(json.dashboard);
      setConfirmDeleteId(null);
      if (editingId === id) setEditingId(null);
      setBanner({ type: 'success', text: `Deleted subscriber record ${label}.` });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Delete failed' });
    } finally {
      setBusyId(null);
    }
  };

  const handleManualAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTarget = assignIdentifier.trim();
    if (!cleanTarget) {
      setBanner({ type: 'error', text: 'Please select or enter an approved mobile number.' });
      return;
    }
    setAssigning(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/subscriptions/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: cleanTarget,
          planCode: assignPlan,
          startDate: assignStartDate ? `${assignStartDate}T00:00:00.000Z` : undefined,
          amountPaid: Number(assignAmount) || 0,
          transactionId: assignTxId.trim() || undefined,
          notes: assignNotes.trim() || undefined,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Assignment failed');
      setData(json.dashboard);
      setBanner({
        type: 'success',
        text: `Assigned ${json.subscription.planName} to ${
          json.subscription.mobileNumber || json.subscription.email
        } (${json.subscription.startDate.slice(0, 10)} → ${json.subscription.expiryDate.slice(0, 10)}).`,
      });
      setAssignIdentifier('');
      setAssignTxId('');
      setAssignNotes('');
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to assign subscription' });
    } finally {
      setAssigning(false);
    }
  };

  const handleSubAction = async (
    subId: string,
    action: 'EXTEND_1M' | 'EXTEND_3M' | 'RENEW_1M' | 'RENEW_3M' | 'SUSPEND' | 'CANCEL' | 'ACTIVATE',
    msg: string
  ) => {
    setBusyId(subId);
    setBanner(null);
    try {
      const res = await authFetch(`/api/admin/subscriptions/${subId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          startDate:
            action === 'RENEW_1M' || action === 'RENEW_3M'
              ? `${getTodayDateInput()}T00:00:00.000Z`
              : undefined,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Update failed');
      setData(json.dashboard);
      setBanner({ type: 'success', text: msg });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Subscription update failed' });
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveSubscriptionRequest = async (params: {
    requestId: string;
    planCode: SubscriptionPlanCode;
    startDate: string;
    notes?: string;
  }) => {
    setProcessingReview(true);
    setBanner(null);
    try {
      const isDirectSubscriber = params.requestId.startsWith('direct:');
      const endpoint = isDirectSubscriber
        ? `/api/admin/subscribers/${encodeURIComponent(params.requestId.slice(7))}/approve-plan`
        : `/api/admin/subscription-requests/${encodeURIComponent(params.requestId)}/approve`;
      const res = await authFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planCode: params.planCode,
          startDate: params.startDate,
          notes: params.notes,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to approve subscription request');
      }
      setData(json.dashboard);
      setReviewingRequest(null);
      const label =
        json.request?.mobileNumber ||
        json.subscription?.mobileNumber ||
        json.subscription?.email ||
        'Subscriber';
      const planLabel = params.planCode === 'QUARTERLY' ? '3 Months' : '1 Month';
      setBanner({
        type: 'success',
        text: `Approved ${label} with ${planLabel} plan (${json.subscription?.startDate?.slice(0, 10)} → ${json.subscription?.expiryDate?.slice(0, 10)}).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Subscription approval failed' });
    } finally {
      setProcessingReview(false);
    }
  };

  const openUnifiedApprovalForSubscriber = (rec: ApprovedEmailRecord) => {
    const matchingPending = (data?.subscriptionRequests || []).find(
      (r) =>
        r.status === 'PENDING' &&
        ((rec.mobileNumber && r.mobileNumber === rec.mobileNumber) ||
          (r.email && r.email === rec.email))
    );
    if (matchingPending) {
      setReviewingRequest(matchingPending);
      return;
    }
    setReviewingRequest({
      id: `direct:${rec.id}`,
      mobileNumber: rec.mobileNumber || rec.email,
      subscriberName: rec.fullName || null,
      email: rec.email,
      status: 'PENDING',
      requestedAt: rec.createdAt,
      selectedPlanCode: null,
      selectedPlanName: null,
      validityMonths: null,
      approvalDate: null,
      startDate: null,
      expiryDate: null,
      reviewedByAdminId: null,
      reviewedByAdminEmail: null,
      rejectionReason: null,
      notes: rec.notes || null,
      subscriptionId: null,
      approvalPopupAcknowledged: false,
      approvalPopupAcknowledgedAt: null,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    });
  };

  const handleRejectSubscriptionRequest = async (requestId: string, reason: string) => {
    setProcessingReview(true);
    setBusyId(requestId);
    setBanner(null);
    try {
      if (requestId.startsWith('direct:')) {
        const subscriberId = requestId.slice(7);
        const res = await authFetch(`/api/admin/approved-emails/${encodeURIComponent(subscriberId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'REJECTED', isActive: false, notes: reason }),
        });
        const json = await safeJsonResponse(res);
        if (!res.ok || !json.success) {
          throw new Error(json.error || 'Failed to reject subscriber');
        }
        setData(json.dashboard);
        setReviewingRequest(null);
        setBanner({
          type: 'success',
          text: `Rejected subscriber ${json.record?.mobileNumber || json.record?.email || ''}.`,
        });
        return;
      }
      const res = await authFetch(`/api/admin/subscription-requests/${encodeURIComponent(requestId)}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to reject subscription request');
      }
      setData(json.dashboard);
      setReviewingRequest(null);
      setBanner({
        type: 'success',
        text: `Rejected subscription request for ${json.request?.mobileNumber || 'subscriber'}.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Request rejection failed' });
    } finally {
      setProcessingReview(false);
      setBusyId(null);
    }
  };

  const handleForceLogoutSubscriber = async (rec: ApprovedEmailRecord, displayLabel: string) => {
    setBusyId(`logout-${rec.id}`);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/subscribers/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approvedId: rec.id,
          email: rec.email,
          mobileNumber: rec.mobileNumber || undefined,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to terminate session');
      setData(json.dashboard);
      setBanner({
        type: 'success',
        text: `Force-logged out ${displayLabel}. Active session has been terminated immediately.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Force logout failed' });
    } finally {
      setBusyId(null);
    }
  };

  const handleForceLogoutAll = async () => {
    setForcingLogoutAll(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/subscribers/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to terminate active sessions');
      }
      setData(json.dashboard);
      setConfirmLogoutAll(false);
      setBanner({
        type: 'success',
        text: `Terminated ${json.loggedOutCount ?? 0} active subscriber session(s).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to terminate active sessions' });
    } finally {
      setForcingLogoutAll(false);
    }
  };

  const handleExportCsv = async () => {
    try {
      const res = await authFetch('/api/admin/subscriptions/export');
      if (!res.ok) throw new Error('Export failed');
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nse-scanner-subscriptions-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'CSV export failed' });
    }
  };

  const buildInviteUrl = (code: string): string => {
    const base = (shareBaseUrl || getDefaultPublicBaseUrl()).replace(/\/+$/, '');
    return `${base}/?invite=${encodeURIComponent(code)}`;
  };

  const buildDirectSubscriberUrl = (mobileOrEmail: string, isMobile: boolean): string => {
    const base = (shareBaseUrl || getDefaultPublicBaseUrl()).replace(/\/+$/, '');
    if (isMobile) {
      const digits = mobileOrEmail.replace(/\D/g, '').slice(-10);
      return `${base}/?portal=subscriber&mobile=${encodeURIComponent(digits)}`;
    }
    return `${base}/?portal=subscriber`;
  };

  const buildAudiencePitchText = (link: SubscriberInviteLinkRecord): string => {
    const url = buildInviteUrl(link.code);
    const monthly = data?.plans.find((p) => p.code === 'MONTHLY')?.priceInr ?? 10000;
    const quarterly = data?.plans.find((p) => p.code === 'QUARTERLY')?.priceInr ?? 25000;
    const planLine =
      link.targetPlan === 'MONTHLY'
        ? `Monthly Plan (1 Calendar Month): Rs.${monthly.toLocaleString('en-IN')}`
        : link.targetPlan === 'QUARTERLY'
        ? `Quarterly Plan (3 Calendar Months): Rs.${quarterly.toLocaleString('en-IN')}`
        : `Plans: Monthly Rs.${monthly.toLocaleString('en-IN')} (1M) | Quarterly Rs.${quarterly.toLocaleString('en-IN')} (3M)`;
    return [
      `NSE Smart Intraday Scanner - ${link.campaignName}`,
      planLine,
      link.welcomeNote
        ? link.welcomeNote
        : 'Enter your registered mobile number on the portal to verify Admin approval and subscription validity.',
      `Subscriber Access Link: ${url}`,
    ].join('\n');
  };

  const handleCopyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedInviteKey(key);
      setTimeout(() => setCopiedInviteKey((cur) => (cur === key ? null : cur)), 2200);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const handleCreateInviteLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingInvite(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/invite-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campaignName: inviteCampaignName.trim() || undefined,
          targetPlan: inviteTargetPlan,
          targetMobile: inviteTargetMobile.trim() || undefined,
          welcomeNote: inviteWelcomeNote.trim() || undefined,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to generate link');
      setData(json.dashboard);
      const generatedUrl = buildInviteUrl(json.link.code);
      setBanner({
        type: 'success',
        text: `Generated subscriber link: ${generatedUrl}`,
      });
      setInviteCampaignName('');
      setInviteTargetMobile('');
      setInviteWelcomeNote('');
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Could not generate subscriber link' });
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleToggleInviteStatus = async (link: SubscriberInviteLinkRecord) => {
    setBusyId(`inv-${link.id}`);
    setBanner(null);
    try {
      const res = await authFetch(`/api/admin/invite-links/${link.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !link.isActive }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to update link');
      setData(json.dashboard);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Could not update link' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteInviteLink = async (link: SubscriberInviteLinkRecord) => {
    setBusyId(`inv-del-${link.id}`);
    setBanner(null);
    try {
      const res = await authFetch(`/api/admin/invite-links/${link.id}`, { method: 'DELETE' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to delete link');
      setData(json.dashboard);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Could not delete link' });
    } finally {
      setBusyId(null);
    }
  };

  const q = searchQuery.trim().toLowerCase();

  const subscriberRecords = useMemo(() => {
    if (!data) return [];
    return data.approvedEmails.filter((e) => e.email !== data.adminEmail);
  }, [data]);

  const filteredSubscribers = useMemo(() => {
    return subscriberRecords.filter((e) => {
      if (subscriberFilter === 'ONLINE' && !e.sessionInfo?.isOnline) return false;
      if (subscriberFilter === 'APPROVED' && e.status !== 'APPROVED') return false;
      if (subscriberFilter === 'PENDING' && e.status !== 'PENDING') return false;
      if (subscriberFilter === 'BLOCKED' && e.status !== 'BLOCKED') return false;
      if (
        subscriberFilter === 'REJECTED' &&
        e.status !== 'REJECTED' &&
        e.status !== 'BLOCKED'
      ) {
        return false;
      }
      if (subscriberFilter === 'ACTIVE' && !(e.status === 'APPROVED' && e.isActive)) return false;
      if (subscriberFilter === 'INACTIVE' && e.isActive && e.status !== 'BLOCKED') return false;

      if (!q) return true;
      return (
        e.email.toLowerCase().includes(q) ||
        (e.subscriberId || '').toLowerCase().includes(q) ||
        (e.mobileNumber || '').toLowerCase().includes(q) ||
        (e.fullName || '').toLowerCase().includes(q) ||
        (e.notes || '').toLowerCase().includes(q) ||
        (e.sessionInfo?.activeDeviceLabel || '').toLowerCase().includes(q) ||
        (e.sessionInfo?.activeDeviceId || '').toLowerCase().includes(q) ||
        e.status.toLowerCase().includes(q)
      );
    });
  }, [subscriberRecords, subscriberFilter, q]);

  const filteredSubscriptions = useMemo(() => {
    if (!data) return [];
    return data.subscriptions.filter((s) => {
      if (subFilter === 'ACTIVE' && s.status !== 'ACTIVE') return false;
      if (subFilter === 'EXPIRED' && s.status !== 'EXPIRED') return false;
      if (subFilter === 'EXPIRING_SOON' && (s.status !== 'ACTIVE' || s.daysRemaining > 7)) {
        return false;
      }
      if (subFilter === 'SUSPENDED' && s.status !== 'SUSPENDED' && s.status !== 'CANCELLED') {
        return false;
      }
      if (!q) return true;
      return (
        s.email.toLowerCase().includes(q) ||
        (s.mobileNumber || '').toLowerCase().includes(q) ||
        (s.fullName || '').toLowerCase().includes(q) ||
        (s.transactionId || '').toLowerCase().includes(q)
      );
    });
  }, [data, q, subFilter]);

  const filteredPayments = useMemo(() => {
    if (!data) return [];
    return data.payments.filter(
      (p) =>
        !q ||
        p.email.toLowerCase().includes(q) ||
        p.invoiceNumber.toLowerCase().includes(q) ||
        (p.transactionId || '').toLowerCase().includes(q)
    );
  }, [data, q]);

  if (loading && !data) {
    return (
      <div className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-12 flex flex-col items-center justify-center text-slate-400">
        <RefreshCw size={22} className="animate-spin text-emerald-400 mb-3" />
        <div className="text-xs font-medium">Loading Admin Console...</div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-[#0c1426] border border-rose-500/40 rounded-2xl p-6 text-rose-300 text-sm">
        {error || 'Unable to load Admin Dashboard.'}
      </div>
    );
  }

  const { summary } = data;
  const allSubscriptionRequests = data.subscriptionRequests || [];
  const pendingRequestItems = allSubscriptionRequests.filter((r) => r.status === 'PENDING');
  const rejectedRequestItems = allSubscriptionRequests.filter((r) => r.status === 'REJECTED');
  const filteredPendingRequestItems = pendingRequestItems.filter(
    (r) =>
      !q ||
      r.mobileNumber.toLowerCase().includes(q) ||
      (r.subscriberName || '').toLowerCase().includes(q)
  );
  const filteredRejectedRequestItems = rejectedRequestItems.filter(
    (r) =>
      !q ||
      r.mobileNumber.toLowerCase().includes(q) ||
      (r.subscriberName || '').toLowerCase().includes(q) ||
      (r.rejectionReason || '').toLowerCase().includes(q)
  );
  const filteredApprovedSubscribersList = subscriberRecords.filter(
    (e) =>
      e.status === 'APPROVED' &&
      (!q ||
        (e.mobileNumber || '').toLowerCase().includes(q) ||
        (e.fullName || '').toLowerCase().includes(q) ||
        e.email.toLowerCase().includes(q))
  );
  const activeSubscriptionsList = data.subscriptions.filter(
    (s) =>
      s.status === 'ACTIVE' &&
      (!q ||
        (s.mobileNumber || '').toLowerCase().includes(q) ||
        (s.fullName || '').toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q))
  );
  const expiredSubscriptionsList = data.subscriptions.filter(
    (s) =>
      s.status === 'EXPIRED' &&
      (!q ||
        (s.mobileNumber || '').toLowerCase().includes(q) ||
        (s.fullName || '').toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q))
  );

  const onlineCount = subscriberRecords.filter((e) => e.sessionInfo?.isOnline).length;
  const blockedCount = subscriberRecords.filter((e) => e.status === 'BLOCKED').length;
  const approvedActiveCount = subscriberRecords.filter((e) => e.status === 'APPROVED' && e.isActive).length;
  const rejectedCount = subscriberRecords.filter(
    (e) => e.status === 'REJECTED' || e.status === 'BLOCKED'
  ).length;
  const inactiveCount = subscriberRecords.filter((e) => !e.isActive).length;

  return (
    <div className="space-y-6">
      {syncWarning && (
        <div className="rounded-xl px-3.5 py-2.5 bg-amber-500/10 border border-amber-500/30 text-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <WifiOff size={14} className="text-amber-400 shrink-0" />
            <span>{syncWarning}</span>
          </div>
          <button
            type="button"
            onClick={() => loadDashboard(false)}
            className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-semibold text-[11px] cursor-pointer transition-colors"
          >
            Retry
          </button>
        </div>
      )}
      {/* Top Control Header */}
      <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-lg sm:text-xl font-bold text-white tracking-tight">
              Admin Subscriber &amp; Subscription Console
            </h1>
            {lastSyncedAt && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-emerald-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>
                  {sseConnected ? 'Real-Time Live' : 'Live Sync'} · {lastSyncedAt}
                </span>
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400 font-mono">
            Admin-Controlled Single-Device Access · Active Sessions: {summary.activeSessionCount} · Admin: {data.adminEmail}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {confirmLogoutAll ? (
            <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-rose-950/60 border border-rose-500/50 text-xs">
              <span className="text-rose-200 font-medium">
                Terminate {summary.activeSessionCount} active session(s)?
              </span>
              <button
                type="button"
                disabled={forcingLogoutAll}
                onClick={handleForceLogoutAll}
                className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-bold cursor-pointer"
              >
                {forcingLogoutAll ? 'Stopping...' : 'Confirm'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmLogoutAll(false)}
                className="px-2 py-1 text-slate-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              disabled={forcingLogoutAll}
              onClick={() => setConfirmLogoutAll(true)}
              className="min-h-[38px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-950/50 hover:bg-amber-900/50 border border-amber-500/45 text-amber-200 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors"
            >
              <Power size={13} />
              <span>Terminate All Active Sessions ({summary.activeSessionCount})</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            className="min-h-[38px] flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors"
          >
            <Download size={14} />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => loadDashboard(false)}
            className="min-h-[38px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#060b16] hover:bg-slate-900 border border-slate-700 text-slate-200 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors"
          >
            <RefreshCw size={13} />
            <span>Refresh</span>
          </button>
          {onLogout && (
            <button
              type="button"
              onClick={onLogout}
              className="min-h-[38px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#060b16] hover:bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors"
            >
              <LogOut size={13} />
              <span>Logout</span>
            </button>
          )}
        </div>
      </section>

      {banner && (
        <div
          className={`rounded-xl px-4 py-3 text-xs sm:text-sm font-medium flex items-center justify-between gap-3 border ${
            banner.type === 'success'
              ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-xs underline opacity-85 hover:opacity-100 shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Hairline-divided 4-Column KPI Summary */}
      <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-800/80">
          <div className="p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Approved &amp; Online</span>
              <ShieldCheck size={15} className="text-emerald-400" />
            </div>
            <div className="text-2xl font-bold text-white mt-1.5 font-mono tabular-nums">
              {summary.totalApprovedEmails}{' '}
              <span className="text-sm text-emerald-400">
                / {summary.activeSessionCount} online
              </span>
            </div>
            <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveSubTab('subscribers');
                  setSubscriberFilter('ONLINE');
                  setSearchQuery('');
                }}
                className="cursor-pointer text-emerald-300 underline-offset-2 hover:underline"
              >
                Online: {onlineCount}
              </button>
              <span>· Active: {summary.activeMobileCount} · Blocked: {blockedCount}</span>
            </div>
          </div>

          <div className="p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Active Subscriptions</span>
              <Users size={15} className="text-cyan-400" />
            </div>
            <div className="text-2xl font-bold text-white mt-1.5 font-mono tabular-nums">
              {summary.activeSubscriptionsCount}
            </div>
            <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
              1M: {summary.monthlyActiveCount} · 3M: {summary.quarterlyActiveCount}
            </div>
          </div>

          <div className="p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Expiring ≤7d / Expired</span>
              <Clock size={15} className="text-amber-400" />
            </div>
            <div className="text-2xl font-bold text-amber-300 mt-1.5 font-mono tabular-nums">
              {summary.expiringSoonCount}{' '}
              <span className="text-sm text-rose-400">/ {summary.expiredSubscriptionsCount}</span>
            </div>
            <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
              Inactive Mobiles: {summary.inactiveMobileCount}
            </div>
          </div>

          <div className="p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Recorded Revenue</span>
              <IndianRupee size={15} className="text-emerald-400" />
            </div>
            <div className="text-2xl font-bold text-emerald-400 mt-1.5 font-mono tabular-nums">
              ₹{summary.totalRevenueInr.toLocaleString('en-IN')}
            </div>
            <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
              Rejected/Suspended: {summary.rejectedCount + summary.suspendedOrCancelledCount}
            </div>
          </div>
        </div>
      </section>

      {/* Dedicated Dashboard Section: Approval Pending */}
      <ApprovalPendingBannerSection
        pendingRequests={pendingRequestItems}
        recentlyArrivedIds={recentlyArrivedIds}
        busyId={busyId}
        onSelectRequest={(req) => setReviewingRequest(req)}
        onRejectRequest={(req) =>
          handleRejectSubscriptionRequest(req.id, 'Rejected by Administrator')
        }
      />

      {/* Primary Admin Management Forms: 1) Add Subscriber Mobile  2) Assign Subscription & Validity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Form A: Add New Subscriber Mobile Number */}
        <form
          onSubmit={handleAddSubscriber}
          className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-5 space-y-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm sm:text-base font-bold text-white flex items-center gap-2">
              <UserPlus size={16} className="text-emerald-400" />
              <span>Add New Subscriber Mobile Number</span>
            </h2>
            <span className="text-[11px] font-mono text-slate-400">Admin Controlled</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="add-mobile" className="text-xs text-slate-400 block mb-1">
                Mobile Number *
              </label>
              <input
                id="add-mobile"
                type="tel"
                required
                inputMode="numeric"
                placeholder="e.g. 9876543210"
                value={newMobile}
                onChange={(e) => setNewMobile(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
              />
            </div>
            <div>
              <label htmlFor="add-name" className="text-xs text-slate-400 block mb-1">
                Subscriber Name
              </label>
              <input
                id="add-name"
                type="text"
                placeholder="Full Name"
                value={newFullName}
                onChange={(e) => setNewFullName(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="add-email" className="text-xs text-slate-400 block mb-1">
                Email ID (Optional)
              </label>
              <input
                id="add-email"
                type="email"
                placeholder="trader@example.com"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
              />
            </div>
            <div>
              <label htmlFor="add-approval-status" className="text-xs text-slate-400 block mb-1">
                Approval Status
              </label>
              <select
                id="add-approval-status"
                value={newApprovalStatus}
                onChange={(e) =>
                  setNewApprovalStatus(e.target.value === 'PENDING' ? 'PENDING' : 'APPROVED')
                }
                className="w-full h-10 px-3 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
              >
                <option value="APPROVED">Approved &amp; Active</option>
                <option value="PENDING">Pending Approval</option>
              </select>
            </div>
          </div>

          {newApprovalStatus === 'APPROVED' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 rounded-xl bg-[#080f1f] border border-slate-800/80">
              <div>
                <label htmlFor="add-plan" className="text-[11px] text-slate-400 block mb-1">
                  Subscription Plan
                </label>
                <select
                  id="add-plan"
                  value={newPlanCode}
                  onChange={(e) =>
                    setNewPlanCode(e.target.value as 'NONE' | SubscriptionPlanCode)
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
                >
                  <option value="MONTHLY">1 Month (Monthly)</option>
                  <option value="QUARTERLY">3 Months (Quarterly)</option>
                  <option value="NONE">Approve Only (No Plan Yet)</option>
                </select>
              </div>
              <div>
                <label htmlFor="add-start-date" className="text-[11px] text-slate-400 block mb-1">
                  Start Date
                </label>
                <input
                  id="add-start-date"
                  type="date"
                  disabled={newPlanCode === 'NONE'}
                  value={newPlanStartDate}
                  onChange={(e) => setNewPlanStartDate(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-white disabled:opacity-40 focus:outline-none focus:border-emerald-400"
                />
              </div>
              <div>
                <div className="text-[11px] text-slate-400 mb-1">Auto Expiry Date</div>
                <div className="h-9 px-3 rounded-lg bg-[#060b16] border border-slate-800 text-xs font-mono text-emerald-300 flex items-center tabular-nums">
                  {newPlanCalculatedExpiry}
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center pt-1">
            <input
              type="text"
              placeholder="Admin notes (optional)"
              value={newEmailNotes}
              onChange={(e) => setNewEmailNotes(e.target.value)}
              className="sm:col-span-2 h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
            />
            <button
              type="submit"
              disabled={addingSubscriber}
              className="h-10 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors"
            >
              {addingSubscriber
                ? 'Saving...'
                : newApprovalStatus === 'APPROVED'
                ? 'Add & Approve Mobile'
                : 'Add as Pending'}
            </button>
          </div>
        </form>

        {/* Form B: Assign / Renew Subscription Plan Manually */}
        <form
          onSubmit={handleManualAssign}
          className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-5 space-y-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm sm:text-base font-bold text-white flex items-center gap-2">
              <CalendarPlus size={16} className="text-cyan-400" />
              <span>Assign / Renew Subscription Plan</span>
            </h2>
            <span className="text-[11px] font-mono text-slate-400">1M / 3M Validity</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="assign-target" className="text-xs text-slate-400 block mb-1">
                Approved Mobile Number *
              </label>
              <input
                id="assign-target"
                type="text"
                required
                list="approved-subscriber-options"
                placeholder="Select or enter approved mobile number"
                value={assignIdentifier}
                onChange={(e) => setAssignIdentifier(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
              />
              <datalist id="approved-subscriber-options">
                {subscriberRecords
                  .filter((a) => a.status === 'APPROVED' && a.isActive)
                  .map((a) => (
                    <option
                      key={a.id}
                      value={a.mobileNumber || a.email}
                      label={a.fullName || undefined}
                    />
                  ))}
              </datalist>
            </div>
            <div>
              <label htmlFor="assign-duration" className="text-xs text-slate-400 block mb-1">
                Plan Duration
              </label>
              <select
                id="assign-duration"
                value={assignPlan}
                onChange={(e) => setAssignPlan(e.target.value as SubscriptionPlanCode)}
                className="w-full h-10 px-3 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
              >
                <option value="MONTHLY">1 Month Subscription</option>
                <option value="QUARTERLY">3 Months Subscription</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="assign-start" className="text-xs text-slate-400 block mb-1">
                Start Date
              </label>
              <input
                id="assign-start"
                type="date"
                required
                value={assignStartDate}
                onChange={(e) => setAssignStartDate(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-[#060b16] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
              />
            </div>
            <div>
              <div className="text-xs text-slate-400 mb-1">Auto-Calculated Expiry</div>
              <div className="h-10 px-3.5 rounded-xl bg-[#080f1f] border border-slate-800 text-xs font-mono text-emerald-300 flex items-center font-semibold tabular-nums">
                {assignCalculatedExpiry}
              </div>
            </div>
            <div>
              <label htmlFor="assign-amount" className="text-xs text-slate-400 block mb-1">
                Amount ₹
              </label>
              <input
                id="assign-amount"
                type="number"
                min={0}
                value={assignAmount}
                onChange={(e) => setAssignAmount(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-xs font-mono text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center pt-1">
            <input
              type="text"
              placeholder="Transaction / Receipt Ref (optional)"
              value={assignTxId}
              onChange={(e) => setAssignTxId(e.target.value)}
              className="h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-xs font-mono text-white"
            />
            <input
              type="text"
              placeholder="Subscription notes (optional)"
              value={assignNotes}
              onChange={(e) => setAssignNotes(e.target.value)}
              className="h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white"
            />
            <button
              type="submit"
              disabled={assigning}
              className="h-10 px-4 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors"
            >
              {assigning ? 'Assigning...' : 'Activate Plan'}
            </button>
          </div>
        </form>
      </div>

      {/* Main Directory & Management Panel */}
      <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-800/80 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                {
                  id: 'approval-pending',
                  label: `Approval Pending (${pendingRequestItems.length})`,
                  icon: Clock,
                },
                {
                  id: 'approved-subscribers',
                  label: `Approved Subscribers (${summary.totalApprovedEmails})`,
                  icon: ShieldCheck,
                },
                {
                  id: 'active-subscriptions',
                  label: `Active Subscriptions (${summary.activeSubscriptionsCount})`,
                  icon: Users,
                },
                {
                  id: 'expired-subscriptions',
                  label: `Expired Subscriptions (${summary.expiredSubscriptionsCount})`,
                  icon: Ban,
                },
                {
                  id: 'rejected-requests',
                  label: `Rejected Requests (${rejectedRequestItems.length})`,
                  icon: XCircle,
                },
                {
                  id: 'subscribers',
                  label: `Subscriber Directory (${subscriberRecords.length})`,
                  icon: Smartphone,
                },
                {
                  id: 'subscriptions',
                  label: `All Plans (${data.subscriptions.length})`,
                  icon: CalendarPlus,
                },
                {
                  id: 'fo-monitor',
                  label: 'F&O Auto Monitor',
                  icon: Activity,
                },
                {
                  id: 'sensex-options',
                  label: 'SENSEX Options (BSE)',
                  icon: CandlestickChart,
                },
                {
                  id: 'static-ip',
                  label: 'Static Outbound IP',
                  icon: ShieldCheck,
                },
                {
                  id: 'trades',
                  label: 'Trading History',
                  icon: CandlestickChart,
                },
                { id: 'payments', label: `Payments (${data.payments.length})`, icon: Receipt },
                { id: 'notifications', label: `Alerts (${data.notifications.length})`, icon: Bell },
                {
                  id: 'audit',
                  label: `Activity & Audit (${(data.subscriptionActivityLog || []).length})`,
                  icon: History,
                },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveSubTab(t.id)}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    activeSubTab === t.id
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-[#060b16] text-slate-300 border border-slate-800 hover:text-white'
                  }`}
                >
                  <Icon size={13} />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full md:w-72 shrink-0">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              placeholder="Search mobile number, name, or ref..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full h-10 pl-9 pr-3 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
            />
          </div>
        </div>

        {/* Dedicated Workflow Sections */}
        {activeSubTab === 'approval-pending' && (
          <ApprovalPendingTabTable
            requests={filteredPendingRequestItems}
            busyId={busyId}
            onSelectRequest={(req) => setReviewingRequest(req)}
            onRejectRequest={(req) =>
              handleRejectSubscriptionRequest(req.id, 'Rejected by Administrator')
            }
          />
        )}

        {activeSubTab === 'approved-subscribers' && (
          <ApprovedSubscribersTabTable
            records={filteredApprovedSubscribersList}
            requests={allSubscriptionRequests}
            onAssignPlan={(mobileOrEmail) => {
              setAssignIdentifier(mobileOrEmail);
              document.getElementById('assign-target')?.focus();
            }}
          />
        )}

        {activeSubTab === 'active-subscriptions' && (
          <SubscriptionSliceTable
            subscriptions={activeSubscriptionsList}
            mode="ACTIVE"
            busyId={busyId}
            onSubAction={handleSubAction}
          />
        )}

        {activeSubTab === 'expired-subscriptions' && (
          <SubscriptionSliceTable
            subscriptions={expiredSubscriptionsList}
            mode="EXPIRED"
            busyId={busyId}
            onSubAction={handleSubAction}
          />
        )}

        {activeSubTab === 'rejected-requests' && (
          <RejectedRequestsTabTable requests={filteredRejectedRequestItems} />
        )}

        {activeSubTab === 'fo-monitor' && <AdminFOMonitorTab />}

        {activeSubTab === 'sensex-options' && <AdminSensexControlsPanel />}

        {activeSubTab === 'static-ip' && <AdminStaticIpManagementPanel />}

        {/* Tab 1: Subscriber Mobile Number Management */}
        {activeSubTab === 'subscribers' && (
          <div>
            {/* Filters: All, Online Now, Approved, Pending, Blocked, Rejected, Active, Inactive */}
            <div className="px-5 py-3 bg-[#080f1f] border-b border-slate-800/80 flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'ALL', label: `All (${subscriberRecords.length})` },
                  { id: 'ONLINE', label: `Online Now (${onlineCount})` },
                  { id: 'APPROVED', label: `Approved (${summary.totalApprovedEmails})` },
                  { id: 'PENDING', label: `Pending (${summary.pendingApprovalCount})` },
                  { id: 'BLOCKED', label: `Blocked (${blockedCount})` },
                  { id: 'REJECTED', label: `Rejected (${rejectedCount})` },
                  { id: 'ACTIVE', label: `Active (${approvedActiveCount})` },
                  { id: 'INACTIVE', label: `Inactive (${inactiveCount})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSubscriberFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                    subscriberFilter === f.id
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {filteredSubscribers.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400 space-y-2.5">
                <div>No subscriber mobile records match the selected filter or search.</div>
                {q && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="px-3.5 py-1.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-emerald-300 font-semibold cursor-pointer"
                  >
                    Clear Search
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="border-b border-slate-800/80 bg-[#080f1f] text-xs font-medium text-slate-400">
                      <th className="py-3 px-5">Mobile &amp; Subscriber</th>
                      <th className="py-3 px-4">Approval &amp; Dates</th>
                      <th className="py-3 px-4">Active Device &amp; Session</th>
                      <th className="py-3 px-4">Subscription Start → Expiry</th>
                      <th className="py-3 px-5 text-right">Admin Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {filteredSubscribers.map((rec) => {
                      const displayLabel = rec.mobileNumber || displayEmailLabel(rec.email);
                      const isEditingRow = editingId === rec.id;
                      const latestSub = rec.latestSubscription;
                      const sess = rec.sessionInfo;
                      const isOnline = Boolean(sess?.isOnline);

                      if (isEditingRow) {
                        return (
                          <tr key={rec.id} className="bg-[#080f1f]">
                            <td colSpan={5} className="p-4 sm:p-5">
                              <form onSubmit={handleSaveEditSubscriber} className="space-y-3">
                                <div className="flex items-center justify-between">
                                  <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider font-mono">
                                    Edit Subscriber Details · {displayLabel}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setEditingId(null)}
                                    className="text-xs text-slate-400 hover:text-white cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                                  <input
                                    type="tel"
                                    placeholder="Mobile Number"
                                    value={editMobile}
                                    onChange={(e) => setEditMobile(e.target.value)}
                                    className="h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-white"
                                  />
                                  <input
                                    type="text"
                                    placeholder="Full Name"
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                    className="h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white"
                                  />
                                  <input
                                    type="email"
                                    placeholder="Email (Optional)"
                                    value={editEmail}
                                    onChange={(e) => setEditEmail(e.target.value)}
                                    className="h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white"
                                  />
                                  <select
                                    value={editStatus}
                                    onChange={(e) =>
                                      setEditStatus(e.target.value as ApprovedEmailStatus)
                                    }
                                    className="h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white"
                                  >
                                    <option value="APPROVED">APPROVED</option>
                                    <option value="PENDING">PENDING</option>
                                    <option value="REJECTED">REJECTED</option>
                                    <option value="BLOCKED">BLOCKED</option>
                                  </select>
                                  <select
                                    value={editIsActive ? 'ACTIVE' : 'INACTIVE'}
                                    onChange={(e) => setEditIsActive(e.target.value === 'ACTIVE')}
                                    className="h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white"
                                  >
                                    <option value="ACTIVE">Mobile Active</option>
                                    <option value="INACTIVE">Mobile Inactive</option>
                                  </select>
                                  <button
                                    type="submit"
                                    disabled={savingEdit}
                                    className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer"
                                  >
                                    {savingEdit ? 'Saving...' : 'Save Changes'}
                                  </button>
                                </div>
                                <input
                                  type="text"
                                  placeholder="Notes"
                                  value={editNotes}
                                  onChange={(e) => setEditNotes(e.target.value)}
                                  className="w-full h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-white"
                                />
                              </form>
                            </td>
                          </tr>
                        );
                      }

                      return (
                        <tr key={rec.id} className="hover:bg-slate-900/35">
                          <td className="py-3.5 px-5">
                            <div className="font-mono text-white font-semibold flex items-center gap-1.5 text-xs sm:text-sm">
                              <Smartphone size={13} className="text-cyan-400 shrink-0" />
                              <span>{rec.mobileNumber || displayEmailLabel(rec.email)}</span>
                            </div>
                            <div className="text-xs text-slate-300 mt-0.5">
                              {rec.fullName || 'Unnamed Subscriber'}
                            </div>
                            {rec.subscriberId && (
                              <div className="font-mono text-[11px] text-cyan-300 tabular-nums mt-0.5">
                                ID: {rec.subscriberId}
                              </div>
                            )}
                            {!rec.email.endsWith('@mobile.profitbull.local') && (
                              <div className="font-mono text-[11px] text-slate-400">
                                {rec.email}
                              </div>
                            )}
                            {rec.notes && (
                              <div className="text-[11px] text-slate-500 mt-0.5">{rec.notes}</div>
                            )}
                          </td>

                          <td className="py-3.5 px-4 font-mono text-xs tabular-nums">
                            <div
                              className={`font-semibold ${
                                rec.status === 'APPROVED'
                                  ? 'text-emerald-400'
                                  : rec.status === 'PENDING'
                                  ? 'text-amber-300'
                                  : 'text-rose-400'
                              }`}
                            >
                              {rec.status} ·{' '}
                              <span className={rec.isActive ? 'text-cyan-300' : 'text-rose-300'}>
                                {rec.isActive ? 'Active' : 'Inactive'}
                              </span>
                            </div>
                            <div className="text-slate-400 mt-0.5">
                              Reg: {formatDateShort(rec.createdAt)}
                            </div>
                            <div className="text-slate-400">
                              Appr: {formatDateShort(rec.approvedAt)}
                            </div>
                          </td>

                          <td className="py-3.5 px-4 font-mono text-xs tabular-nums">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`w-2 h-2 rounded-full ${
                                  isOnline ? 'bg-emerald-400 animate-pulse' : 'bg-slate-600'
                                }`}
                              />
                              <span
                                className={`font-semibold ${
                                  isOnline ? 'text-emerald-300' : 'text-slate-400'
                                }`}
                              >
                                {isOnline ? 'Online' : 'Offline'}
                              </span>
                            </div>
                            {isOnline ? (
                              <>
                                <div className="text-slate-200 mt-0.5 truncate max-w-[200px]" title={sess?.activeDeviceLabel || sess?.activeDeviceId || ''}>
                                  {sess?.activeDeviceLabel || 'Registered Device'}
                                </div>
                                <div className="text-[11px] text-slate-400">
                                  Sess: {sess?.activeSessionId?.slice(0, 14)}… · Dev: {sess?.activeDeviceId?.slice(0, 12)}
                                </div>
                                <div className="text-[11px] text-slate-400">
                                  Login: {formatDateTimeShort(sess?.lastLoginAt)}
                                  {sess?.lastLoginIp ? ` (${sess.lastLoginIp})` : ''}
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="text-[11px] text-slate-400 mt-0.5">
                                  Last Login: {formatDateTimeShort(sess?.lastLoginAt)}
                                </div>
                                {sess?.activeDeviceLabel && (
                                  <div className="text-[11px] text-slate-500">
                                    Device: {sess.activeDeviceLabel}
                                  </div>
                                )}
                                {sess?.lastTerminatedReason && (
                                  <div className="text-[11px] text-amber-300/80">
                                    {sess.lastTerminatedReason}
                                  </div>
                                )}
                              </>
                            )}
                          </td>

                          <td className="py-3.5 px-4 font-mono text-xs tabular-nums">
                            {latestSub ? (
                              <>
                                <div
                                  className={`font-semibold ${
                                    latestSub.status === 'ACTIVE'
                                      ? 'text-emerald-400'
                                      : latestSub.status === 'EXPIRED'
                                      ? 'text-rose-400'
                                      : 'text-amber-300'
                                  }`}
                                >
                                  {latestSub.planCode === 'QUARTERLY' ? '3 Months' : '1 Month'} ·{' '}
                                  {latestSub.status}
                                </div>
                                <div className="text-slate-300 mt-0.5">
                                  {formatDateShort(latestSub.startDate)} →{' '}
                                  {formatDateShort(latestSub.expiryDate)}
                                </div>
                              </>
                            ) : (
                              <div className="text-slate-500">No subscription assigned</div>
                            )}
                          </td>

                          <td className="py-3.5 px-5 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {isOnline && (
                                <button
                                  type="button"
                                  disabled={busyId === `logout-${rec.id}`}
                                  onClick={() => handleForceLogoutSubscriber(rec, displayLabel)}
                                  className="h-8 px-2.5 rounded-lg bg-amber-950/60 hover:bg-amber-900/70 border border-amber-500/45 text-amber-200 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                                  title="Terminate active device session immediately"
                                >
                                  <LogOut size={12} />
                                  <span>Force Logout</span>
                                </button>
                              )}

                              {rec.status === 'BLOCKED' ? (
                                <button
                                  type="button"
                                  disabled={busyId === rec.id}
                                  onClick={() => openUnifiedApprovalForSubscriber(rec)}
                                  className="h-8 px-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                                >
                                  <Check size={12} />
                                  <span>Unblock &amp; Approve</span>
                                </button>
                              ) : (
                                <>
                                  {rec.status !== 'APPROVED' && (
                                    <button
                                      type="button"
                                      disabled={busyId === rec.id}
                                      onClick={() => openUnifiedApprovalForSubscriber(rec)}
                                      className="h-8 px-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                                    >
                                      <Check size={12} />
                                      <span>Approve Subscription</span>
                                    </button>
                                  )}

                                  {rec.status === 'PENDING' && (
                                    <button
                                      type="button"
                                      disabled={busyId === rec.id}
                                      onClick={() => {
                                        const pendingReq = allSubscriptionRequests.find(
                                          (r) =>
                                            r.status === 'PENDING' &&
                                            ((rec.mobileNumber && r.mobileNumber === rec.mobileNumber) ||
                                              (r.email && r.email === rec.email))
                                        );
                                        if (pendingReq) {
                                          handleRejectSubscriptionRequest(
                                            pendingReq.id,
                                            'Rejected by Administrator'
                                          );
                                        } else {
                                          handlePatchSubscriber(
                                            rec.id,
                                            { status: 'REJECTED', isActive: false },
                                            `Rejected mobile number ${displayLabel}.`
                                          );
                                        }
                                      }}
                                      className="h-8 px-2.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/40 text-rose-200 text-xs font-semibold cursor-pointer"
                                    >
                                      Reject
                                    </button>
                                  )}
                                </>
                              )}

                              {rec.status === 'APPROVED' && (
                                <button
                                  type="button"
                                  disabled={busyId === rec.id}
                                  onClick={() =>
                                    handlePatchSubscriber(
                                      rec.id,
                                      { isActive: !rec.isActive },
                                      `${rec.isActive ? 'Deactivated' : 'Activated'} ${displayLabel}.`
                                    )
                                  }
                                  className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                                    rec.isActive
                                      ? 'bg-[#080f1f] hover:bg-amber-950/50 border-amber-500/40 text-amber-300'
                                      : 'bg-emerald-950/60 hover:bg-emerald-900/60 border-emerald-500/40 text-emerald-300'
                                  }`}
                                >
                                  <Power size={12} />
                                  <span>{rec.isActive ? 'Deactivate' : 'Activate'}</span>
                                </button>
                              )}

                              {rec.status !== 'BLOCKED' && (
                                <button
                                  type="button"
                                  disabled={busyId === rec.id}
                                  onClick={() =>
                                    handlePatchSubscriber(
                                      rec.id,
                                      { status: 'BLOCKED', isActive: false },
                                      `Blocked subscriber ${displayLabel} and revoked active sessions.`
                                    )
                                  }
                                  className="h-8 px-2.5 rounded-lg bg-rose-950/50 hover:bg-rose-900/60 border border-rose-500/40 text-rose-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                                  title="Block subscriber & terminate session"
                                >
                                  <Ban size={12} />
                                  <span>Block</span>
                                </button>
                              )}

                              {rec.status === 'APPROVED' && rec.isActive && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAssignIdentifier(rec.mobileNumber || rec.email);
                                    document.getElementById('assign-target')?.focus();
                                  }}
                                  className="h-8 px-2.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-cyan-300 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <CalendarPlus size={12} />
                                  <span>{latestSub ? 'Renew/Plan' : 'Assign Plan'}</span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => openEditSubscriber(rec)}
                                className="h-8 px-2.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                                title="Edit subscriber details"
                              >
                                <Pencil size={12} />
                                <span>Edit</span>
                              </button>

                              {confirmDeleteId === rec.id ? (
                                <span className="inline-flex items-center gap-1.5 px-2 h-8 rounded-lg bg-rose-950/60 border border-rose-500/40">
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteSubscriber(rec.id, displayLabel)}
                                    className="text-xs font-bold text-rose-300 cursor-pointer"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="text-xs text-slate-300 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(rec.id)}
                                  className="h-8 w-8 rounded-lg bg-[#080f1f] hover:bg-rose-950/60 border border-slate-700 text-slate-400 hover:text-rose-300 flex items-center justify-center cursor-pointer"
                                  title="Delete subscriber record"
                                >
                                  <Trash2 size={13} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Subscription Lifecycle Management */}
        {activeSubTab === 'subscriptions' && (
          <div>
            <div className="px-5 py-3 bg-[#080f1f] border-b border-slate-800/80 flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'ALL', label: 'All History' },
                  { id: 'ACTIVE', label: 'Active' },
                  { id: 'EXPIRING_SOON', label: 'Expiring ≤7d' },
                  { id: 'EXPIRED', label: 'Expired' },
                  { id: 'SUSPENDED', label: 'Inactive / Suspended' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSubFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                    subFilter === f.id
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {filteredSubscriptions.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No subscription records match the current filter.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="border-b border-slate-800/80 bg-[#080f1f] text-xs font-medium text-slate-400">
                      <th className="py-3 px-5">Subscriber</th>
                      <th className="py-3 px-4">Plan &amp; Amount</th>
                      <th className="py-3 px-4">Start → Expiry</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-5 text-right">Validity Controls</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {filteredSubscriptions.map((sub) => (
                      <tr key={sub.id} className="hover:bg-slate-900/35">
                        <td className="py-3.5 px-5">
                          <div className="font-semibold text-white">
                            {sub.fullName || sub.mobileNumber || displayEmailLabel(sub.email)}
                          </div>
                          <div className="font-mono text-xs text-slate-400">
                            {sub.mobileNumber || displayEmailLabel(sub.email)}
                          </div>
                          {sub.transactionId && (
                            <div className="font-mono text-[11px] text-slate-500">
                              Ref: {sub.transactionId}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 font-mono">
                          <div
                            className={
                              sub.planCode === 'QUARTERLY'
                                ? 'text-emerald-400 font-semibold'
                                : 'text-cyan-300 font-semibold'
                            }
                          >
                            {sub.planName} ({sub.validityMonths}M)
                          </div>
                          <div className="text-slate-200 mt-0.5 tabular-nums">
                            ₹{sub.amountPaid.toLocaleString('en-IN')}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-xs tabular-nums">
                          <div className="text-slate-200">
                            {sub.startDate.slice(0, 10)} → {sub.expiryDate.slice(0, 10)}
                          </div>
                          <div className="text-slate-400 mt-0.5">{sub.daysRemaining} days left</div>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-xs font-semibold">
                          <span
                            className={
                              sub.status === 'ACTIVE'
                                ? 'text-emerald-400'
                                : sub.status === 'EXPIRED'
                                ? 'text-rose-400'
                                : 'text-amber-300'
                            }
                          >
                            {sub.status}
                          </span>
                        </td>
                        <td className="py-3.5 px-5 text-right">
                          <div className="inline-flex flex-wrap justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={busyId === sub.id}
                              onClick={() =>
                                handleSubAction(
                                  sub.id,
                                  'EXTEND_1M',
                                  `Extended ${sub.mobileNumber || sub.email} by +1 calendar month.`
                                )
                              }
                              className="h-8 px-2.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-cyan-300 text-xs font-semibold cursor-pointer"
                            >
                              +1M
                            </button>
                            <button
                              type="button"
                              disabled={busyId === sub.id}
                              onClick={() =>
                                handleSubAction(
                                  sub.id,
                                  'EXTEND_3M',
                                  `Extended ${sub.mobileNumber || sub.email} by +3 calendar months.`
                                )
                              }
                              className="h-8 px-2.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-emerald-300 text-xs font-semibold cursor-pointer"
                            >
                              +3M
                            </button>

                            {sub.status === 'EXPIRED' && (
                              <>
                                <button
                                  type="button"
                                  disabled={busyId === sub.id}
                                  onClick={() =>
                                    handleSubAction(
                                      sub.id,
                                      'RENEW_1M',
                                      `Renewed ${sub.mobileNumber || sub.email} for 1 Month starting today.`
                                    )
                                  }
                                  className="h-8 px-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <RotateCw size={11} />
                                  <span>Renew 1M</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busyId === sub.id}
                                  onClick={() =>
                                    handleSubAction(
                                      sub.id,
                                      'RENEW_3M',
                                      `Renewed ${sub.mobileNumber || sub.email} for 3 Months starting today.`
                                    )
                                  }
                                  className="h-8 px-2.5 rounded-lg bg-emerald-950/70 hover:bg-emerald-900/70 border border-emerald-500/45 text-emerald-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <RotateCw size={11} />
                                  <span>Renew 3M</span>
                                </button>
                              </>
                            )}

                            {sub.status === 'ACTIVE' ? (
                              <button
                                type="button"
                                disabled={busyId === sub.id}
                                onClick={() =>
                                  handleSubAction(
                                    sub.id,
                                    'SUSPEND',
                                    `Deactivated subscription for ${sub.mobileNumber || sub.email}.`
                                  )
                                }
                                className="h-8 px-2.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-amber-300 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                              >
                                <PauseCircle size={12} />
                                <span>Deactivate</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busyId === sub.id}
                                onClick={() =>
                                  handleSubAction(
                                    sub.id,
                                    'ACTIVATE',
                                    `Activated subscription for ${sub.mobileNumber || sub.email}.`
                                  )
                                }
                                className="h-8 px-2.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-emerald-300 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                              >
                                <PlayCircle size={12} />
                                <span>Activate</span>
                              </button>
                            )}

                            {sub.status !== 'CANCELLED' && (
                              <button
                                type="button"
                                disabled={busyId === sub.id}
                                onClick={() =>
                                  handleSubAction(
                                    sub.id,
                                    'CANCEL',
                                    `Cancelled subscription for ${sub.mobileNumber || sub.email}.`
                                  )
                                }
                                className="h-8 px-2.5 rounded-lg bg-[#080f1f] hover:bg-rose-950/50 border border-slate-700 text-rose-300 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                              >
                                <XCircle size={12} />
                                <span>Cancel</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Payment History */}
        {activeSubTab === 'payments' && (
          <div className="overflow-x-auto">
            {filteredPayments.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">No payments recorded yet.</div>
            ) : (
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-slate-800/80 bg-[#080f1f] text-xs font-medium text-slate-400">
                    <th className="py-3 px-5">Invoice &amp; Order</th>
                    <th className="py-3 px-4">Account</th>
                    <th className="py-3 px-4">Plan &amp; Amount</th>
                    <th className="py-3 px-4">Transaction ID</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-5 text-right">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredPayments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-900/35">
                      <td className="py-3.5 px-5 font-mono text-xs">
                        <div className="text-white">{p.invoiceNumber}</div>
                        <div className="text-[11px] text-slate-500">{p.razorpayOrderId}</div>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-slate-300">{p.email}</td>
                      <td className="py-3.5 px-4 font-mono text-xs tabular-nums">
                        <span className="text-slate-200">{p.planCode}</span> ·{' '}
                        <span className="text-emerald-400 font-semibold">
                          ₹{p.amountInr.toLocaleString('en-IN')}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-slate-400">
                        {p.transactionId || '—'}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs font-semibold">
                        <span
                          className={
                            p.status === 'PAID'
                              ? 'text-emerald-400'
                              : p.status === 'FAILED'
                              ? 'text-rose-400'
                              : 'text-slate-400'
                          }
                        >
                          {p.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-5 text-right font-mono text-xs tabular-nums text-slate-400">
                        {p.createdAt.slice(0, 10)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* Tab 4: Notifications */}
        {activeSubTab === 'notifications' && (
          <div className="divide-y divide-slate-800/70 max-h-96 overflow-y-auto">
            {data.notifications.length === 0 ? (
              <div className="text-center text-xs text-slate-400 py-8">
                No notifications logged yet.
              </div>
            ) : (
              data.notifications.map((n) => (
                <div
                  key={n.id}
                  className="px-5 py-3.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-semibold text-emerald-400">
                        {n.notificationType}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-slate-200">{n.email}</span>
                      <span className="text-white font-semibold">{n.subject}</span>
                    </div>
                    <div className="text-xs text-slate-400 mt-1 whitespace-pre-line">{n.body}</div>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 shrink-0 text-right tabular-nums">
                    <div>
                      {n.channel} · {n.deliveryStatus}
                    </div>
                    <div>{new Date(n.sentAt).toLocaleString('en-IN')}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Tab 5: Activity & Audit Logs */}
        {activeSubTab === 'audit' && (
          <ActivityAndAuditLogView
            activityLog={data.subscriptionActivityLog || []}
            auditLogs={data.auditLogs}
          />
        )}
        {/* Tab 6: All Subscribers Trading History */}
        {activeSubTab === 'trades' && <AdminTradeHistoryTab />}
      </section>

      {/* Shareable Subscriber Links */}
      <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
          <div className="flex items-start gap-2.5">
            <Share2 size={18} className="text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Shareable Subscriber Links
              </h2>
              <p className="text-xs text-slate-400">
                Create direct subscriber portal links for WhatsApp, Telegram, or Email (Admin-controlled access).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="share-domain" className="text-xs text-slate-400">
              Public URL:
            </label>
            <input
              id="share-domain"
              type="url"
              value={shareBaseUrl}
              onChange={(e) => setShareBaseUrl(e.target.value)}
              className="w-64 sm:w-80 h-9 px-3 rounded-lg bg-[#060b16] border border-slate-700 text-xs font-mono text-cyan-300 focus:outline-none focus:border-emerald-400"
            />
            {typeof window !== 'undefined' && window.location.origin.includes('://ais-dev-') && (
              <button
                type="button"
                onClick={() =>
                  setShareBaseUrl((cur) =>
                    cur.includes('://ais-dev-') ? getDefaultPublicBaseUrl() : window.location.origin
                  )
                }
                className="h-9 px-3 rounded-lg bg-[#060b16] hover:bg-slate-900 border border-slate-700 text-xs font-medium text-slate-300 cursor-pointer"
              >
                {shareBaseUrl.includes('://ais-pre-') ? 'Shared URL' : 'Use Shared URL'}
              </button>
            )}
          </div>
        </div>

        <form onSubmit={handleCreateInviteLink} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <input
            type="text"
            placeholder="Campaign name (e.g. Telegram VIP)"
            value={inviteCampaignName}
            onChange={(e) => setInviteCampaignName(e.target.value)}
            className="h-10 px-3 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
          />
          <select
            value={inviteTargetPlan}
            onChange={(e) => setInviteTargetPlan(e.target.value as InviteTargetPlan)}
            className="h-10 px-3 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
          >
            <option value="ALL">Highlight: Both Plans</option>
            <option value="MONTHLY">Highlight: Monthly (₹10,000)</option>
            <option value="QUARTERLY">Highlight: Quarterly (₹25,000)</option>
          </select>
          <input
            type="tel"
            placeholder="Target Mobile (optional)"
            value={inviteTargetMobile}
            onChange={(e) => setInviteTargetMobile(e.target.value)}
            className="h-10 px-3 rounded-xl bg-[#060b16] border border-slate-700 text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
          />
          <input
            type="text"
            placeholder="Welcome note (optional)"
            value={inviteWelcomeNote}
            onChange={(e) => setInviteWelcomeNote(e.target.value)}
            className="h-10 px-3 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
          />
          <button
            type="submit"
            disabled={creatingInvite}
            className="h-10 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
          >
            <Link2 size={14} />
            <span>{creatingInvite ? 'Generating...' : 'Generate Link'}</span>
          </button>
        </form>

        <div className="divide-y divide-slate-800/70 border-t border-slate-800/80">
          {(data.inviteLinks || []).map((link) => {
            const fullUrl = buildInviteUrl(link.code);
            const pitchText = buildAudiencePitchText(link);
            const waHref = `https://wa.me/${
              link.targetMobile ? link.targetMobile.replace(/\D/g, '') : ''
            }?text=${encodeURIComponent(pitchText)}`;

            return (
              <div
                key={link.id}
                className={`py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                  link.isActive ? '' : 'opacity-60'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-white">{link.campaignName}</span>
                    <span className="text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className={link.isActive ? 'text-emerald-400 font-medium' : 'text-slate-400'}>
                      {link.isActive ? 'Active' : 'Paused'}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono text-slate-300">
                      {link.targetPlan === 'ALL' ? 'All Plans' : `${link.targetPlan} Plan`}
                    </span>
                    {link.targetMobile && (
                      <>
                        <span className="text-slate-600" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-mono text-amber-300">Mobile {link.targetMobile}</span>
                      </>
                    )}
                    <span className="text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono text-slate-400 tabular-nums">
                      {link.clicksCount} clicks · {link.approvalRequestsCount} checks
                    </span>
                  </div>
                  <div className="text-xs font-mono text-cyan-300 break-all">{fullUrl}</div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCopyText(`url-${link.id}`, fullUrl)}
                    className="h-8 px-3 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-emerald-500/40 text-emerald-300 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <Copy size={12} />
                    <span>{copiedInviteKey === `url-${link.id}` ? 'Copied Link' : 'Copy Link'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopyText(
                        `direct-${link.id}`,
                        buildDirectSubscriberUrl(link.targetMobile || '', Boolean(link.targetMobile))
                      )
                    }
                    className="h-8 px-3 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <Share2 size={12} />
                    <span>{copiedInviteKey === `direct-${link.id}` ? 'Copied' : 'Copy Portal'}</span>
                  </button>
                  <a
                    href={waHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-8 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    <ExternalLink size={12} />
                    <span>WhatsApp</span>
                  </a>
                  <button
                    type="button"
                    disabled={busyId === `inv-${link.id}`}
                    onClick={() => handleToggleInviteStatus(link)}
                    className="h-8 px-3 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-300 cursor-pointer"
                  >
                    {link.isActive ? 'Pause' : 'Activate'}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === `inv-del-${link.id}`}
                    onClick={() => handleDeleteInviteLink(link)}
                    className="h-8 w-8 rounded-lg bg-[#080f1f] hover:bg-rose-950/60 border border-slate-700 text-slate-400 hover:text-rose-300 flex items-center justify-center cursor-pointer"
                    title="Delete link"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Plan Pricing Configuration */}
      <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
          <h2 className="font-display text-sm sm:text-base font-bold text-white">
            Plan Pricing Configuration
          </h2>
          <button
            type="button"
            onClick={() => {
              const next = !isPlansMin;
              setIsPlansMin(next);
              try {
                localStorage.setItem('min_admin_plans', String(next));
              } catch {
                // Ignore
              }
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#060b16] border border-slate-700 text-xs text-slate-300 cursor-pointer"
          >
            {isPlansMin ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
            <span>{isPlansMin ? 'Expand' : 'Collapse'}</span>
          </button>
        </div>

        {!isPlansMin && (
          <form onSubmit={handleSavePlans} className="p-5 flex flex-col md:flex-row md:items-end gap-4">
            <div className="flex-1">
              <label htmlFor="monthly-price" className="text-xs text-slate-300 block mb-1.5">
                Monthly Subscription (1 Calendar Month) ₹
              </label>
              <input
                id="monthly-price"
                type="number"
                min={0}
                value={monthlyPrice}
                onChange={(e) => setMonthlyPrice(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-sm font-mono font-bold text-cyan-300 focus:outline-none focus:border-emerald-400"
              />
            </div>
            <div className="flex-1">
              <label htmlFor="quarterly-price" className="text-xs text-slate-300 block mb-1.5">
                Quarterly Subscription (3 Calendar Months) ₹
              </label>
              <input
                id="quarterly-price"
                type="number"
                min={0}
                value={quarterlyPrice}
                onChange={(e) => setQuarterlyPrice(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-sm font-mono font-bold text-emerald-300 focus:outline-none focus:border-emerald-400"
              />
            </div>
            <button
              type="submit"
              disabled={savingPlans}
              className="h-10 px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
            >
              <Save size={14} />
              <span>{savingPlans ? 'Saving...' : 'Update Prices'}</span>
            </button>
          </form>
        )}
      </section>

      {reviewingRequest && (
        <AdminApprovePlanModal
          key={reviewingRequest.id}
          request={reviewingRequest}
          plans={data.plans}
          busy={processingReview}
          onClose={() => {
            if (!processingReview) setReviewingRequest(null);
          }}
          onApprove={handleApproveSubscriptionRequest}
          onReject={handleRejectSubscriptionRequest}
        />
      )}
    </div>
  );
};
