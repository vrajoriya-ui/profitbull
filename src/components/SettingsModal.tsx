import React from 'react';
import { X, Volume2, Smartphone, Bell, LogOut, CircleUser, Settings } from 'lucide-react';
import { IconBadge, PB_ICON_STROKE } from './ui/PremiumIcon';
import { alertSoundManager } from '../utils/audioAlert';
import { useSubscriberLanguage } from '../i18n/LanguageContext';
import { LanguageSelector } from './LanguageSelector';
import { TradingModeBadge } from './TradingModeBadge';
import { DailyProfitLockSettingsCard } from './DailyProfitLockSettingsCard';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  soundEnabled: boolean;
  setSoundEnabled: (val: boolean) => void;
  vibrationEnabled: boolean;
  setVibrationEnabled: (val: boolean) => void;
  notificationsEnabled: boolean;
  setNotificationsEnabled: (val: boolean) => void;
  alertMode: 'LTP_INSTANT' | 'CANDLE_CONFIRMED';
  setAlertMode: (mode: 'LTP_INSTANT' | 'CANDLE_CONFIRMED') => void;
  sessionMode: 'LIVE' | 'REPLAY';
  setSessionMode: (mode: 'LIVE' | 'REPLAY', timeMinutes?: number) => void;
  dataSource: {
    provider: string;
    status: 'CONNECTED' | 'RECONNECTING' | 'STALE' | 'OFFLINE';
    latencyMs: number;
    feedType: string;
    lastHeartbeat: string;
  };
  userEmail?: string;
  userRole?: 'ADMIN' | 'SUBSCRIBER';
  globalTradingMode?: string;
  onLogout?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  soundEnabled,
  setSoundEnabled,
  vibrationEnabled,
  setVibrationEnabled,
  notificationsEnabled,
  setNotificationsEnabled,
  alertMode,
  setAlertMode,
  sessionMode,
  setSessionMode,
  dataSource,
  userEmail,
  userRole,
  globalTradingMode,
  onLogout,
}) => {
  const { t } = useSubscriberLanguage();

  if (!isOpen) return null;

  const requestNotificationPermission = async () => {
    if ('Notification' in window) {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        setNotificationsEnabled(true);
        alertSoundManager.setNotificationsEnabled(true);
        alertSoundManager.triggerBrowserNotification(
          'NSE Smart Intraday Scanner',
          'Push notifications enabled for real-time breakout alerts.'
        );
      } else {
        setNotificationsEnabled(false);
        alertSoundManager.setNotificationsEnabled(false);
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
      <div className="w-full max-w-lg bg-[#0c1426] border border-slate-800 rounded-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800/80">
          <div className="flex items-center gap-3">
            <IconBadge icon={Settings} tone="navy" size="md" />
            <div>
              <h3 className="font-display text-base font-bold text-white tracking-tight">
                {t.settingsModal.title}
              </h3>
              <p className="text-xs text-slate-400">
                {t.settingsModal.subtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer transition-colors pb-icon-press"
          >
            <X size={18} strokeWidth={PB_ICON_STROKE} />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 space-y-5 max-h-[78vh] overflow-y-auto">
          {/* Global Trading Mode (Read-Only Status) */}
          <div className="p-3.5 rounded-xl bg-[#080f1f] border border-slate-800 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-white">Trading Mode</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Controlled globally in Administrator Settings
              </div>
            </div>
            <TradingModeBadge mode={globalTradingMode} compact />
          </div>

          {/* Daily Profit Lock & Trailing Stop-Loss Settings Card */}
          <DailyProfitLockSettingsCard compact />

          {/* Subscriber Display Language */}
          <LanguageSelector variant="card" />

          {/* Alert Audio & Notifications */}
          <div className="space-y-3">
            <h4 className="text-xs font-semibold text-slate-300">
              {t.settingsModal.audioNotificationsHeading}
            </h4>
            <div className="divide-y divide-slate-800/80 border border-slate-800/80 rounded-xl bg-[#080f1f]">
              <div className="flex items-center justify-between p-3.5 gap-3">
                <div className="flex items-center gap-3">
                  <IconBadge icon={Volume2} tone="green" size="sm" />
                  <div>
                    <div className="text-xs font-semibold text-white">
                      {t.settingsModal.audioSynthesizerTitle}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {t.settingsModal.audioSynthesizerDesc}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={soundEnabled}
                  onClick={() => {
                    const newVal = !soundEnabled;
                    setSoundEnabled(newVal);
                    alertSoundManager.setSoundEnabled(newVal);
                    if (newVal) alertSoundManager.playBuyCallSound();
                  }}
                  className={`w-11 h-6 rounded-full transition-colors relative flex items-center p-1 cursor-pointer shrink-0 ${
                    soundEnabled ? 'bg-emerald-500' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded-full bg-white transition-transform ${
                      soundEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between p-3.5 gap-3">
                <div className="flex items-center gap-3">
                  <IconBadge icon={Smartphone} tone="blue" size="sm" />
                  <div>
                    <div className="text-xs font-semibold text-white">
                      {t.settingsModal.hapticTitle}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {t.settingsModal.hapticDesc}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={vibrationEnabled}
                  onClick={() => {
                    const newVal = !vibrationEnabled;
                    setVibrationEnabled(newVal);
                    alertSoundManager.setVibrationEnabled(newVal);
                    if (newVal) alertSoundManager.triggerVibration();
                  }}
                  className={`w-11 h-6 rounded-full transition-colors relative flex items-center p-1 cursor-pointer shrink-0 ${
                    vibrationEnabled ? 'bg-emerald-500' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded-full bg-white transition-transform ${
                      vibrationEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between p-3.5 gap-3">
                <div className="flex items-center gap-3">
                  <IconBadge icon={Bell} tone="orange" size="sm" />
                  <div>
                    <div className="text-xs font-semibold text-white">
                      {t.settingsModal.pushTitle}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {t.settingsModal.pushDesc}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={requestNotificationPermission}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                    notificationsEnabled
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                  }`}
                >
                  {notificationsEnabled ? t.settingsModal.pushEnabled : t.settingsModal.pushAllow}
                </button>
              </div>
            </div>
          </div>

          {/* Breakout Detection Mode (Admin only — hides candle close vs LTP filter logic from subscribers) */}
          {userRole === 'ADMIN' && (
            <div className="space-y-2.5">
              <h4 className="text-xs font-semibold text-slate-300">
                {t.settingsModal.breakoutModeHeading}
              </h4>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setAlertMode('LTP_INSTANT')}
                  className={`p-3.5 rounded-xl border text-left cursor-pointer transition-colors ${
                    alertMode === 'LTP_INSTANT'
                      ? 'bg-[#080f1f] border-emerald-500 text-white'
                      : 'bg-[#080f1f] border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  <div className="text-xs font-semibold">{t.settingsModal.ltpInstantTitle}</div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    {t.settingsModal.ltpInstantDesc}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setAlertMode('CANDLE_CONFIRMED')}
                  className={`p-3.5 rounded-xl border text-left cursor-pointer transition-colors ${
                    alertMode === 'CANDLE_CONFIRMED'
                      ? 'bg-[#080f1f] border-emerald-500 text-white'
                      : 'bg-[#080f1f] border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  <div className="text-xs font-semibold">{t.settingsModal.candleCloseTitle}</div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    {t.settingsModal.candleCloseDesc}
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* Session Simulation Replay (Admin only — hides pre-scan / filter stage timing from subscribers) */}
          {userRole === 'ADMIN' && (
            <div className="space-y-2.5">
              <h4 className="text-xs font-semibold text-slate-300">
                {t.settingsModal.sessionFeedHeading}
              </h4>
              <div className="p-3.5 rounded-xl bg-[#080f1f] border border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-300">{t.settingsModal.marketClockSource}</span>
                  <div className="flex items-center gap-1 bg-[#060b16] p-1 rounded-lg border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setSessionMode('LIVE')}
                      className={`px-3 py-1 rounded text-xs font-semibold cursor-pointer ${
                        sessionMode === 'LIVE'
                          ? 'bg-emerald-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {t.settingsModal.liveIst}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSessionMode('REPLAY', 9 * 60 + 30)}
                      className={`px-3 py-1 rounded text-xs font-semibold cursor-pointer ${
                        sessionMode === 'REPLAY'
                          ? 'bg-slate-700 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {t.settingsModal.replay}
                    </button>
                  </div>
                </div>

                {sessionMode === 'REPLAY' && (
                  <div className="pt-2.5 border-t border-slate-800">
                    <span className="text-[11px] text-slate-400 block mb-2">
                      Select Trading Session Time:
                    </span>
                    <div className="grid grid-cols-4 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSessionMode('REPLAY', 9 * 60 + 18)}
                        className="p-2 rounded-lg bg-[#060b16] hover:bg-slate-800 border border-slate-800 text-[11px] font-mono text-center text-slate-300 cursor-pointer"
                      >
                        09:18 AM
                        <span className="block text-[9px] font-sans text-slate-500">Pre-Scan</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSessionMode('REPLAY', 9 * 60 + 22)}
                        className="p-2 rounded-lg bg-[#060b16] hover:bg-slate-800 border border-slate-800 text-[11px] font-mono text-center text-slate-300 cursor-pointer"
                      >
                        09:22 AM
                        <span className="block text-[9px] font-sans text-slate-500">Filter 1–3</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSessionMode('REPLAY', 9 * 60 + 26)}
                        className="p-2 rounded-lg bg-[#060b16] hover:bg-slate-800 border border-slate-800 text-[11px] font-mono text-center text-slate-300 cursor-pointer"
                      >
                        09:26 AM
                        <span className="block text-[9px] font-sans text-slate-500">NIFTY Lock</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSessionMode('REPLAY', 9 * 60 + 35)}
                        className="p-2 rounded-lg bg-[#060b16] hover:bg-slate-800 border border-emerald-500/40 text-[11px] font-mono text-center text-emerald-400 font-semibold cursor-pointer"
                      >
                        09:35 AM
                        <span className="block text-[9px] font-sans text-emerald-500">Breakouts</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Data Feed Info */}
          <div className="p-3.5 rounded-xl bg-[#080f1f] border border-slate-800 text-xs font-mono space-y-1.5 tabular-nums">
            <div className="flex justify-between">
              <span className="text-slate-400 font-sans">{t.settingsModal.provider}</span>
              <span className="text-slate-200">{dataSource.provider}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400 font-sans">{t.settingsModal.feedType}</span>
              <span className="text-emerald-400">{dataSource.feedType}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400 font-sans">{t.settingsModal.latency}</span>
              <span className="text-slate-200">{dataSource.latencyMs} ms</span>
            </div>
          </div>

          {/* Signed-in Session Info */}
          {onLogout && (
            <div className="p-3.5 rounded-xl bg-[#080f1f] border border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <IconBadge icon={CircleUser} tone="green" size="sm" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white truncate">
                    {userEmail || 'Signed In'}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {userRole === 'ADMIN'
                      ? t.settingsModal.administrator
                      : t.settingsModal.approvedSubscriber}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onLogout();
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/40 text-rose-200 text-xs font-semibold shrink-0 cursor-pointer transition-colors pb-icon-press"
              >
                <LogOut size={13} strokeWidth={PB_ICON_STROKE} />
                <span>{t.common.logout}</span>
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-4 border-t border-slate-800/80 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs sm:text-sm font-bold cursor-pointer transition-colors"
          >
            {t.common.done}
          </button>
        </div>
      </div>
    </div>
  );
};
