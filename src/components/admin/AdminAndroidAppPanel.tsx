import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  Globe,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  authFetch,
  getOrCreateDeviceId,
  getStoredAuthToken,
  safeJsonResponse,
} from '../../utils/authClient';
import {
  AdminAndroidApkOverview,
  AdminAndroidApkRelease,
} from '../../types/androidApk';
import {
  ConfirmDialogState,
  formatDateShort,
  formatDateTimeShort,
} from './AdminConsoleShared';

interface AdminAndroidAppPanelProps {
  onNotify: (type: 'success' | 'error', text: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}

export const AdminAndroidAppPanel: React.FC<AdminAndroidAppPanelProps> = ({
  onNotify,
  onConfirm,
}) => {
  const [overview, setOverview] = useState<AdminAndroidApkOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Upload form state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [versionName, setVersionName] = useState<string>('1.0.0');
  const [versionCode, setVersionCode] = useState<string>('1');
  const [releaseNotes, setReleaseNotes] = useState<string>('');
  const [publishNow, setPublishNow] = useState<boolean>(true);
  const [replaceOldVersions, setReplaceOldVersions] = useState<boolean>(true);
  const [uploading, setUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);

  // Official download URL state
  const [customDownloadUrl, setCustomDownloadUrl] = useState<string>('');
  const [savingUrl, setSavingUrl] = useState<boolean>(false);

  // Inline version edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editVersionName, setEditVersionName] = useState<string>('');
  const [editVersionCode, setEditVersionCode] = useState<string>('1');
  const [editReleaseNotes, setEditReleaseNotes] = useState<string>('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch(`/api/admin/android-apk?_ts=${Date.now()}`, {
        cache: 'no-store',
      });
      const data = await safeJsonResponse(res);
      if (res.ok && data?.success) {
        setOverview(data as AdminAndroidApkOverview);
        setCustomDownloadUrl(data.settings?.customDownloadUrl || '');
        if (data.publishedRelease?.versionName) {
          const nextCode = Math.max(1, Number(data.publishedRelease.versionCode || 1) + 1);
          setVersionCode(String(nextCode));
        }
      } else {
        onNotify('error', data?.error || 'Failed to load Android APK management data.');
      }
    } catch {
      onNotify('error', 'Unable to connect to server for Android App Management.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleCopyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onNotify('success', `${label} copied to clipboard.`);
    } catch {
      onNotify('error', `Could not copy ${label}.`);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith('.apk')) {
      onNotify('error', 'Please select a valid Android .apk file.');
      e.target.value = '';
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  const handleUploadApk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      onNotify('error', 'Please choose an official Android .apk file to upload.');
      return;
    }
    const cleanedVersion = versionName.trim();
    if (!/^[0-9]+(\.[0-9]+){1,3}(-[a-zA-Z0-9.-]+)?$/.test(cleanedVersion)) {
      onNotify('error', 'Enter a valid version number (for example: 1.0.0 or 2.1.4).');
      return;
    }

    const token = getStoredAuthToken();
    if (!token) {
      onNotify('error', 'Administrator session expired. Please sign in again.');
      return;
    }

    setUploading(true);
    setUploadProgress(0);

    try {
      const responseData = await new Promise<any>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/admin/android-apk/upload', true);
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        xhr.setRequestHeader('X-Device-Id', getOrCreateDeviceId());
        xhr.setRequestHeader('Content-Type', 'application/vnd.android.package-archive');
        xhr.setRequestHeader('X-APK-Filename', encodeURIComponent(selectedFile.name));
        xhr.setRequestHeader('X-APK-Version', encodeURIComponent(cleanedVersion));
        xhr.setRequestHeader(
          'X-APK-Version-Code',
          encodeURIComponent(String(Math.max(1, Number(versionCode) || 1)))
        );
        xhr.setRequestHeader('X-APK-Release-Notes', encodeURIComponent(releaseNotes.trim()));
        xhr.setRequestHeader('X-APK-Publish-Now', publishNow ? 'true' : 'false');
        xhr.setRequestHeader('X-APK-Replace-Old', replaceOldVersions ? 'true' : 'false');

        xhr.upload.onprogress = (evt) => {
          if (evt.lengthComputable && evt.total > 0) {
            setUploadProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
          }
        };

        xhr.onload = () => {
          let parsed: any = {};
          try {
            parsed = JSON.parse(xhr.responseText || '{}');
          } catch {
            parsed = {};
          }
          if (xhr.status >= 200 && xhr.status < 300 && parsed.success) {
            resolve(parsed);
          } else {
            reject(
              new Error(
                parsed.error ||
                  `APK upload failed (HTTP ${xhr.status}). Verify the APK file integrity and try again.`
              )
            );
          }
        };

        xhr.onerror = () => {
          reject(new Error('Network error during APK upload. Please try again.'));
        };

        xhr.send(selectedFile);
      });

      setOverview(responseData as AdminAndroidApkOverview);
      setSelectedFile(null);
      setReleaseNotes('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setVersionCode(String(Math.max(1, Number(versionCode) + 1)));
      onNotify(
        'success',
        publishNow
          ? `APK v${cleanedVersion} verified and published on the official Profit Bull server.`
          : `APK v${cleanedVersion} uploaded and verified (saved as unpublished draft).`
      );
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to upload Android APK.');
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const handleTogglePublish = (rel: AdminAndroidApkRelease) => {
    const nextPublish = !rel.isPublished;
    onConfirm({
      title: nextPublish ? `Publish APK v${rel.versionName}?` : `Unpublish APK v${rel.versionName}?`,
      message: nextPublish
        ? `Publishing v${rel.versionName} will verify file integrity and make it immediately available for download on the Subscriber Page and Login Page. Any previously published version will be unpublished automatically.`
        : `Unpublishing v${rel.versionName} will immediately stop APK downloads on the Subscriber Page and Login Page until another version is published.`,
      confirmLabel: nextPublish ? 'Publish Now' : 'Unpublish',
      tone: nextPublish ? 'primary' : 'warning',
      onConfirm: async () => {
        setBusyId(rel.id);
        try {
          const res = await authFetch(`/api/admin/android-apk/${encodeURIComponent(rel.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isPublished: nextPublish }),
          });
          const data = await safeJsonResponse(res);
          if (!res.ok || !data.success) {
            throw new Error(data.error || 'Failed to update publish status.');
          }
          setOverview(data as AdminAndroidApkOverview);
          onNotify(
            'success',
            nextPublish
              ? `Android APK v${rel.versionName} is now published live.`
              : `Android APK v${rel.versionName} has been unpublished.`
          );
        } catch (err: any) {
          onNotify('error', err?.message || 'Could not change publish status.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleStartEdit = (rel: AdminAndroidApkRelease) => {
    setEditingId(rel.id);
    setEditVersionName(rel.versionName);
    setEditVersionCode(String(rel.versionCode));
    setEditReleaseNotes(rel.releaseNotes || '');
  };

  const handleSaveEdit = async (rel: AdminAndroidApkRelease) => {
    setBusyId(rel.id);
    try {
      const res = await authFetch(`/api/admin/android-apk/${encodeURIComponent(rel.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          versionName: editVersionName.trim(),
          versionCode: Math.max(1, Number(editVersionCode) || 1),
          releaseNotes: editReleaseNotes.trim(),
        }),
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update APK version metadata.');
      }
      setOverview(data as AdminAndroidApkOverview);
      setEditingId(null);
      onNotify('success', `APK version updated to v${data.release?.versionName || editVersionName}.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not update APK version.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRelease = (rel: AdminAndroidApkRelease) => {
    onConfirm({
      title: `Delete APK v${rel.versionName}?`,
      message: rel.isPublished
        ? `This is the currently published APK. Deleting it will permanently remove the file from the server and disable downloads until a new APK is uploaded and published.`
        : `Permanently delete APK v${rel.versionName} (${rel.fileSizeFormatted}) from server storage?`,
      confirmLabel: 'Delete Permanently',
      tone: 'danger',
      onConfirm: async () => {
        setBusyId(rel.id);
        try {
          const res = await authFetch(`/api/admin/android-apk/${encodeURIComponent(rel.id)}`, {
            method: 'DELETE',
          });
          const data = await safeJsonResponse(res);
          if (!res.ok || !data.success) {
            throw new Error(data.error || 'Failed to delete APK.');
          }
          setOverview(data as AdminAndroidApkOverview);
          onNotify('success', `Deleted Android APK v${rel.versionName}.`);
        } catch (err: any) {
          onNotify('error', err?.message || 'Failed to delete APK.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleSaveOfficialUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingUrl(true);
    try {
      const res = await authFetch('/api/admin/android-apk/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customDownloadUrl: customDownloadUrl.trim() }),
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save official download URL.');
      }
      setOverview(data as AdminAndroidApkOverview);
      setCustomDownloadUrl(data.settings?.customDownloadUrl || '');
      onNotify('success', 'Official Profit Bull APK download URL updated.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to save download URL.');
    } finally {
      setSavingUrl(false);
    }
  };

  const published = overview?.publishedRelease || null;
  const releases = overview?.releases || [];
  const effectiveUrl = overview?.settings?.effectiveDownloadUrl || '/api/app/android/download';

  return (
    <div className="space-y-5 pb-fade-in">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-white">Android App Management</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Upload, verify, publish, and manage the official Profit Bull Android APK served on the
            Subscriber Page and Login Page.
          </p>
        </div>
        <button
          type="button"
          onClick={loadOverview}
          disabled={loading}
          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-semibold text-slate-100 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin text-orange-400' : ''} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Published Version
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-xl font-bold font-mono tabular-nums text-white">
              {published ? `v${published.versionName}` : 'Not Published'}
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-400">
            {published ? (
              <span className="text-emerald-400 font-semibold">Live on Subscriber Login Page</span>
            ) : (
              <span>Upload &amp; publish an APK below</span>
            )}
          </div>
        </div>

        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            APK File Size
          </div>
          <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-white">
            {published ? published.fileSizeFormatted : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            {published ? `Released ${formatDateShort(published.releaseDate)}` : 'No active file'}
          </div>
        </div>

        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Total Downloads
          </div>
          <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-white">
            {releases.reduce((acc, r) => acc + (r.downloadCount || 0), 0).toLocaleString('en-IN')}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            {published ? `${published.downloadCount} on current version` : 'Direct HTTPS server'}
          </div>
        </div>

        <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Integrity Status
          </div>
          <div className="mt-1.5 text-base font-bold text-white flex items-center gap-1.5">
            <ShieldCheck
              size={18}
              className={published?.integrityVerified ? 'text-emerald-400' : 'text-slate-500'}
            />
            <span>{published?.integrityVerified ? 'SHA-256 Verified' : 'Awaiting APK'}</span>
          </div>
          <div className="mt-1 text-[11px] font-mono text-slate-400 truncate">
            {published ? `${published.sha256Checksum.slice(0, 18)}...` : 'Official server only'}
          </div>
        </div>
      </div>

      {/* Main 2-Column Grid: Upload Form + Official Download URL Settings */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Upload New APK Card */}
        <div className="lg:col-span-7 bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 bg-[#0F182B]/70 border-b border-slate-800/90 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Upload size={16} className="text-orange-400" />
              <h3 className="text-sm font-bold text-white">Upload New Android APK</h3>
            </div>
            <span className="text-[11px] font-medium text-slate-400">Max 150 MB · .apk only</span>
          </div>

          <form onSubmit={handleUploadApk} className="p-5 space-y-4">
            {/* APK File Picker */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Android APK Package (.apk)
              </label>
              <div className="rounded-xl border border-dashed border-slate-700 bg-[#070D19] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  {selectedFile ? (
                    <>
                      <div className="text-xs font-bold text-white truncate">
                        {selectedFile.name}
                      </div>
                      <div className="text-[11px] text-emerald-400 font-mono tabular-nums mt-0.5">
                        {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB ready for integrity check
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="text-xs font-semibold text-slate-200">
                        Select signed Profit Bull .apk file
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        ZIP structure, AndroidManifest.xml, and SHA-256 hash are verified before
                        publishing.
                      </div>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".apk,application/vnd.android.package-archive"
                    onChange={handleFileChange}
                    className="hidden"
                    id="admin-apk-file-input"
                  />
                  <label
                    htmlFor="admin-apk-file-input"
                    className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-semibold text-slate-100 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Smartphone size={14} className="text-orange-400" />
                    <span>{selectedFile ? 'Change File' : 'Choose APK'}</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Version Name & Code */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label
                  htmlFor="apk-version-name"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  APK Version Number
                </label>
                <input
                  id="apk-version-name"
                  type="text"
                  value={versionName}
                  onChange={(e) => setVersionName(e.target.value)}
                  placeholder="e.g. 1.0.0"
                  required
                  className="w-full min-h-[40px] px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                />
              </div>

              <div>
                <label
                  htmlFor="apk-version-code"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  Version Code (Integer)
                </label>
                <input
                  id="apk-version-code"
                  type="number"
                  min={1}
                  value={versionCode}
                  onChange={(e) => setVersionCode(e.target.value)}
                  className="w-full min-h-[40px] px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white focus:outline-none focus:border-orange-500"
                />
              </div>
            </div>

            {/* Optional Release Notes */}
            <div>
              <label
                htmlFor="apk-release-notes"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                Release Notes (Optional)
              </label>
              <input
                id="apk-release-notes"
                type="text"
                maxLength={300}
                value={releaseNotes}
                onChange={(e) => setReleaseNotes(e.target.value)}
                placeholder="Summary of improvements in this release"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
              />
            </div>

            {/* Publish & Replace Options */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={publishNow}
                  onChange={(e) => setPublishNow(e.target.checked)}
                  className="w-4 h-4 rounded accent-orange-500 cursor-pointer"
                />
                <span>Publish immediately after validation</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={replaceOldVersions}
                  onChange={(e) => setReplaceOldVersions(e.target.checked)}
                  className="w-4 h-4 rounded accent-emerald-500 cursor-pointer"
                />
                <span>Replace old APK versions</span>
              </label>
            </div>

            {/* Upload Progress Bar */}
            {uploading && (
              <div className="space-y-1">
                <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden border border-slate-700">
                  <div
                    className="h-full bg-orange-500 transition-all duration-150"
                    style={{ width: `${Math.max(5, uploadProgress)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                  <span>Uploading &amp; verifying APK integrity...</span>
                  <span>{uploadProgress}%</span>
                </div>
              </div>
            )}

            <div className="pt-1 flex items-center justify-end">
              <button
                type="submit"
                disabled={uploading || !selectedFile}
                className="min-h-[40px] px-5 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
              >
                {uploading ? (
                  <>
                    <RefreshCw size={14} className="animate-spin" />
                    <span>Uploading ({uploadProgress}%)...</span>
                  </>
                ) : (
                  <>
                    <Upload size={14} />
                    <span>{publishNow ? 'Upload & Publish APK' : 'Upload APK Draft'}</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>

        {/* Official Download URL & Current Live Release Controls */}
        <div className="lg:col-span-5 space-y-5">
          {/* Official Download URL Card */}
          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 bg-[#0F182B]/70 border-b border-slate-800/90 flex items-center gap-2">
              <Globe size={16} className="text-emerald-400" />
              <h3 className="text-sm font-bold text-white">Official Download URL</h3>
            </div>

            <form onSubmit={handleSaveOfficialUrl} className="p-5 space-y-3.5">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                  Active Public HTTPS Download Endpoint
                </div>
                <div className="flex items-center gap-2 rounded-lg bg-[#070D19] border border-slate-800 px-3 py-2">
                  <span className="text-xs font-mono text-emerald-400 truncate flex-1">
                    {effectiveUrl}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyText(effectiveUrl, 'Official APK URL')}
                    className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0 transition-colors"
                    aria-label="Copy official download URL"
                  >
                    <Copy size={13} />
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="official-download-url-input"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  Custom Official Server URL (Optional)
                </label>
                <input
                  id="official-download-url-input"
                  type="text"
                  value={customDownloadUrl}
                  onChange={(e) => setCustomDownloadUrl(e.target.value)}
                  placeholder="Leave blank to use default official server URL"
                  className="w-full min-h-[38px] px-3 rounded-lg border border-slate-700 bg-[#070D19] text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                />
                <p className="mt-1.5 text-[11px] text-slate-400 leading-relaxed">
                  Security rule: Must use HTTPS on the official Profit Bull server domain
                  (<code className="font-mono text-slate-300">/api/app/android/download</code> or{' '}
                  <code className="font-mono text-slate-300">/downloads/profit-bull-latest.apk</code>). External
                  hosts are blocked.
                </p>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                {published ? (
                  <a
                    href="/api/app/android/download"
                    download
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-xs font-semibold text-slate-100 inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Download size={13} className="text-emerald-400" />
                    <span>Test Download</span>
                  </a>
                ) : (
                  <span className="text-[11px] text-slate-500">No published APK to test</span>
                )}

                <button
                  type="submit"
                  disabled={savingUrl}
                  className="min-h-[36px] px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 transition-colors"
                >
                  {savingUrl ? 'Saving...' : 'Save URL'}
                </button>
              </div>
            </form>
          </div>

          {/* Current Published Release Quick Control */}
          {published && (
            <div className="bg-[#0B1221] border border-emerald-500/30 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CheckCircle2 size={16} className="text-emerald-400" />
                  <h3 className="text-sm font-bold text-white">
                    Live Published APK · v{published.versionName}
                  </h3>
                </div>
                <button
                  type="button"
                  disabled={busyId === published.id}
                  onClick={() => handleTogglePublish(published)}
                  className="px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-semibold cursor-pointer disabled:opacity-50 transition-colors"
                >
                  Unpublish
                </button>
              </div>
              <div className="text-xs text-slate-400 space-y-1">
                <div>
                  <span className="text-slate-500">File:</span>{' '}
                  <span className="font-mono font-semibold text-slate-200">{published.fileName}</span>{' '}
                  ({published.fileSizeFormatted})
                </div>
                <div>
                  <span className="text-slate-500">Published:</span>{' '}
                  <span className="text-slate-300">
                    {formatDateTimeShort(published.publishedAt || published.releaseDate)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500">SHA-256:</span>
                  <span className="font-mono text-[11px] text-slate-300 truncate">
                    {published.sha256Checksum}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyText(published.sha256Checksum, 'SHA-256 checksum')}
                    className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0 transition-colors"
                    aria-label="Copy SHA-256 checksum"
                  >
                    <Copy size={12} />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Uploaded APK Versions Table */}
      <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 bg-[#0F182B]/70 border-b border-slate-800/90 flex items-center justify-between">
          <h3 className="text-sm font-bold text-white">
            Uploaded APK Versions ({releases.length})
          </h3>
          <span className="text-[11px] text-slate-400">
            Only the published version is served to subscribers
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="bg-[#0F182B]/50 border-b border-slate-800/90 text-slate-400 font-semibold">
                <th className="py-2.5 px-4">Version</th>
                <th className="py-2.5 px-4">File &amp; Size</th>
                <th className="py-2.5 px-4">Release Date</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Downloads</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {releases.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-4 text-center text-slate-400">
                    No Android APK files uploaded yet. Upload your official signed Profit Bull .apk
                    above to enable downloads on the Subscriber Login Page.
                  </td>
                </tr>
              ) : (
                releases.map((rel) => {
                  const isEditing = editingId === rel.id;
                  const isBusy = busyId === rel.id;
                  return (
                    <tr key={rel.id} className="hover:bg-[#0F182B]/60 transition-colors">
                      <td className="py-3 px-4 align-top">
                        {isEditing ? (
                          <div className="space-y-1.5 max-w-[160px]">
                            <input
                              type="text"
                              value={editVersionName}
                              onChange={(e) => setEditVersionName(e.target.value)}
                              className="w-full px-2 py-1 rounded border border-slate-700 bg-[#070D19] text-white font-mono text-xs"
                              placeholder="1.0.0"
                            />
                            <input
                              type="number"
                              min={1}
                              value={editVersionCode}
                              onChange={(e) => setEditVersionCode(e.target.value)}
                              className="w-full px-2 py-1 rounded border border-slate-700 bg-[#070D19] text-white font-mono text-[11px]"
                              placeholder="Code"
                            />
                          </div>
                        ) : (
                          <div>
                            <div className="font-mono font-bold text-white">
                              v{rel.versionName}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              Code {rel.versionCode}
                            </div>
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 align-top">
                        <div className="font-mono text-slate-200">{rel.fileName}</div>
                        <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                          {rel.fileSizeFormatted} · SHA256 {rel.sha256Checksum.slice(0, 10)}
                        </div>
                        {isEditing ? (
                          <input
                            type="text"
                            value={editReleaseNotes}
                            onChange={(e) => setEditReleaseNotes(e.target.value)}
                            placeholder="Release notes"
                            className="mt-1.5 w-full px-2 py-1 rounded border border-slate-700 bg-[#070D19] text-white text-xs"
                          />
                        ) : (
                          rel.releaseNotes && (
                            <div className="text-[11px] text-slate-400 mt-0.5 max-w-xs truncate">
                              {rel.releaseNotes}
                            </div>
                          )
                        )}
                      </td>

                      <td className="py-3 px-4 align-top text-slate-300 whitespace-nowrap">
                        {formatDateShort(rel.releaseDate)}
                      </td>

                      <td className="py-3 px-4 align-top whitespace-nowrap">
                        {rel.isPublished ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
                            <CheckCircle2 size={13} />
                            <span>Published</span>
                          </span>
                        ) : (
                          <span className="text-xs font-medium text-slate-400">Unpublished</span>
                        )}
                      </td>

                      <td className="py-3 px-4 align-top text-right font-mono tabular-nums font-semibold text-slate-200">
                        {rel.downloadCount.toLocaleString('en-IN')}
                      </td>

                      <td className="py-3 px-4 align-top text-right whitespace-nowrap">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleSaveEdit(rel)}
                              className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer disabled:opacity-50"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setEditingId(null)}
                              className="p-1 rounded-md border border-slate-700 hover:bg-slate-800 text-slate-300 cursor-pointer"
                              aria-label="Cancel editing"
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleTogglePublish(rel)}
                              className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer disabled:opacity-50 transition-colors ${
                                rel.isPublished
                                  ? 'border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300'
                                  : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                              }`}
                            >
                              {rel.isPublished ? 'Unpublish' : 'Publish'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleStartEdit(rel)}
                              className="p-1.5 rounded-md border border-slate-700 bg-[#0F182B] hover:bg-slate-800 text-slate-300 cursor-pointer transition-colors"
                              aria-label={`Edit version ${rel.versionName}`}
                              title="Edit Version"
                            >
                              <Edit3 size={13} />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDeleteRelease(rel)}
                              className="p-1.5 rounded-md border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 cursor-pointer transition-colors"
                              aria-label={`Delete version ${rel.versionName}`}
                              title="Delete APK"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
