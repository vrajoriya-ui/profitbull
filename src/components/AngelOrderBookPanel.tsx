import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AngelBookSnapshot,
  AngelOrderBookItem,
  AngelOrderBookStatus,
} from '../types/scanner';
import {
  authFetch,
  getNetworkProfile,
  safeJsonResponse,
  subscribeNetworkProfile,
} from '../utils/authClient';
import {
  BookOpen,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  CheckCircle2,
  XCircle,
  Clock,
  Search,
  Layers,
  Activity,
  GitCompareArrows,
  Wallet,
  Trash2,
} from 'lucide-react';

interface AngelOrderBookPanelProps {
  isConnectedHint?: boolean;
  compact?: boolean;
  onOpenBrokerConfig?: () => void;
  onReconciled?: () => void;
}

type BookSubView = 'orders' | 'trades' | 'positions';
type OrderStatusFilter = 'ALL' | 'OPEN' | 'COMPLETE' | 'REJECTED' | 'CANCELLED';

const formatInr = (val: number, digits = 2): string =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;

const statusBadgeClasses = (status: AngelOrderBookStatus): string => {
  switch (status) {
    case 'COMPLETE':
      return 'text-emerald-400';
    case 'OPEN':
    case 'PARTIALLY FILLED':
      return 'text-amber-300';
    case 'REJECTED':
      return 'text-rose-400';
    case 'CANCELLED':
      return 'text-slate-400';
    default:
      return 'text-slate-400';
  }
};

export const AngelOrderBookPanel: React.FC<AngelOrderBookPanelProps> = ({
  isConnectedHint = false,
  compact = false,
  onOpenBrokerConfig,
  onReconciled,
}) => {
  const [book, setBook] = useState<AngelBookSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [reconciling, setReconciling] = useState<boolean>(false);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [activeView, setActiveView] = useState<BookSubView>('orders');
  const [statusFilter, setStatusFilter] = useState<OrderStatusFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const fetchAngelBook = useCallback(async (showSpinner = false) => {
    if (showSpinner) setSyncing(true);
    try {
      const res = await authFetch('/api/algo/angel/book', { method: 'GET' });
      const data = await safeJsonResponse(res);
      if (res.ok && data?.success && data?.book) {
        setBook(data.book);
      } else {
        setFeedback({
          type: 'error',
          message: data?.error || 'Unable to load Angel One Order Book.',
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Network error while fetching Angel One Order Book.',
      });
    } finally {
      setLoading(false);
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    fetchAngelBook(false);
  }, [fetchAngelBook, isConnectedHint]);

  useEffect(() => {
    if (!autoRefresh || !book?.connected) return;
    let pollMs = getNetworkProfile().recommendedBookPollMs;
    let id = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        fetchAngelBook(false);
      }
    }, pollMs);

    const unsubscribe = subscribeNetworkProfile((next) => {
      if (next.recommendedBookPollMs !== pollMs) {
        pollMs = next.recommendedBookPollMs;
        window.clearInterval(id);
        id = window.setInterval(() => {
          if (document.visibilityState === 'visible' && navigator.onLine !== false) {
            fetchAngelBook(false);
          }
        }, pollMs);
      }
    });

    return () => {
      unsubscribe();
      window.clearInterval(id);
    };
  }, [autoRefresh, book?.connected, fetchAngelBook]);

  const handleReconcile = async () => {
    setReconciling(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/algo/angel/reconcile-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await safeJsonResponse(res);
      if (data?.book) {
        setBook(data.book);
      }
      if (res.ok && data?.success) {
        const rec = data.reconciliation;
        setFeedback({
          type: 'success',
          message:
            rec?.message ||
            `Reconciled ${rec?.updatedTrades ?? 0} trade(s) against live Angel One Order Book.`,
        });
        if (onReconciled) onReconciled();
      } else {
        setFeedback({
          type: 'error',
          message: data?.error || 'Reconciliation failed.',
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Network error reconciling orders.',
      });
    } finally {
      setReconciling(false);
    }
  };

  const handleCancelOrder = async (item: AngelOrderBookItem) => {
    if (confirmCancelId !== item.orderId) {
      setConfirmCancelId(item.orderId);
      setTimeout(() => {
        setConfirmCancelId((curr) => (curr === item.orderId ? null : curr));
      }, 4000);
      return;
    }
    setConfirmCancelId(null);
    setCancellingId(item.orderId);
    setFeedback(null);
    try {
      const res = await authFetch('/api/algo/angel/cancel-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: item.orderId,
          variety: item.variety || 'NORMAL',
        }),
      });
      const data = await safeJsonResponse(res);
      if (data?.book) {
        setBook(data.book);
      }
      if (res.ok && data?.success) {
        setFeedback({
          type: 'success',
          message: data.message || `Order ${item.orderId} cancelled on Angel One.`,
        });
        if (onReconciled) onReconciled();
      } else {
        setFeedback({
          type: 'error',
          message: data?.error || data?.message || `Unable to cancel order ${item.orderId}.`,
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Network error cancelling Angel One order.',
      });
    } finally {
      setCancellingId(null);
    }
  };

  const filteredOrders = useMemo(() => {
    const list = book?.orders || [];
    const q = searchQuery.trim().toUpperCase();
    return list.filter((ord) => {
      if (statusFilter !== 'ALL') {
        if (statusFilter === 'OPEN') {
          if (ord.status !== 'OPEN' && ord.status !== 'PARTIALLY FILLED') return false;
        } else if (ord.status !== statusFilter) {
          return false;
        }
      }
      if (q) {
        const matchSym = ord.tradingsymbol.toUpperCase().includes(q);
        const matchId = ord.orderId.toUpperCase().includes(q);
        const matchToken = ord.symboltoken.toUpperCase().includes(q);
        if (!matchSym && !matchId && !matchToken) return false;
      }
      return true;
    });
  }, [book?.orders, statusFilter, searchQuery]);

  const filteredTrades = useMemo(() => {
    const list = book?.trades || [];
    const q = searchQuery.trim().toUpperCase();
    if (!q) return list;
    return list.filter(
      (tr) =>
        tr.tradingsymbol.toUpperCase().includes(q) ||
        tr.orderId.toUpperCase().includes(q) ||
        tr.fillId.toUpperCase().includes(q)
    );
  }, [book?.trades, searchQuery]);

  const filteredPositions = useMemo(() => {
    const list = book?.positions || [];
    const q = searchQuery.trim().toUpperCase();
    if (!q) return list;
    return list.filter(
      (pos) =>
        pos.tradingsymbol.toUpperCase().includes(q) ||
        pos.symbol.toUpperCase().includes(q)
    );
  }, [book?.positions, searchQuery]);

  const isConnected = Boolean(book?.connected && book?.isRealSessionAuthenticated);
  const summary = book?.summary;

  return (
    <section className="rounded-2xl bg-[#0c1426] border border-slate-800/90 overflow-hidden">
      {/* Header Bar */}
      <div className="p-4 sm:p-5 border-b border-slate-800/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`p-2.5 rounded-xl border shrink-0 ${
              isConnected
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-400'
            }`}
          >
            <BookOpen size={20} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-white tracking-tight">
                Angel Book — Live API Order Book
              </h3>
              <span
                className={`text-xs font-mono font-semibold ${
                  isConnected ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                · {isConnected ? `Connected (${book?.clientCode || 'SmartAPI'})` : 'Not Connected'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Direct live feed from Angel One SmartAPI Order Book, Trade Book, and Net Broker Positions.
              {book?.lastSyncedAt && (
                <span className="font-mono text-slate-500 ml-1.5">
                  Synced {book.lastSyncedAt}
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoRefresh((prev) => !prev)}
            className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              autoRefresh && isConnected
                ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                : 'bg-[#080f1f] border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Clock size={13} />
            <span>Auto 10s: {autoRefresh ? 'ON' : 'OFF'}</span>
          </button>

          {isConnected && (
            <button
              type="button"
              onClick={handleReconcile}
              disabled={reconciling}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#080f1f] hover:bg-slate-900 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
            >
              <GitCompareArrows size={13} className={reconciling ? 'animate-spin text-emerald-400' : 'text-emerald-400'} />
              <span>{reconciling ? 'Reconciling...' : 'Reconcile Trades'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => fetchAngelBook(true)}
            disabled={syncing}
            className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 transition-colors"
          >
            <RefreshCw size={13} className={syncing ? 'animate-spin' : ''} />
            <span>{syncing ? 'Syncing...' : 'Sync Angel Book'}</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`px-4 py-2.5 border-b text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-950/40 border-rose-500/30 text-rose-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 size={14} className="shrink-0" />
            ) : (
              <XCircle size={14} className="shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-slate-400 hover:text-white text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Disconnected State */}
      {!loading && !isConnected ? (
        <div className="p-6 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-[#080f1f]/60">
          <div className="flex items-start gap-3">
            <ShieldAlert size={20} className="text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h4 className="text-sm font-bold text-white">
                Angel One SmartAPI Session Not Connected
              </h4>
              <p className="text-xs text-slate-400 mt-1 max-w-2xl">
                {book?.error ||
                  'Connect your Angel One SmartAPI credentials (API Key, Client Code, MPIN, and 6-digit TOTP) to stream your live Order Book, executed Trade Book, RMS margin, and net broker positions here.'}
              </p>
            </div>
          </div>
          {onOpenBrokerConfig && (
            <button
              type="button"
              onClick={onOpenBrokerConfig}
              className="min-h-[38px] px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              Connect Angel One API
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-800/80 border-b border-slate-800/80 bg-[#080f1f]/60 font-mono">
            <div className="p-3.5">
              <span className="text-[11px] text-slate-400 block font-sans">Total Orders</span>
              <span className="text-base font-bold text-white tabular-nums mt-0.5 block">
                {summary?.totalOrders ?? 0}
              </span>
              <span className="text-[11px] text-emerald-400 block">
                {summary?.completeOrders ?? 0} complete
              </span>
            </div>

            <div className="p-3.5">
              <span className="text-[11px] text-slate-400 block font-sans">Open / Pending</span>
              <span className="text-base font-bold text-amber-300 tabular-nums mt-0.5 block">
                {(summary?.openOrders ?? 0) + (summary?.partialOrders ?? 0)}
              </span>
              <span className="text-[11px] text-slate-500 block">Live at exchange</span>
            </div>

            <div className="p-3.5">
              <span className="text-[11px] text-slate-400 block font-sans">Rejected / Cancelled</span>
              <span className="text-base font-bold text-rose-400 tabular-nums mt-0.5 block">
                {summary?.rejectedOrders ?? 0}{' '}
                <span className="text-slate-500 font-normal">/ {summary?.cancelledOrders ?? 0}</span>
              </span>
              <span className="text-[11px] text-slate-500 block">Broker status</span>
            </div>

            <div className="p-3.5">
              <span className="text-[11px] text-slate-400 block font-sans">Executed Fills</span>
              <span className="text-base font-bold text-white tabular-nums mt-0.5 block">
                {summary?.totalTrades ?? 0}
              </span>
              <span className="text-[11px] text-slate-500 block">Trade Book</span>
            </div>

            <div className="p-3.5">
              <span className="text-[11px] text-slate-400 block font-sans">Broker Position P&amp;L</span>
              <span
                className={`text-base font-bold tabular-nums mt-0.5 block ${
                  (summary?.totalPositionPnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {(summary?.totalPositionPnl ?? 0) >= 0 ? '+' : ''}
                {formatInr(summary?.totalPositionPnl ?? 0)}
              </span>
              <span className="text-[11px] text-slate-500 block">
                {summary?.openPositions ?? 0} open net qty
              </span>
            </div>

            <div className="p-3.5">
              <span className="text-[11px] text-slate-400 flex items-center gap-1 font-sans">
                <Wallet size={11} className="text-emerald-400" />
                RMS Margin
              </span>
              <span className="text-base font-bold text-emerald-400 tabular-nums mt-0.5 block">
                {formatInr(book?.funds?.net ?? 0, 0)}
              </span>
              <span className="text-[11px] text-slate-500 block">
                Cash {formatInr(book?.funds?.availableCash ?? 0, 0)}
              </span>
            </div>
          </div>

          {/* Sub-View Tabs & Search Toolbar */}
          <div className="px-4 py-3 border-b border-slate-800/80 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveView('orders')}
                className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  activeView === 'orders'
                    ? 'bg-slate-800 text-white border border-emerald-500/40'
                    : 'text-slate-400 hover:text-white border border-transparent'
                }`}
              >
                <BookOpen size={13} className={activeView === 'orders' ? 'text-emerald-400' : ''} />
                <span>Order Book ({book?.orders?.length ?? 0})</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveView('trades')}
                className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  activeView === 'trades'
                    ? 'bg-slate-800 text-white border border-emerald-500/40'
                    : 'text-slate-400 hover:text-white border border-transparent'
                }`}
              >
                <Layers size={13} className={activeView === 'trades' ? 'text-emerald-400' : ''} />
                <span>Trade Book ({book?.trades?.length ?? 0})</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveView('positions')}
                className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  activeView === 'positions'
                    ? 'bg-slate-800 text-white border border-emerald-500/40'
                    : 'text-slate-400 hover:text-white border border-transparent'
                }`}
              >
                <Activity size={13} className={activeView === 'positions' ? 'text-emerald-400' : ''} />
                <span>Positions ({book?.positions?.length ?? 0})</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeView === 'orders' && (
                <div className="flex items-center bg-[#080f1f] p-0.5 rounded-lg border border-slate-800 text-[11px] font-medium">
                  {(['ALL', 'OPEN', 'COMPLETE', 'REJECTED', 'CANCELLED'] as OrderStatusFilter[]).map(
                    (st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setStatusFilter(st)}
                        className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                          statusFilter === st
                            ? 'bg-slate-800 text-white font-semibold'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {st === 'ALL' ? 'All' : st.charAt(0) + st.slice(1).toLowerCase()}
                      </button>
                    )
                  )}
                </div>
              )}

              <div className="relative">
                <Search
                  size={13}
                  className="text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter symbol or Order ID..."
                  className="min-h-[34px] pl-8 pr-3 py-1 rounded-lg bg-[#080f1f] border border-slate-800 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/50 w-48 sm:w-56"
                />
              </div>
            </div>
          </div>

          {/* Table Content */}
          <div className={`overflow-x-auto ${compact ? 'max-h-[380px] overflow-y-auto' : ''}`}>
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-400">
                Loading live Angel One Order Book...
              </div>
            ) : activeView === 'orders' ? (
              filteredOrders.length === 0 ? (
                <div className="p-8 text-center">
                  <ShieldCheck size={22} className="text-slate-600 mx-auto mb-2" />
                  <p className="text-xs font-semibold text-slate-300">
                    No Angel One orders match this view today.
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Any live API order placed via Angel One SmartAPI will appear here immediately with its real broker Order ID and exchange status.
                  </p>
                </div>
              ) : (
                <table className="w-full text-left font-mono text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] text-slate-400 uppercase font-sans bg-[#080f1f]/70">
                      <th className="py-2.5 px-3">Order ID / Time</th>
                      <th className="py-2.5 px-3">Symbol / Exchange</th>
                      <th className="py-2.5 px-3">Side / Type</th>
                      <th className="py-2.5 px-3 text-right">Qty (Filled)</th>
                      <th className="py-2.5 px-3 text-right">Avg / Limit / Trig</th>
                      <th className="py-2.5 px-3">Status &amp; Broker Message</th>
                      <th className="py-2.5 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-slate-200">
                    {filteredOrders.map((ord) => {
                      const canCancel =
                        ord.status === 'OPEN' || ord.status === 'PARTIALLY FILLED';
                      const isConfirming = confirmCancelId === ord.orderId;
                      const isCancelling = cancellingId === ord.orderId;
                      return (
                        <tr key={`${ord.orderId}-${ord.updateTime}`} className="hover:bg-slate-800/25">
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="font-bold text-white">{ord.orderId}</div>
                            <div className="text-[10px] text-slate-500">{ord.updateTime || '—'}</div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="font-bold text-white">{ord.tradingsymbol}</div>
                            <div className="text-[10px] text-slate-400">
                              {ord.exchange} · {ord.producttype}
                              {ord.symboltoken ? ` · #${ord.symboltoken}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div
                              className={`font-bold ${
                                ord.transactiontype === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {ord.transactiontype}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {ord.ordertype}
                              {ord.variety ? ` (${ord.variety})` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap tabular-nums">
                            <div className="text-white font-semibold">
                              {ord.filledShares} / {ord.quantity}
                            </div>
                            {ord.unfilledShares > 0 && (
                              <div className="text-[10px] text-amber-300">
                                {ord.unfilledShares} open
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap tabular-nums">
                            <div className="text-white font-semibold">
                              {ord.averagePrice > 0
                                ? formatInr(ord.averagePrice)
                                : ord.price > 0
                                ? formatInr(ord.price)
                                : 'MKT'}
                            </div>
                            {ord.triggerPrice > 0 && (
                              <div className="text-[10px] text-amber-300">
                                Trig {formatInr(ord.triggerPrice)}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 max-w-[260px]">
                            <div className={`font-bold ${statusBadgeClasses(ord.status)}`}>
                              {ord.status}
                            </div>
                            {ord.text && (
                              <div
                                className="text-[10px] text-slate-400 font-sans truncate"
                                title={ord.text}
                              >
                                {ord.text}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            {canCancel ? (
                              <button
                                type="button"
                                onClick={() => handleCancelOrder(ord)}
                                disabled={isCancelling}
                                className={`min-h-[30px] px-2.5 py-1 rounded-md text-[11px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 transition-colors ${
                                  isConfirming
                                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                                    : 'bg-rose-950/50 hover:bg-rose-900/60 border border-rose-500/40 text-rose-300'
                                }`}
                              >
                                <Trash2 size={11} />
                                <span>
                                  {isCancelling
                                    ? 'Cancelling...'
                                    : isConfirming
                                    ? 'Confirm Cancel'
                                    : 'Cancel'}
                                </span>
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-600">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )
            ) : activeView === 'trades' ? (
              filteredTrades.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  No executed fills found in Angel One Trade Book today.
                </div>
              ) : (
                <table className="w-full text-left font-mono text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] text-slate-400 uppercase font-sans bg-[#080f1f]/70">
                      <th className="py-2.5 px-3">Fill ID / Order ID</th>
                      <th className="py-2.5 px-3">Symbol</th>
                      <th className="py-2.5 px-3">Side</th>
                      <th className="py-2.5 px-3 text-right">Fill Qty</th>
                      <th className="py-2.5 px-3 text-right">Fill Price</th>
                      <th className="py-2.5 px-3 text-right">Fill Value</th>
                      <th className="py-2.5 px-3 text-right">Fill Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-slate-200">
                    {filteredTrades.map((tr) => (
                      <tr key={`${tr.fillId}-${tr.orderId}`} className="hover:bg-slate-800/25">
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-bold text-white">{tr.fillId || '—'}</div>
                          <div className="text-[10px] text-slate-500">Ord {tr.orderId}</div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-bold text-white">{tr.tradingsymbol}</div>
                          <div className="text-[10px] text-slate-400">
                            {tr.exchange} · {tr.producttype}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`font-bold ${
                              tr.transactiontype === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {tr.transactiontype}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{tr.fillSize}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-white font-semibold">
                          {formatInr(tr.fillPrice)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-300">
                          {formatInr(tr.fillSize * tr.fillPrice)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-400 whitespace-nowrap">
                          {tr.fillTime || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : filteredPositions.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No broker positions returned by Angel One for today.
              </div>
            ) : (
              <table className="w-full text-left font-mono text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] text-slate-400 uppercase font-sans bg-[#080f1f]/70">
                    <th className="py-2.5 px-3">Contract</th>
                    <th className="py-2.5 px-3">Exchange / Product</th>
                    <th className="py-2.5 px-3 text-right">Net Qty</th>
                    <th className="py-2.5 px-3 text-right">Avg Price</th>
                    <th className="py-2.5 px-3 text-right">LTP</th>
                    <th className="py-2.5 px-3 text-right">Live P&amp;L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-200">
                  {filteredPositions.map((pos) => (
                    <tr
                      key={`${pos.tradingsymbol}-${pos.producttype}`}
                      className="hover:bg-slate-800/25"
                    >
                      <td className="py-2.5 px-3 font-bold text-white whitespace-nowrap">
                        {pos.tradingsymbol}
                      </td>
                      <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                        {pos.exchange} · {pos.producttype}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-bold tabular-nums ${
                          pos.netqty > 0
                            ? 'text-emerald-400'
                            : pos.netqty < 0
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {pos.netqty}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums">
                        {formatInr(pos.averagePrice)}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-white">
                        {formatInr(pos.ltp)}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-bold tabular-nums ${
                          pos.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {pos.pnl >= 0 ? '+' : ''}
                        {formatInr(pos.pnl)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </section>
  );
};
