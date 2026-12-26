import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Radio, Volume2, VolumeX } from 'lucide-react';
import { ToggleSwitch } from './AdminConsoleShared';

const STORAGE_KEY = 'profitbull_admin_alert_prefs_v1';

interface LocalAlertPrefs {
  entryExitAlerts: boolean;
  soundAlertsEnabled: boolean;
  volume: number; // 0-100
  channels: {
    inAppToast: boolean;
    browserPush: boolean;
    telegramWebhook: boolean;
  };
}

const DEFAULT_PREFS: LocalAlertPrefs = {
  entryExitAlerts: true,
  soundAlertsEnabled: true,
  volume: 75,
  channels: {
    inAppToast: true,
    browserPush: false,
    telegramWebhook: false,
  },
};

function readStoredPrefs(): LocalAlertPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<LocalAlertPrefs>;
    return {
      entryExitAlerts:
        typeof parsed.entryExitAlerts === 'boolean'
          ? parsed.entryExitAlerts
          : DEFAULT_PREFS.entryExitAlerts,
      soundAlertsEnabled:
        typeof parsed.soundAlertsEnabled === 'boolean'
          ? parsed.soundAlertsEnabled
          : DEFAULT_PREFS.soundAlertsEnabled,
      volume:
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? Math.max(0, Math.min(100, Math.round(parsed.volume)))
          : DEFAULT_PREFS.volume,
      channels: {
        inAppToast:
          typeof parsed.channels?.inAppToast === 'boolean'
            ? parsed.channels.inAppToast
            : DEFAULT_PREFS.channels.inAppToast,
        browserPush:
          typeof parsed.channels?.browserPush === 'boolean'
            ? parsed.channels.browserPush
            : DEFAULT_PREFS.channels.browserPush,
        telegramWebhook:
          typeof parsed.channels?.telegramWebhook === 'boolean'
            ? parsed.channels.telegramWebhook
            : DEFAULT_PREFS.channels.telegramWebhook,
      },
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function playTestChime(volumePct: number): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const gainLevel = Math.max(0.02, Math.min(1, volumePct / 100)) * 0.22;

    const now = ctx.currentTime;
    const notes = [587.33, 880]; // D5 -> A5 crisp two-tone chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(gainLevel, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.3);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 650);
  } catch {
    // Audio playback unavailable in restricted browser contexts
  }
}

export interface TradeNotificationsSettingsCardProps {
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  notificationsEnabled?: boolean;
  setNotificationsEnabled?: (next: boolean) => void;
  onSavedToast?: (text?: string) => void;
}

export const TradeNotificationsSettingsCard: React.FC<TradeNotificationsSettingsCardProps> = ({
  soundEnabled,
  onToggleSound,
  notificationsEnabled,
  setNotificationsEnabled,
  onSavedToast,
}) => {
  const [prefs, setPrefs] = useState<LocalAlertPrefs>(() => readStoredPrefs());
  const [testingSound, setTestingSound] = useState(false);

  const effectiveSoundOn =
    typeof soundEnabled === 'boolean' ? soundEnabled : prefs.soundAlertsEnabled;
  const effectiveBrowserPush =
    typeof notificationsEnabled === 'boolean'
      ? notificationsEnabled
      : prefs.channels.browserPush;

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota errors
    }
  }, [prefs]);

  const updatePrefs = useCallback(
    (updater: (prev: LocalAlertPrefs) => LocalAlertPrefs) => {
      setPrefs((prev) => {
        const next = updater(prev);
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage quota errors
        }
        return next;
      });
      onSavedToast?.('Saved!');
    },
    [onSavedToast]
  );

  const handleToggleEntryExit = (nextVal: boolean) => {
    updatePrefs((prev) => ({ ...prev, entryExitAlerts: nextVal }));
  };

  const handleToggleSoundAlert = (nextVal: boolean) => {
    updatePrefs((prev) => ({ ...prev, soundAlertsEnabled: nextVal }));
    if (onToggleSound && typeof soundEnabled === 'boolean' && nextVal !== soundEnabled) {
      onToggleSound();
    }
  };

  const handleVolumeChange = (nextVol: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextVol)));
    setPrefs((prev) => ({ ...prev, volume: clamped }));
  };

  const handleVolumeCommit = () => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore
    }
    onSavedToast?.('Saved!');
  };

  const handleTestSound = () => {
    setTestingSound(true);
    playTestChime(prefs.volume);
    window.setTimeout(() => setTestingSound(false), 500);
  };

  const toggleChannel = (channel: 'inAppToast' | 'browserPush' | 'telegramWebhook') => {
    if (channel === 'browserPush' && setNotificationsEnabled) {
      const nextVal = !effectiveBrowserPush;
      setNotificationsEnabled(nextVal);
      updatePrefs((prev) => ({
        ...prev,
        channels: { ...prev.channels, browserPush: nextVal },
      }));
      return;
    }
    updatePrefs((prev) => ({
      ...prev,
      channels: { ...prev.channels, [channel]: !prev.channels[channel] },
    }));
  };

  const channelPills: Array<{
    key: 'inAppToast' | 'browserPush' | 'telegramWebhook';
    label: string;
    active: boolean;
  }> = [
    { key: 'inAppToast', label: 'In-App Toast', active: prefs.channels.inAppToast },
    { key: 'browserPush', label: 'Browser Push', active: effectiveBrowserPush },
    { key: 'telegramWebhook', label: 'Telegram/Webhook', active: prefs.channels.telegramWebhook },
  ];

  return (
    <section aria-label="Trade Notifications and Sound Alerts" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Bell size={15} className="text-[#10B981] shrink-0" />
          <h3 className="text-sm font-bold text-white tracking-tight">
            Trade Notifications &amp; Sound Alerts
          </h3>
        </div>
        <span className="text-[11px] font-mono text-slate-400">
          Saved locally on this device
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Card 1: Trade Entry & Exit Alerts */}
        <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Bell size={15} className={prefs.entryExitAlerts ? 'text-[#10B981]' : 'text-slate-500'} />
                <span>Trade Entry &amp; Exit Alerts</span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Play chime and show popup on order fill
              </p>
            </div>
            <ToggleSwitch
              checked={prefs.entryExitAlerts}
              onChange={handleToggleEntryExit}
              label="Trade Entry & Exit Alerts"
            />
          </div>
          <div className="pt-2.5 border-t border-[#1E293B] flex items-center justify-between text-[11px] font-mono">
            <span className="text-slate-400">Status</span>
            <span className={prefs.entryExitAlerts ? 'text-[#10B981] font-semibold' : 'text-[#EF4444] font-semibold'}>
              {prefs.entryExitAlerts ? 'Active' : 'Muted'}
            </span>
          </div>
        </div>

        {/* Card 2: Sound Alerts & Volume */}
        <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                {effectiveSoundOn ? (
                  <Volume2 size={15} className="text-[#10B981]" />
                ) : (
                  <VolumeX size={15} className="text-[#EF4444]" />
                )}
                <span>Sound Alerts &amp; Volume</span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Audio alert for kills, errors, and fills
              </p>
            </div>
            <ToggleSwitch
              checked={effectiveSoundOn}
              onChange={handleToggleSoundAlert}
              label="Sound Alerts"
            />
          </div>

          <div className="pt-2.5 border-t border-[#1E293B] flex items-center gap-3">
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={prefs.volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              onMouseUp={handleVolumeCommit}
              onTouchEnd={handleVolumeCommit}
              aria-label="Alert sound volume"
              className="flex-1 h-2 rounded-lg appearance-none bg-[#1E293B] accent-[#10B981] cursor-pointer"
            />
            <span className="text-xs font-mono tabular-nums text-slate-200 w-9 text-right">
              {prefs.volume}%
            </span>
            <button
              type="button"
              onClick={handleTestSound}
              className="min-h-[32px] px-3 py-1 rounded-lg bg-[#0B0F19] hover:bg-[#1E293B] border border-[#1E293B] text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              {testingSound ? 'Playing...' : 'Test Sound'}
            </button>
          </div>
        </div>

        {/* Card 3: Alert Channels */}
        <div className="rounded-xl bg-[#131A26] border border-[#1E293B] p-4 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Radio size={15} className="text-[#10B981]" />
              <span>Alert Channels</span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Choose preferred admin alert delivery channels
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2.5 border-t border-[#1E293B]">
            {channelPills.map((pill) => (
              <button
                key={pill.key}
                type="button"
                aria-pressed={pill.active}
                onClick={() => toggleChannel(pill.key)}
                className={`min-h-[32px] px-3 py-1 rounded-full text-xs font-semibold border whitespace-nowrap cursor-pointer transition-colors ${
                  pill.active
                    ? 'bg-[#10B981]/15 border-[#10B981]/60 text-[#10B981]'
                    : 'bg-[#0B0F19] border-[#1E293B] text-slate-400 hover:text-slate-200 hover:border-slate-600'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};
