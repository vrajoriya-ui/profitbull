import React, { useState, useMemo, useEffect } from 'react';
import {
  ApprovedEmailRecord,
  AuditLogRecord,
  SubscriptionActivityLogRecord,
  SubscriptionPlanCode,
  SubscriptionPlanRecord,
  SubscriptionRequestRecord,
  UserSubscriptionRecord,
} from '../types/scanner';
import {
  Clock,
  CheckCircle2,
  XCircle,
  Smartphone,
  Calendar,
  ShieldCheck,
  RotateCw,
  PauseCircle,
  PlayCircle,
  X,
  Search,
} from 'lucide-react';

function fmtDateTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

function fmtDateOnly(iso?: string | null): string {
  if (!iso) return '—';
  return iso.slice(0, 10);
}

function addMonthsPreview(startDateStr: string, months: 1 | 3): string {
  if (!startDateStr) return '—';
  const parsed = new Date(`${startDateStr}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return '—';
  const y = parsed.getUTCFullYear();
  const m = parsed.getUTCMonth() + months;
  const origDay = parsed.getUTCDate();
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(origDay, lastDay))).toISOString().slice(0, 10);
}

interface ApprovalPendingBannerProps {
  pendingRequests: SubscriptionRequestRecord[];
  recentlyArrivedIds: Record<string, boolean>;
  onSelectRequest: (req: SubscriptionRequestRecord) => void;
  onRejectRequest: (req: SubscriptionRequestRecord) => void;
  busyId: string | null;
}

export const ApprovalPendingBannerSection: React.FC<ApprovalPendingBannerProps> = ({
  pendingRequests,
  recentlyArrivedIds,
  onSelectRequest,
  onRejectRequest,
  busyId,
}) => {
  return (
    <section className="bg-[#0c1426] border border-amber-500/45 rounded-2xl p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
        <div className="flex items-center gap-2.5">
          <Clock size={17} className="text-amber-400 shrink-0" />
          <h2 className="font-display text-sm sm:text-base font-bold text-white">
            Approval Pending
          </h2>
          <span className="font-mono text-xs font-bold text-amber-300 tabular-nums">
            Total Pending: {pendingRequests.length}
          </span>
        </div>
        <span className="text-xs text-slate-400">
          Pending subscribers cannot access the dashboard until approved with a 1 Month or 3 Months plan.
        </span>
      </div>

      {pendingRequests.length === 0 ? (
        <div className="py-4 text-xs text-slate-400">
          No pending subscription requests right now. New requests appear automatically.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-slate-800/80 text-xs font-medium text-slate-400">
                <th className="py-2.5 px-3">Mobile Number</th>
                <th className="py-2.5 px-3">Request Date and Time</th>
                <th className="py-2.5 px-3">Approval Status</th>
                <th className="py-2.5 px-3 text-right">Action Button</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {pendingRequests.map((req) => {
                const isJustArrived = Boolean(recentlyArrivedIds[req.id]);
                return (
                  <tr
                    key={req.id}
                    onClick={() => onSelectRequest(req)}
                    className={`cursor-pointer transition-colors ${
                      isJustArrived
                        ? 'bg-emerald-500/10 hover:bg-emerald-500/15'
                        : 'hover:bg-slate-900/50'
                    }`}
                  >
                    <td className="py-3 px-3">
                      <div className="font-mono font-semibold text-white flex items-center gap-1.5 tabular-nums">
                        <Smartphone size={13} className="text-amber-400 shrink-0" />
                        <span>{req.mobileNumber}</span>
                        {req.selectedPlanCode && (
                          <span className="text-[11px] font-mono text-cyan-300">
                            · {req.selectedPlanCode === 'QUARTERLY' ? '3 Months' : '1 Month'}
                          </span>
                        )}
                      </div>
                      {req.subscriberName && (
                        <div className="text-xs text-slate-400 mt-0.5">{req.subscriberName}</div>
                      )}
                      {req.notes && (
                        <div className="text-[11px] text-slate-400 mt-0.5 truncate max-w-xs">
                          {req.notes}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-slate-300 tabular-nums">
                      {fmtDateTime(req.requestedAt)}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs font-semibold text-amber-300">
                      Pending
                    </td>
                    <td className="py-3 px-3 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={busyId === req.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectRequest(req);
                          }}
                          className="h-8 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        >
                          Approve Subscription
                        </button>
                        <button
                          type="button"
                          disabled={busyId === req.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            onRejectRequest(req);
                          }}
                          className="h-8 px-3 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/45 text-rose-200 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        >
                          Reject
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

interface ApprovalPendingTabTableProps {
  requests: SubscriptionRequestRecord[];
  busyId: string | null;
  onSelectRequest: (req: SubscriptionRequestRecord) => void;
  onRejectRequest: (req: SubscriptionRequestRecord) => void;
}

export const ApprovalPendingTabTable: React.FC<ApprovalPendingTabTableProps> = ({
  requests,
  busyId,
  onSelectRequest,
  onRejectRequest,
}) => {
  if (requests.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-slate-400">
        No pending subscription requests found.
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse text-xs sm:text-sm">
        <thead>
          <tr className="border-b border-slate-800/80 bg-[#080f1f] text-xs font-medium text-slate-400">
            <th className="py-3 px-5">Mobile Number</th>
            <th className="py-3 px-4">Request Date and Time</th>
            <th className="py-3 px-4">Approval Status</th>
            <th className="py-3 px-5 text-right">Action Button</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/70">
          {requests.map((req) => (
            <tr
              key={req.id}
              onClick={() => onSelectRequest(req)}
              className="hover:bg-slate-900/50 cursor-pointer transition-colors"
            >
              <td className="py-3.5 px-5">
                <div className="font-mono font-semibold text-white tabular-nums flex items-center gap-1.5 flex-wrap">
                  <span>{req.mobileNumber}</span>
                  {req.selectedPlanCode && (
                    <span className="text-[11px] font-mono text-cyan-300">
                      · {req.selectedPlanCode === 'QUARTERLY' ? '3 Months' : '1 Month'}
                    </span>
                  )}
                </div>
                {req.subscriberName && (
                  <div className="text-xs text-slate-400 mt-0.5">{req.subscriberName}</div>
                )}
                {req.notes && (
                  <div className="text-[11px] text-slate-400 mt-0.5 truncate max-w-xs">
                    {req.notes}
                  </div>
                )}
              </td>
              <td className="py-3.5 px-4 font-mono text-xs text-slate-300 tabular-nums">
                {fmtDateTime(req.requestedAt)}
              </td>
              <td className="py-3.5 px-4 font-mono text-xs font-semibold text-amber-300">
                Pending
              </td>
              <td className="py-3.5 px-5 text-right">
                <div className="inline-flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={busyId === req.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectRequest(req);
                    }}
                    className="h-8 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Approve Subscription
                  </button>
                  <button
                    type="button"
                    disabled={busyId === req.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRejectRequest(req);
                    }}
                    className="h-8 px-3 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/45 text-rose-200 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Reject
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

interface ApprovedSubscribersTabTableProps {
  records: ApprovedEmailRecord[];
  requests: SubscriptionRequestRecord[];
  onAssignPlan: (mobileOrEmail: string) => void;
}

export const ApprovedSubscribersTabTable: React.FC<ApprovedSubscribersTabTableProps> = ({
  records,
  requests,
  onAssignPlan,
}) => {
  const [mobileQuery, setMobileQuery] = useState<string>('');

  const allApprovedList = useMemo(
    () => records.filter((r) => r.status === 'APPROVED'),
    [records]
  );

  const approvedList = useMemo(() => {
    const rawTrimmed = mobileQuery.trim().toLowerCase();
    if (!rawTrimmed) return allApprovedList;
    const digitsOnly = rawTrimmed.replace(/\D/g, '');
    return allApprovedList.filter((rec) => {
      const mobile = (rec.mobileNumber || '').toLowerCase();
      const mobileDigits = mobile.replace(/\D/g, '');
      if (mobile.includes(rawTrimmed)) return true;
      if (digitsOnly && mobileDigits.includes(digitsOnly)) return true;
      return false;
    });
  }, [allApprovedList, mobileQuery]);

  const latestApprovedReqByMobile = useMemo(() => {
    const map = new Map<string, SubscriptionRequestRecord>();
    for (const req of requests) {
      if (req.status === 'APPROVED' && !map.has(req.mobileNumber)) {
        map.set(req.mobileNumber, req);
      }
    }
    return map;
  }, [requests]);

  return (
    <div>
      {/* Approved Subscribers Mobile Number Search Bar */}
      <div className="px-5 py-3.5 bg-[#080f1f] border-b border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-sm">
          <Search
            size={14}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
          />
          <input
            type="tel"
            inputMode="numeric"
            aria-label="Filter approved subscribers by registered mobile number"
            placeholder="Filter by registered mobile number (e.g. 9876543210)..."
            value={mobileQuery}
            onChange={(e) => setMobileQuery(e.target.value)}
            className="w-full h-9 pl-9 pr-9 rounded-xl bg-[#060b16] border border-slate-700 text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
          />
          {mobileQuery && (
            <button
              type="button"
              onClick={() => setMobileQuery('')}
              aria-label="Clear mobile search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-white cursor-pointer"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs font-mono text-slate-400 tabular-nums shrink-0">
          <span>
            Showing <span className="text-white font-semibold">{approvedList.length}</span> of{' '}
            <span className="text-slate-200">{allApprovedList.length}</span> approved subscribers
          </span>
        </div>
      </div>

      {approvedList.length === 0 ? (
        <div className="p-8 text-center space-y-2.5">
          <div className="text-xs text-slate-400">
            {mobileQuery.trim()
              ? `No approved subscribers found matching mobile number "${mobileQuery.trim()}".`
              : 'No approved subscribers match the current search.'}
          </div>
          {mobileQuery.trim() && (
            <button
              type="button"
              onClick={() => setMobileQuery('')}
              className="px-3.5 py-1.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-emerald-300 text-xs font-semibold cursor-pointer"
            >
              Clear Mobile Filter
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-slate-800/80 bg-[#080f1f] text-xs font-medium text-slate-400">
                <th className="py-3 px-5">Mobile Number &amp; Subscriber</th>
                <th className="py-3 px-4">Approval Date</th>
                <th className="py-3 px-4">Plan &amp; Validity</th>
                <th className="py-3 px-4">Approved By Admin ID</th>
                <th className="py-3 px-5 text-right">Action</th>
              </tr>
            </thead>
        <tbody className="divide-y divide-slate-800/70">
          {approvedList.map((rec) => {
            const reqInfo = rec.mobileNumber ? latestApprovedReqByMobile.get(rec.mobileNumber) : undefined;
            const sub = rec.latestSubscription;
            return (
              <tr key={rec.id} className="hover:bg-slate-900/35">
                <td className="py-3.5 px-5">
                  <div className="font-mono font-semibold text-white tabular-nums">
                    {rec.mobileNumber || rec.email}
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {rec.fullName || 'Subscriber'} ·{' '}
                    <span className={rec.isActive ? 'text-emerald-400' : 'text-rose-400'}>
                      {rec.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                </td>
                <td className="py-3.5 px-4 font-mono text-xs text-slate-300 tabular-nums">
                  {fmtDateTime(reqInfo?.approvalDate || rec.approvedAt)}
                </td>
                <td className="py-3.5 px-4 font-mono text-xs tabular-nums">
                  {sub ? (
                    <>
                      <div className="font-semibold text-cyan-300">
                        {sub.planCode === 'QUARTERLY' ? '3 Months' : '1 Month'} · {sub.status}
                      </div>
                      <div className="text-slate-400">
                        {fmtDateOnly(sub.startDate)} → {fmtDateOnly(sub.expiryDate)}
                      </div>
                    </>
                  ) : (
                    <span className="text-slate-500">No plan assigned</span>
                  )}
                </td>
                <td className="py-3.5 px-4 font-mono text-xs text-slate-300">
                  {reqInfo?.reviewedByAdminId || rec.addedBy || '—'}
                </td>
                <td className="py-3.5 px-5 text-right">
                  <button
                    type="button"
                    onClick={() => onAssignPlan(rec.mobileNumber || rec.email)}
                    className="h-8 px-3 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-cyan-300 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {sub ? 'Renew / Update Plan' : 'Assign Plan'}
                  </button>
                </td>
              </tr>
            );
          })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

interface SubscriptionSliceTableProps {
  subscriptions: UserSubscriptionRecord[];
  mode: 'ACTIVE' | 'EXPIRED';
  busyId: string | null;
  onSubAction: (
    subId: string,
    action: 'EXTEND_1M' | 'EXTEND_3M' | 'RENEW_1M' | 'RENEW_3M' | 'SUSPEND' | 'CANCEL' | 'ACTIVATE',
    msg: string
  ) => void;
}

export const SubscriptionSliceTable: React.FC<SubscriptionSliceTableProps> = ({
  subscriptions,
  mode,
  busyId,
  onSubAction,
}) => {
  if (subscriptions.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-slate-400">
        {mode === 'ACTIVE'
          ? 'No active subscriptions found.'
          : 'No expired subscriptions found.'}
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse text-xs sm:text-sm">
        <thead>
          <tr className="border-b border-slate-800/80 bg-[#080f1f] text-xs font-medium text-slate-400">
            <th className="py-3 px-5">Mobile Number</th>
            <th className="py-3 px-4">Plan</th>
            <th className="py-3 px-4">Start Date → Expiry Date</th>
            <th className="py-3 px-4">Approved By Admin ID</th>
            <th className="py-3 px-4">Status</th>
            <th className="py-3 px-5 text-right">Controls</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/70">
          {subscriptions.map((sub) => (
            <tr key={sub.id} className="hover:bg-slate-900/35">
              <td className="py-3.5 px-5">
                <div className="font-mono font-semibold text-white tabular-nums">
                  {sub.mobileNumber || sub.email}
                </div>
                {sub.fullName && <div className="text-xs text-slate-400">{sub.fullName}</div>}
              </td>
              <td className="py-3.5 px-4 font-mono text-xs">
                <span className="font-semibold text-cyan-300">
                  {sub.planCode === 'QUARTERLY' ? '3 Months' : '1 Month'}
                </span>
              </td>
              <td className="py-3.5 px-4 font-mono text-xs tabular-nums">
                <div className="text-slate-200">
                  {fmtDateOnly(sub.startDate)} → {fmtDateOnly(sub.expiryDate)}
                </div>
                {mode === 'ACTIVE' && (
                  <div className="text-emerald-400 mt-0.5">{sub.daysRemaining} days left</div>
                )}
              </td>
              <td className="py-3.5 px-4 font-mono text-xs text-slate-300">
                {sub.approvedByAdminId || sub.createdBy}
              </td>
              <td className="py-3.5 px-4 font-mono text-xs font-semibold">
                <span className={mode === 'ACTIVE' ? 'text-emerald-400' : 'text-rose-400'}>
                  {mode === 'ACTIVE' ? 'Active' : 'Expired'}
                </span>
              </td>
              <td className="py-3.5 px-5 text-right">
                <div className="inline-flex flex-wrap justify-end gap-1.5">
                  {mode === 'ACTIVE' ? (
                    <>
                      <button
                        type="button"
                        disabled={busyId === sub.id}
                        onClick={() =>
                          onSubAction(
                            sub.id,
                            'EXTEND_1M',
                            `Extended ${sub.mobileNumber || sub.email} by 1 Month.`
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
                          onSubAction(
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
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={busyId === sub.id}
                        onClick={() =>
                          onSubAction(
                            sub.id,
                            'RENEW_1M',
                            `Renewed ${sub.mobileNumber || sub.email} for 1 Month.`
                          )
                        }
                        className="h-8 px-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCw size={11} />
                        <span>Renew 1 Month</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === sub.id}
                        onClick={() =>
                          onSubAction(
                            sub.id,
                            'RENEW_3M',
                            `Renewed ${sub.mobileNumber || sub.email} for 3 Months.`
                          )
                        }
                        className="h-8 px-2.5 rounded-lg bg-emerald-950/70 hover:bg-emerald-900/70 border border-emerald-500/45 text-emerald-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <PlayCircle size={11} />
                        <span>Renew 3 Months</span>
                      </button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

interface RejectedRequestsTabTableProps {
  requests: SubscriptionRequestRecord[];
}

export const RejectedRequestsTabTable: React.FC<RejectedRequestsTabTableProps> = ({ requests }) => {
  if (requests.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-slate-400">
        No rejected subscription requests recorded.
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse text-xs sm:text-sm">
        <thead>
          <tr className="border-b border-slate-800/80 bg-[#080f1f] text-xs font-medium text-slate-400">
            <th className="py-3 px-5">Mobile Number</th>
            <th className="py-3 px-4">Request Date and Time</th>
            <th className="py-3 px-4">Reviewed Date</th>
            <th className="py-3 px-4">Rejected By Admin ID</th>
            <th className="py-3 px-4">Reason</th>
            <th className="py-3 px-5 text-right">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/70">
          {requests.map((req) => (
            <tr key={req.id} className="hover:bg-slate-900/35">
              <td className="py-3.5 px-5">
                <div className="font-mono font-semibold text-white tabular-nums">
                  {req.mobileNumber}
                </div>
                {req.subscriberName && (
                  <div className="text-xs text-slate-400 mt-0.5">{req.subscriberName}</div>
                )}
              </td>
              <td className="py-3.5 px-4 font-mono text-xs text-slate-300 tabular-nums">
                {fmtDateTime(req.requestedAt)}
              </td>
              <td className="py-3.5 px-4 font-mono text-xs text-slate-300 tabular-nums">
                {fmtDateTime(req.approvalDate || req.updatedAt)}
              </td>
              <td className="py-3.5 px-4 font-mono text-xs text-slate-300">
                {req.reviewedByAdminId || req.reviewedByAdminEmail || '—'}
              </td>
              <td className="py-3.5 px-4 text-xs text-slate-300">
                {req.rejectionReason || 'Rejected by Administrator'}
              </td>
              <td className="py-3.5 px-5 text-right font-mono text-xs font-semibold text-rose-400">
                Rejected
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

interface ActivityAndAuditLogViewProps {
  activityLog: SubscriptionActivityLogRecord[];
  auditLogs: AuditLogRecord[];
}

export const ActivityAndAuditLogView: React.FC<ActivityAndAuditLogViewProps> = ({
  activityLog,
  auditLogs,
}) => {
  const [viewMode, setViewMode] = useState<'SUBSCRIPTION_ACTIVITY' | 'SYSTEM_AUDIT'>(
    'SUBSCRIPTION_ACTIVITY'
  );

  return (
    <div>
      <div className="px-5 py-3 bg-[#080f1f] border-b border-slate-800/80 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setViewMode('SUBSCRIPTION_ACTIVITY')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
            viewMode === 'SUBSCRIPTION_ACTIVITY'
              ? 'bg-slate-800 text-white'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          Subscription Activity Log ({activityLog.length})
        </button>
        <button
          type="button"
          onClick={() => setViewMode('SYSTEM_AUDIT')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
            viewMode === 'SYSTEM_AUDIT'
              ? 'bg-slate-800 text-white'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          Security Audit Log ({auditLogs.length})
        </button>
      </div>

      {viewMode === 'SUBSCRIPTION_ACTIVITY' ? (
        <div className="divide-y divide-slate-800/70 max-h-96 overflow-y-auto">
          {activityLog.length === 0 ? (
            <div className="text-center text-xs text-slate-400 py-8">
              No subscription activity events logged yet.
            </div>
          ) : (
            activityLog.map((item) => (
              <div
                key={item.id}
                className="px-5 py-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-semibold text-emerald-400">{item.action}</span>
                  <span className="font-mono text-white tabular-nums">{item.mobileNumber}</span>
                  {item.planCode && (
                    <span className="font-mono text-cyan-300">
                      {item.planCode === 'QUARTERLY' ? '3 Months' : '1 Month'}
                    </span>
                  )}
                  {(item.previousStatus || item.newStatus) && (
                    <span className="font-mono text-slate-400">
                      {item.previousStatus || '—'} → {item.newStatus || '—'}
                    </span>
                  )}
                  {item.actorId && (
                    <span className="font-mono text-amber-300">Admin ID: {item.actorId}</span>
                  )}
                </div>
                <span className="text-[11px] font-mono text-slate-500 shrink-0 tabular-nums">
                  {fmtDateTime(item.createdAt)}
                </span>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="divide-y divide-slate-800/70 max-h-96 overflow-y-auto">
          {auditLogs.length === 0 ? (
            <div className="text-center text-xs text-slate-400 py-8">No audit entries yet.</div>
          ) : (
            auditLogs.map((log) => (
              <div
                key={log.id}
                className="px-5 py-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-semibold text-amber-300">{log.action}</span>
                  <span className="font-mono text-slate-200">{log.actorEmail}</span>
                  {log.targetEmail && <span className="text-slate-400">→ {log.targetEmail}</span>}
                  <span className="text-[11px] text-slate-500 font-mono">{log.detailsJson}</span>
                </div>
                <span className="text-[11px] font-mono text-slate-500 shrink-0 tabular-nums">
                  {fmtDateTime(log.createdAt)}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};

interface AdminApprovePlanModalProps {
  request: SubscriptionRequestRecord | null;
  plans: SubscriptionPlanRecord[];
  busy: boolean;
  onClose: () => void;
  onApprove: (params: {
    requestId: string;
    planCode: SubscriptionPlanCode;
    startDate: string;
    notes?: string;
  }) => void;
  onReject: (requestId: string, reason: string) => void;
}

export const AdminApprovePlanModal: React.FC<AdminApprovePlanModalProps> = ({
  request,
  plans,
  busy,
  onClose,
  onApprove,
  onReject,
}) => {
  const [selectedPlan, setSelectedPlan] = useState<SubscriptionPlanCode>('MONTHLY');
  const [startDate, setStartDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState<string>('');
  const [showRejectBox, setShowRejectBox] = useState<boolean>(false);
  const [rejectReason, setRejectReason] = useState<string>('');

  useEffect(() => {
    setSelectedPlan(request?.selectedPlanCode === 'QUARTERLY' ? 'QUARTERLY' : 'MONTHLY');
    setStartDate(new Date().toISOString().slice(0, 10));
    setNotes('');
    setShowRejectBox(false);
    setRejectReason('');
  }, [request?.id, request?.selectedPlanCode]);

  const previewExpiry = useMemo(() => {
    return addMonthsPreview(startDate, selectedPlan === 'QUARTERLY' ? 3 : 1);
  }, [startDate, selectedPlan]);

  if (!request) return null;

  const monthlyPlan = plans.find((p) => p.code === 'MONTHLY');
  const quarterlyPlan = plans.find((p) => p.code === 'QUARTERLY');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-approve-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-lg bg-[#0c1426] border border-slate-700 rounded-2xl p-6 space-y-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-800/80">
          <div>
            <h3 id="admin-approve-modal-title" className="font-display text-lg font-bold text-white">
              Admin Approval &amp; Plan Assignment
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Select 1 Month or 3 Months and approve subscriber access.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg bg-[#060b16] border border-slate-700 text-slate-400 hover:text-white cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>

        <div className="bg-[#060b16] border border-slate-800/80 rounded-xl p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-400">Mobile Number</span>
            <span className="font-mono text-sm font-bold text-white tabular-nums">
              {request.mobileNumber}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-400">Request Date and Time</span>
            <span className="font-mono text-slate-300 tabular-nums">
              {fmtDateTime(request.requestedAt)}
            </span>
          </div>
          {request.subscriberName && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-400">Subscriber Name</span>
              <span className="text-slate-200 font-medium">{request.subscriberName}</span>
            </div>
          )}
          {request.selectedPlanCode && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-400">Requested Plan</span>
              <span className="font-mono font-semibold text-cyan-300">
                {request.selectedPlanCode === 'QUARTERLY' ? '3 Months (Quarterly)' : '1 Month (Monthly)'}
              </span>
            </div>
          )}
          {request.notes && (
            <div className="flex items-start justify-between gap-4">
              <span className="text-slate-400 shrink-0">Request Note / Ref</span>
              <span className="text-slate-200 font-mono text-right break-all">{request.notes}</span>
            </div>
          )}
        </div>

        {!showRejectBox ? (
          <div className="space-y-4">
            <div className="space-y-2">
              <span className="text-xs font-semibold text-slate-300 block">
                Subscription Plan Options
              </span>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setSelectedPlan('MONTHLY')}
                  className={`p-3.5 rounded-xl border text-left cursor-pointer transition-colors ${
                    selectedPlan === 'MONTHLY'
                      ? 'bg-emerald-500/15 border-emerald-500 text-white'
                      : 'bg-[#060b16] border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <div className="text-sm font-bold">1 Month</div>
                  <div className="font-mono text-xs text-emerald-400 mt-1 tabular-nums">
                    ₹{(monthlyPlan?.priceInr ?? 10000).toLocaleString('en-IN')}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setSelectedPlan('QUARTERLY')}
                  className={`p-3.5 rounded-xl border text-left cursor-pointer transition-colors ${
                    selectedPlan === 'QUARTERLY'
                      ? 'bg-emerald-500/15 border-emerald-500 text-white'
                      : 'bg-[#060b16] border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <div className="text-sm font-bold">3 Months</div>
                  <div className="font-mono text-xs text-emerald-400 mt-1 tabular-nums">
                    ₹{(quarterlyPlan?.priceInr ?? 25000).toLocaleString('en-IN')}
                  </div>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="modal-start-date" className="text-xs text-slate-400 block mb-1">
                  Start Date
                </label>
                <div className="relative">
                  <Calendar
                    size={13}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none"
                  />
                  <input
                    id="modal-start-date"
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-full h-10 pl-8 pr-3 rounded-xl bg-[#060b16] border border-slate-700 text-xs font-mono text-white focus:border-emerald-400 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-400 mb-1">Calculated Expiry Date</div>
                <div className="h-10 px-3 rounded-xl bg-[#060b16] border border-slate-800 text-xs font-mono text-emerald-300 flex items-center tabular-nums">
                  {previewExpiry}
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="modal-notes" className="text-xs text-slate-400 block mb-1">
                Approval Notes (Optional)
              </label>
              <input
                id="modal-notes"
                type="text"
                placeholder="Payment verified or admin remark"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowRejectBox(true)}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-rose-950/50 hover:bg-rose-900/60 border border-rose-500/40 text-rose-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <XCircle size={14} />
                <span>Reject Request</span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  onApprove({
                    requestId: request.id,
                    planCode: selectedPlan,
                    startDate: `${startDate}T00:00:00.000Z`,
                    notes: notes.trim() || undefined,
                  })
                }
                className="min-h-[42px] px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs sm:text-sm font-bold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <ShieldCheck size={15} />
                <span>{busy ? 'Approving...' : 'Approve Subscription'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <label htmlFor="modal-reject-reason" className="text-xs text-slate-300 block mb-1">
                Rejection Reason
              </label>
              <input
                id="modal-reject-reason"
                type="text"
                placeholder="Enter reason for rejecting this request"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-xs text-white focus:border-rose-400 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowRejectBox(false)}
                className="h-10 px-4 rounded-xl bg-[#060b16] border border-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Back
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  onReject(request.id, rejectReason.trim() || 'Rejected by Administrator')
                }
                className="h-10 px-4 rounded-xl bg-rose-500 hover:bg-rose-400 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 size={14} />
                <span>{busy ? 'Rejecting...' : 'Confirm Reject'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
