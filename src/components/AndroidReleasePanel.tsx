import React, { useEffect, useState, useCallback } from 'react';
import {
  Smartphone,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Copy,
  Check,
  Save,
  ExternalLink,
  RefreshCw,
  Terminal,
  FileCode2,
  Download,
} from 'lucide-react';
import { authFetch, safeJsonResponse } from '../utils/authClient';

interface AndroidReleaseConfig {
  packageName: string;
  appName: string;
  shortName: string;
  hostDomain: string;
  versionName: string;
  versionCode: number;
  sha256CertFingerprints: string[];
  supportEmail: string;
  privacyContactName: string;
  updatedAt: string;
  updatedBy: string;
}

interface AndroidReleaseReadiness {
  hasHttpsHost: boolean;
  hasValidPackageName: boolean;
  hasSha256Fingerprints: boolean;
  hasPwaIcons: boolean;
  hasAndroidProject: boolean;
  assetLinksUrl: string;
  privacyPolicyUrl: string;
  accountDeletionUrl: string;
  manifestUrl: string;
}

export const AndroidReleasePanel: React.FC = () => {
  const [config, setConfig] = useState<AndroidReleaseConfig | null>(null);
  const [readiness, setReadiness] = useState<AndroidReleaseReadiness | null>(null);
  const [assetLinks, setAssetLinks] = useState<unknown[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [downloadingZip, setDownloadingZip] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Editable form fields
  const [packageName, setPackageName] = useState('com.profitbull.app');
  const [appName, setAppName] = useState('Profit Bull');
  const [shortName, setShortName] = useState('Profit Bull');
  const [hostDomain, setHostDomain] = useState('');
  const [versionName, setVersionName] = useState('1.0.0');
  const [versionCode, setVersionCode] = useState('1');
  const [fingerprintsText, setFingerprintsText] = useState('');
  const [supportEmail, setSupportEmail] = useState('');
  const [privacyContactName, setPrivacyContactName] = useState('');

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch(`/api/admin/android-release/config?_ts=${Date.now()}`, {
        cache: 'no-store',
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setConfig(json.config);
      setReadiness(json.readiness);
      setAssetLinks(json.assetLinks || []);

      setPackageName(json.config.packageName || 'com.profitbull.app');
      setAppName(json.config.appName || 'Profit Bull');
      setShortName(json.config.shortName || 'Profit Bull');
      setHostDomain(json.config.hostDomain || '');
      setVersionName(json.config.versionName || '1.0.0');
      setVersionCode(String(json.config.versionCode || 1));
      setFingerprintsText((json.config.sha256CertFingerprints || []).join('\n'));
      setSupportEmail(json.config.supportEmail || '');
      setPrivacyContactName(json.config.privacyContactName || '');
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'Failed to load Android Play Console configuration.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await authFetch('/api/admin/android-release/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packageName,
          appName,
          shortName,
          hostDomain,
          versionName,
          versionCode: Number(versionCode) || 1,
          sha256CertFingerprints: fingerprintsText,
          supportEmail,
          privacyContactName,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json.success) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setConfig(json.config);
      setReadiness(json.readiness);
      setAssetLinks(json.assetLinks || []);
      setFingerprintsText((json.config.sha256CertFingerprints || []).join('\n'));
      setStatusMsg({
        type: 'success',
        text: 'Android Play Console & Digital Asset Links configuration saved. /.well-known/assetlinks.json is live immediately.',
      });
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'Unable to save Android configuration.',
      });
    } finally {
      setSaving(false);
    }
  };

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleDownloadAndroidZip = async () => {
    setDownloadingZip(true);
    setStatusMsg(null);
    try {
      const res = await authFetch('/api/admin/android-release/download-project', {
        method: 'GET',
      });
      if (!res.ok) {
        const errJson = await safeJsonResponse(res).catch(() => ({}));
        throw new Error(errJson?.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${(packageName || 'com.profitbull.app').replace(/[^a-z0-9._-]/gi, '_')}-v${versionName || '1.0.0'}-android-studio.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setStatusMsg({
        type: 'success',
        text: 'Android Studio project downloaded (.zip). Unzip, open /android in Android Studio, and click Build → Generate Signed App Bundle (.aab).',
      });
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'Failed to download Android Studio project ZIP.',
      });
    } finally {
      setDownloadingZip(false);
    }
  };

  const keytoolCmd = `keytool -genkey -v -keystore android/profitbull-upload-key.jks -alias profitbull -keyalg RSA -keysize 2048 -validity 10000`;
  const buildCmd = `./scripts/build-android-release.sh`;
  const gradleCmd = `cd android && ./gradlew bundleRelease -PAPP_ID=${packageName} -PAPP_HOST=${hostDomain || 'your-domain.com'} -PVERSION_CODE=${versionCode || '1'} -PVERSION_NAME=${versionName || '1.0.0'}`;

  if (loading) {
    return (
      <div className="p-8 text-center text-slate-400 text-xs flex items-center justify-center gap-2">
        <RefreshCw size={14} className="animate-spin text-emerald-400" />
        <span>Loading Android & Google Play Console configuration...</span>
      </div>
    );
  }

  const checklistItems = [
    {
      label: 'Android TWA Gradle Project (/android, Target SDK 35)',
      ok: Boolean(readiness?.hasAndroidProject),
      detail: 'Native Trusted Web Activity wrapper ready to compile app-release.aab',
    },
    {
      label: 'PWA Icons & Adaptive Launcher Assets (192px, 512px, Maskable)',
      ok: Boolean(readiness?.hasPwaIcons),
      detail: 'Required for Play Store icon & splash screen generation',
    },
    {
      label: 'Valid Android Package Name (applicationId)',
      ok: Boolean(readiness?.hasValidPackageName),
      detail: config?.packageName || 'com.profitbull.app',
    },
    {
      label: 'Production HTTPS Domain Configured',
      ok: Boolean(readiness?.hasHttpsHost),
      detail: config?.hostDomain || 'Set your production HTTPS host below',
    },
    {
      label: 'SHA-256 Play App Signing Fingerprint Added',
      ok: Boolean(readiness?.hasSha256Fingerprints),
      detail: readiness?.hasSha256Fingerprints
        ? `${config?.sha256CertFingerprints.length} fingerprint(s) active in /.well-known/assetlinks.json`
        : 'Paste your Upload Key & Google Play App Signing SHA-256 below to remove the browser bar',
    },
  ];

  return (
    <div className="p-5 space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-800">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Smartphone size={18} className="text-emerald-400" />
            <span>Android App (.aab) & Google Play Console Release Center</span>
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Manage Digital Asset Links (full-screen TWA verification), Play Console Privacy/Deletion URLs, and signed Android App Bundle (<span className="font-mono text-slate-200">.aab</span>) build parameters.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
          <button
            type="button"
            onClick={handleDownloadAndroidZip}
            disabled={downloadingZip}
            className="min-h-[38px] px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download size={14} />
            <span>{downloadingZip ? 'Packaging ZIP...' : 'Download Android Studio Project (.zip)'}</span>
          </button>
          <button
            type="button"
            onClick={loadConfig}
            className="min-h-[38px] px-3 py-2 rounded-lg bg-[#060b16] hover:bg-slate-900 border border-slate-700 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw size={13} />
            <span>Refresh Check</span>
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`rounded-xl px-4 py-3 text-xs border flex items-start gap-2.5 ${
            statusMsg.type === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
          }`}
        >
          {statusMsg.type === 'success' ? (
            <CheckCircle2 size={15} className="text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle size={15} className="text-rose-400 shrink-0 mt-0.5" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* Play Console Readiness Checklist */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {checklistItems.map((item) => (
          <div
            key={item.label}
            className={`rounded-xl p-3.5 border ${
              item.ok
                ? 'bg-emerald-950/20 border-emerald-500/30'
                : 'bg-amber-950/20 border-amber-500/30'
            }`}
          >
            <div className="flex items-start gap-2">
              {item.ok ? (
                <CheckCircle2 size={15} className="text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle size={15} className="text-amber-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white leading-snug">{item.label}</div>
                <div className="text-[11px] text-slate-400 mt-1 break-all">{item.detail}</div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Live Google Play Console URLs */}
      {readiness && (
        <div className="rounded-xl bg-[#060b16] border border-slate-800 p-4 space-y-3">
          <div className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
            <ShieldCheck size={14} className="text-emerald-400" />
            <span>Required Google Play Console Live URLs</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[
              { key: 'privacy', label: 'Privacy Policy URL (Store Listing / App Content)', url: readiness.privacyPolicyUrl, href: '/privacy-policy' },
              { key: 'deletion', label: 'Account & Data Deletion URL (Data Safety)', url: readiness.accountDeletionUrl, href: '/account-deletion' },
              { key: 'assetlinks', label: 'Digital Asset Links (TWA Fullscreen Verification)', url: readiness.assetLinksUrl, href: '/.well-known/assetlinks.json' },
              { key: 'manifest', label: 'Web App Manifest (PWA / Bubblewrap)', url: readiness.manifestUrl, href: '/manifest.webmanifest' },
            ].map((row) => (
              <div
                key={row.key}
                className="rounded-lg bg-[#0c1426] border border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-slate-400">{row.label}</div>
                  <div className="font-mono text-xs text-emerald-300 truncate mt-0.5">{row.url}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => copyValue(row.key, row.url)}
                    className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                    title="Copy URL"
                  >
                    {copiedKey === row.key ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                  </button>
                  <a
                    href={row.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200"
                    title="Open Endpoint"
                  >
                    <ExternalLink size={13} />
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Editable Android App & Digital Asset Links Form */}
      <form
        onSubmit={handleSave}
        className="rounded-xl bg-[#060b16] border border-slate-800 p-4 space-y-4"
      >
        <div className="text-xs font-bold text-white uppercase tracking-wider">
          Android App Identity & Digital Asset Links Settings
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">
              Android Package Name (Application ID)
            </label>
            <input
              type="text"
              value={packageName}
              onChange={(e) => setPackageName(e.target.value)}
              placeholder="com.profitbull.app"
              className="w-full h-10 px-3 rounded-lg bg-[#0c1426] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">
              Production HTTPS Domain (without https://)
            </label>
            <input
              type="text"
              value={hostDomain}
              onChange={(e) => setHostDomain(e.target.value)}
              placeholder="app.profitbull.in"
              className="w-full h-10 px-3 rounded-lg bg-[#0c1426] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Version Name
              </label>
              <input
                type="text"
                value={versionName}
                onChange={(e) => setVersionName(e.target.value)}
                placeholder="1.0.0"
                className="w-full h-10 px-3 rounded-lg bg-[#0c1426] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Version Code
              </label>
              <input
                type="number"
                min={1}
                value={versionCode}
                onChange={(e) => setVersionCode(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#0c1426] border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">
              App Name (Play Store Title)
            </label>
            <input
              type="text"
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              className="w-full h-10 px-3 rounded-lg bg-[#0c1426] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">
              Launcher Short Name (max 12 chars)
            </label>
            <input
              type="text"
              maxLength={12}
              value={shortName}
              onChange={(e) => setShortName(e.target.value)}
              className="w-full h-10 px-3 rounded-lg bg-[#0c1426] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">
              Play Store Support & Privacy Email
            </label>
            <input
              type="email"
              value={supportEmail}
              onChange={(e) => setSupportEmail(e.target.value)}
              className="w-full h-10 px-3 rounded-lg bg-[#0c1426] border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
            />
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-400 mb-1">
            SHA-256 Certificate Fingerprints (One per line — add BOTH Upload Key & Google Play App Signing Key)
          </label>
          <textarea
            rows={3}
            value={fingerprintsText}
            onChange={(e) => setFingerprintsText(e.target.value)}
            placeholder="AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99"
            className="w-full p-3 rounded-lg bg-[#0c1426] border border-slate-700 text-xs font-mono text-emerald-300 focus:outline-none focus:border-emerald-400"
          />
          <p className="text-[11px] text-slate-500 mt-1">
            In Google Play Console, go to <span className="text-slate-300">Setup &rarr; App signing &rarr; App signing key certificate</span> and paste the SHA-256 fingerprint here. Once saved, Android removes the Chrome URL bar automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="text-[11px] text-slate-500">
            Last updated: <span className="font-mono text-slate-300">{config?.updatedAt?.slice(0, 19).replace('T', ' ') || '—'}</span>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="min-h-[38px] px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Save size={14} />
            <span>{saving ? 'Saving...' : 'Save & Publish Asset Links'}</span>
          </button>
        </div>
      </form>

      {/* Live assetlinks.json Preview & .aab Build Commands */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl bg-[#060b16] border border-slate-800 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold text-white flex items-center gap-1.5">
              <FileCode2 size={14} className="text-emerald-400" />
              <span>Live /.well-known/assetlinks.json Output</span>
            </div>
            <button
              type="button"
              onClick={() => copyValue('assetlinks-json', JSON.stringify(assetLinks, null, 2))}
              className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedKey === 'assetlinks-json' ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
              <span>Copy JSON</span>
            </button>
          </div>
          <pre className="p-3 rounded-lg bg-[#0c1426] border border-slate-800 text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-56">
            {JSON.stringify(assetLinks, null, 2)}
          </pre>
        </div>

        <div className="rounded-xl bg-[#060b16] border border-slate-800 p-4 space-y-3">
          <div className="text-xs font-bold text-white flex items-center gap-1.5">
            <Terminal size={14} className="text-emerald-400" />
            <span>Build Signed Play Store Release (.aab)</span>
          </div>

          <div className="space-y-2 text-[11px]">
            <div>
              <div className="flex items-center justify-between text-slate-400 mb-1">
                <span>1. Generate Upload Keystore (once)</span>
                <button
                  type="button"
                  onClick={() => copyValue('keytool', keytoolCmd)}
                  className="text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedKey === 'keytool' ? <Check size={11} /> : <Copy size={11} />}
                  <span>Copy</span>
                </button>
              </div>
              <pre className="p-2.5 rounded-lg bg-[#0c1426] border border-slate-800 font-mono text-slate-200 overflow-x-auto">
                {keytoolCmd}
              </pre>
            </div>

            <div>
              <div className="flex items-center justify-between text-slate-400 mb-1">
                <span>2. Build Signed Android App Bundle (.aab)</span>
                <button
                  type="button"
                  onClick={() => copyValue('build', buildCmd)}
                  className="text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedKey === 'build' ? <Check size={11} /> : <Copy size={11} />}
                  <span>Copy</span>
                </button>
              </div>
              <pre className="p-2.5 rounded-lg bg-[#0c1426] border border-slate-800 font-mono text-emerald-300 overflow-x-auto">
                {buildCmd}
              </pre>
            </div>

            <div>
              <div className="flex items-center justify-between text-slate-400 mb-1">
                <span>Or Custom Gradle Build / GitHub Actions Workflow</span>
                <button
                  type="button"
                  onClick={() => copyValue('gradle', gradleCmd)}
                  className="text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedKey === 'gradle' ? <Check size={11} /> : <Copy size={11} />}
                  <span>Copy</span>
                </button>
              </div>
              <pre className="p-2.5 rounded-lg bg-[#0c1426] border border-slate-800 font-mono text-slate-300 overflow-x-auto">
                {gradleCmd}
              </pre>
            </div>
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            Output bundle: <span className="font-mono text-emerald-300">android/app/build/outputs/bundle/release/app-release.aab</span>. Or trigger <span className="font-mono text-slate-200">.github/workflows/android-release.yml</span> in GitHub Actions to build in the cloud without installing Android Studio.
          </p>
        </div>
      </div>
    </div>
  );
};
