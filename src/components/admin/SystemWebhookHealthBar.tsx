import React from 'react';
import { Activity } from 'lucide-react';
import { AdminFOMonitorOverview, SystemTradingConfig } from '../../types/scanner';

export interface SystemWebhookHealthBarProps {
  draft?: SystemTradingConfig | null;
  foOverview?: AdminFOMonitorOverview | null;
}

interface HealthItem {
  label: string;
  ok: boolean;
  statusText: string;
}

export const SystemWebhookHealthBar: React.FC<SystemWebhookHealthBarProps> = ({
  draft,
  foOverview,
}) => {
  const isApiLive =
    foOverview?.angelConnectivityStatus?.apiConnectionStatus === 'CONNECTED' ||
    Boolean(foOverview?.apiHealth?.brokerConnected);
  const validInstruments = Number(foOverview?.apiHealth?.validInstrumentsCount ?? 0);
  const scripMasterOk = isApiLive || validInstruments > 0;
  const segments = draft?.enabled_segments;
  const tvRuleOn = Boolean(draft?.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3 ?? false);

  const items: HealthItem[] = [
    {
      label: 'NIFTY',
      ok: Boolean(segments?.NIFTY ?? true),
      statusText: (segments?.NIFTY ?? true) ? 'Active' : 'Off',
    },
    {
      label: 'BANKNIFTY',
      ok: Boolean(segments?.BANKNIFTY ?? true),
      statusText: (segments?.BANKNIFTY ?? true) ? 'Active' : 'Off',
    },
    {
      label: 'SENSEX',
      ok: Boolean(segments?.SENSEX ?? true),
      statusText: (segments?.SENSEX ?? true) ? 'Active' : 'Off',
    },
    {
      label: 'NATURALGAS',
      ok: Boolean(segments?.MCX_COMMODITY ?? tvRuleOn),
      statusText: (segments?.MCX_COMMODITY ?? tvRuleOn) ? 'Active' : 'Off',
    },
    {
      label: 'Angel One Scrip Master Cache',
      ok: scripMasterOk,
      statusText: scripMasterOk
        ? validInstruments > 0
          ? `Ready (${validInstruments.toLocaleString('en-IN')})`
          : 'Ready'
        : 'Pending',
    },
  ];

  return (
    <section
      aria-label="System and Webhook Health"
      className="rounded-xl bg-[#131A26] border border-[#1E293B] px-4 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
    >
      <div className="flex items-center gap-2 shrink-0">
        <Activity size={15} className="text-[#10B981]" />
        <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
          System &amp; Webhook Health
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {items.map((item) => (
          <div
            key={item.label}
            className="inline-flex items-center gap-2 text-xs whitespace-nowrap"
          >
            <span
              aria-hidden="true"
              className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                item.ok ? 'bg-[#10B981]' : 'bg-[#EF4444]'
              }`}
            />
            <span className="font-semibold text-white">{item.label}</span>
            <span
              className={`font-mono text-[11px] tabular-nums ${
                item.ok ? 'text-[#10B981]' : 'text-[#EF4444]'
              }`}
            >
              {item.statusText}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
};
