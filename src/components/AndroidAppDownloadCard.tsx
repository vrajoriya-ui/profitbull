import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { publicFetch, safeJsonResponse } from '../utils/authClient';
import { PublicAndroidApkSummary } from '../types/androidApk';
import { ProfitBullLogo } from './ProfitBullLogo';
import { usePWAInstall } from '../hooks/usePWAInstall';

function formatReleaseDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

interface AndroidAppDownloadCardProps {
  variant?: 'login' | 'subscriber';
}

export const AndroidAppDownloadCard: React.FC<AndroidAppDownloadCardProps> = ({
  variant = 'login',
}) => {
  const isSubscriberPage = variant === 'subscriber';
  const [apkInfo, setApkInfo] = useState<PublicAndroidApkSummary | null>(null);
  const [loadingInfo, setLoadingInfo] = useState<boolean>(true);
  const [checkingAgain, setCheckingAgain] = useState<boolean>(false);

  const [downloading, setDownloading] = useState<boolean>(false);
  const [downloadStatus, setDownloadStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [installingPwa, setInstallingPwa] = useState<boolean>(false);

  const fetchLatestApkInfo = async (): Promise<PublicAndroidApkSummary | null> => {
    try {
      const res = await publicFetch(`/api/app/android/latest?_ts=${Date.now()}`, {
        cache: 'no-store',
      });
      const data = await safeJsonResponse(res);
      if (res.ok && data) {
        const parsed = data as PublicAndroidApkSummary;
        setApkInfo(parsed);
        return parsed;
      }
    } catch {
      // Non-fatal
    }
    return null;
  };

  useEffect(() => {
    let active = true;
    (async () => {
      const latest = await fetchLatestApkInfo();
      if (active) {
        if (latest) setApkInfo(latest);
        setLoadingInfo(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleRecheckApk = async () => {
    setCheckingAgain(true);
    setDownloadStatus('idle');
    setStatusMessage(null);
    try {
      const latest = await fetchLatestApkInfo();
      if (latest?.available) {
        setDownloadStatus('success');
        setStatusMessage(`Profit Bull v${latest.versionName} APK is ready to download.`);
      }
    } finally {
      setCheckingAgain(false);
    }
  };

  const handleInstallDirectPwa = async () => {
    if (installingPwa) return;
    setInstallingPwa(true);
    setDownloadStatus('idle');
    setStatusMessage(null);
    try {
      const accepted = await install();
      if (accepted) {
        setDownloadStatus('success');
        setStatusMessage('Profit Bull Android App is being installed to your home screen.');
      }
    } finally {
      setInstallingPwa(false);
    }
  };

  const handleDownloadApk = async () => {
    if (downloading) return;

    setDownloading(true);
    setDownloadStatus('idle');
    setStatusMessage(null);

    try {
      // Always verify latest approved APK metadata before triggering native download
      const latestInfo = (await fetchLatestApkInfo()) || apkInfo;

      if (!latestInfo?.available || !latestInfo.downloadUrl) {
        setDownloadStatus('error');
        setStatusMessage(
          'No signed APK file has been published by the administrator yet. Use the Install App option below or check back after the admin uploads the APK.'
        );
        return;
      }

      const downloadEndpoint = `${latestInfo.downloadUrl}?v=${encodeURIComponent(
        latestInfo.versionName || 'latest'
      )}`;

      // Preflight HEAD check ensures the server file is intact before handing off to Android Download Manager
      const preflight = await fetch(downloadEndpoint, {
        method: 'HEAD',
        cache: 'no-store',
      });

      if (!preflight.ok) {
        throw new Error(
          'The APK file is temporarily unavailable on the server. Please try again shortly.'
        );
      }

      // Hand off directly to the browser / Android native Download Manager (avoids mobile RAM/blob failures)
      const fileName =
        latestInfo.fileName || `ProfitBull-v${latestInfo.versionName || 'latest'}.apk`;
      const anchor = document.createElement('a');
      anchor.href = downloadEndpoint;
      anchor.download = fileName;
      anchor.rel = 'noopener noreferrer';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);

      setDownloadStatus('success');
      setStatusMessage(
        `Downloading Profit Bull v${latestInfo.versionName} (${latestInfo.fileSizeFormatted || 'APK'}). Check your notification bar to open and install once complete.`
      );
    } catch (err: any) {
      setDownloadStatus('error');
      setStatusMessage(
        err?.message || 'Download failed. Please verify your internet connection and try again.'
      );
    } finally {
      setDownloading(false);
    }
  };

  const hasPublishedApk = Boolean(apkInfo?.available && apkInfo?.downloadUrl);

  return (
    <section
      aria-label="Download Profit Bull Android App"
      className={
        isSubscriberPage
          ? 'rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden pb-fade-in'
          : 'mt-5 rounded-2xl bg-[#0B1221] border border-slate-800/90 shadow-[0_14px_36px_-14px_rgba(0,0,0,0.65)] overflow-hidden pb-fade-in'
      }
    >
      <div className="p-5 sm:p-6">
        {/* Top Row: Profit Bull Logo + App Title */}
        <div className="flex items-center gap-3.5">
          <ProfitBullLogo variant="mark" size="md" />

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium text-emerald-400">
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <Smartphone size={13} aria-hidden="true" />
                <span>Official Mobile App</span>
              </span>
              {apkInfo?.packageName && (
                <span className="font-mono text-[11px] text-slate-400 truncate">
                  · {apkInfo.packageName}
                </span>
              )}
            </div>
            <h2 className="font-display text-base font-bold text-white leading-snug mt-0.5">
              PROFIT <span className="text-amber-400">BULL</span> for Android
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {isSubscriberPage
                ? hasPublishedApk
                  ? 'Download the latest verified Profit Bull APK directly to your Android phone.'
                  : 'Install Profit Bull on your phone for one-tap access to live signals and positions.'
                : hasPublishedApk
                ? 'Direct download of the latest approved APK. No login required.'
                : 'Install Profit Bull directly on your phone as a full-screen mobile app.'}
            </p>
          </div>
        </div>

        {/* Version, Size & Release Date Metadata Strip (shown when signed APK is published) */}
        {loadingInfo ? (
          <div className="mt-4 py-2.5 px-3.5 rounded-xl bg-[#0F182B] border border-slate-800 text-xs text-slate-400 flex items-center gap-2">
            <RefreshCw size={13} className="animate-spin text-amber-400" />
            <span>Checking latest approved Android APK...</span>
          </div>
        ) : hasPublishedApk && apkInfo ? (
          <div className="mt-4 space-y-2.5">
            <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#0F182B] border border-slate-800/80 px-3.5 py-2.5 text-center">
              <div>
                <div className="text-[11px] font-medium text-slate-400">Version</div>
                <div className="text-xs sm:text-[13px] font-bold text-white font-mono tabular-nums mt-0.5">
                  v{apkInfo.versionName}
                </div>
              </div>
              <div className="border-x border-slate-800 px-1">
                <div className="text-[11px] font-medium text-slate-400">File Size</div>
                <div className="text-xs sm:text-[13px] font-bold text-white font-mono tabular-nums mt-0.5">
                  {apkInfo.fileSizeFormatted || '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-slate-400">Released</div>
                <div className="text-xs sm:text-[13px] font-bold text-white tabular-nums mt-0.5">
                  {formatReleaseDate(apkInfo.releaseDate)}
                </div>
              </div>
            </div>
            {apkInfo.releaseNotes && (
              <p className="text-xs text-slate-300 leading-relaxed px-0.5">
                <span className="font-semibold text-slate-200">What&apos;s new: </span>
                {apkInfo.releaseNotes}
              </p>
            )}
            {apkInfo.sha256Checksum && (
              <div className="text-[11px] text-slate-400 font-mono truncate px-0.5">
                SHA-256: {apkInfo.sha256Checksum.slice(0, 16)}…{apkInfo.sha256Checksum.slice(-8)}
              </div>
            )}
          </div>
        ) : null}

        {/* Primary Action Area */}
        <div className="mt-4">
          {loadingInfo ? null : hasPublishedApk ? (
            <button
              type="button"
              onClick={handleDownloadApk}
              disabled={downloading}
              className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-slate-950 text-sm font-bold inline-flex items-center justify-center gap-2.5 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
            >
              {downloading ? (
                <>
                  <RefreshCw size={16} className="animate-spin" />
                  <span>Starting APK Download...</span>
                </>
              ) : (
                <>
                  <Download size={17} />
                  <span>Download Android App (.apk)</span>
                </>
              )}
            </button>
          ) : isInstalled ? (
            <div className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/35 text-emerald-300 text-xs font-semibold flex items-center justify-center gap-2">
              <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
              <span>Profit Bull App is installed on this device</span>
            </div>
          ) : isInstallable ? (
            <button
              type="button"
              onClick={handleInstallDirectPwa}
              disabled={installingPwa}
              className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-slate-950 text-sm font-bold inline-flex items-center justify-center gap-2.5 transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              {installingPwa ? (
                <>
                  <RefreshCw size={16} className="animate-spin" />
                  <span>Installing App...</span>
                </>
              ) : (
                <>
                  <Download size={17} />
                  <span>Install Android App</span>
                </>
              )}
            </button>
          ) : (
            <div className="rounded-xl bg-[#0F182B] border border-slate-800 px-4 py-3 flex items-center justify-between gap-3">
              <div className="text-xs text-slate-300 leading-relaxed">
                <span className="font-semibold text-white">Direct Mobile App Ready</span>
                <span className="block text-[11px] text-slate-400 mt-0.5">
                  Follow the quick steps below to install Profit Bull on your home screen. Signed APK downloads activate automatically once published in Admin Console → Android App.
                </span>
              </div>
              <button
                type="button"
                onClick={handleRecheckApk}
                disabled={checkingAgain}
                className="min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 transition-colors"
              >
                <RefreshCw size={12} className={checkingAgain ? 'animate-spin text-amber-400' : ''} />
                <span>Check APK</span>
              </button>
            </div>
          )}
        </div>

        {/* Success / Failure Banner */}
        {downloadStatus === 'success' && statusMessage && (
          <div
            role="status"
            className="mt-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2.5 text-xs text-emerald-300 flex items-start gap-2"
          >
            <CheckCircle2 size={15} className="text-emerald-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{statusMessage}</span>
          </div>
        )}

        {downloadStatus === 'error' && statusMessage && (
          <div
            role="alert"
            className="mt-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-300 flex items-start gap-2"
          >
            <AlertTriangle size={15} className="text-rose-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{statusMessage}</span>
          </div>
        )}

        {/* Brief Installation Instructions Directly Below Button */}
        <div className="mt-4 pt-3.5 border-t border-slate-800/80">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200 mb-2.5">
            <ShieldCheck size={14} className="text-orange-400 shrink-0" />
            <span>How to Install</span>
          </div>
          {hasPublishedApk ? (
            <ol className="space-y-2 text-xs text-slate-400 leading-relaxed">
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-md bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-mono font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <span>Open the downloaded APK file.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-md bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-mono font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <span>Allow installation from this source if Android requests permission.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-md bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-mono font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <span>Tap Install.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-md bg-orange-500/20 border border-orange-500/40 text-orange-300 text-[11px] font-mono font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                  4
                </span>
                <span>Open Profit Bull and log in using your approved mobile number.</span>
              </li>
            </ol>
          ) : (
            <ol className="space-y-2 text-xs text-slate-400 leading-relaxed">
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-md bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-mono font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <span>
                  {isIOS
                    ? 'Tap the Share icon at the bottom of Safari.'
                    : 'Open this page in Chrome and tap the menu icon (⋮) at the top right.'}
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-md bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-mono font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <span>
                  {isIOS
                    ? 'Select "Add to Home Screen" and tap Add.'
                    : 'Tap "Install app" or "Add to Home screen", then confirm Install.'}
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-md bg-orange-500/20 border border-orange-500/40 text-orange-300 text-[11px] font-mono font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <span>Open Profit Bull from your home screen and log in with your approved mobile number.</span>
              </li>
            </ol>
          )}
        </div>
      </div>
    </section>
  );
};
