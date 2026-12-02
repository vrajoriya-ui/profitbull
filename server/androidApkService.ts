import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getDb } from './db.ts';
import { androidReleaseService } from './androidReleaseService.ts';

export interface AndroidApkReleaseRecord {
  id: string;
  versionName: string;
  versionCode: number;
  fileName: string;
  fileSizeBytes: number;
  fileSizeFormatted: string;
  sha256Checksum: string;
  releaseNotes: string;
  isPublished: boolean;
  integrityVerified: boolean;
  releaseDate: string;
  publishedAt: string | null;
  uploadedBy: string;
  downloadCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AndroidApkSettingsRecord {
  officialDownloadPath: string;
  customDownloadUrl: string;
  effectiveDownloadUrl: string;
  httpsEnforced: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface PublicAndroidApkSummary {
  available: boolean;
  appName: string;
  packageName: string;
  versionName: string | null;
  versionCode: number | null;
  fileName: string | null;
  fileSizeBytes: number | null;
  fileSizeFormatted: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
  sha256Checksum: string | null;
  downloadUrl: string | null;
  officialDownloadUrl: string;
  httpsEnforced: boolean;
}

const APK_STORAGE_DIR = path.resolve(process.cwd(), 'data', 'apk-releases');
const OFFICIAL_DOWNLOAD_PATH = '/api/app/android/download';
const MIN_APK_BYTES = 1024; // 1 KB minimum for a valid APK archive
const MAX_APK_BYTES = 150 * 1024 * 1024; // 150 MB safety cap
const VERSION_NAME_REGEX = /^[0-9]+(\.[0-9]+){1,3}(-[a-zA-Z0-9.-]+)?$/;

function ensureStorageDir(): void {
  if (!fs.existsSync(APK_STORAGE_DIR)) {
    fs.mkdirSync(APK_STORAGE_DIR, { recursive: true, mode: 0o750 });
  }
}

export function formatFileSize(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function sanitizeDownloadFileName(versionName: string): string {
  const safeVersion = String(versionName || 'latest')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  return `ProfitBull-v${safeVersion}.apk`;
}

function resolveSafeStoredFilePath(storedFileName: string): string {
  const baseName = path.basename(String(storedFileName || ''));
  if (!baseName || baseName !== storedFileName || !baseName.endsWith('.apk')) {
    throw Object.assign(new Error('Invalid APK file path reference.'), { statusCode: 400 });
  }
  const fullPath = path.resolve(APK_STORAGE_DIR, baseName);
  const rel = path.relative(APK_STORAGE_DIR, fullPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw Object.assign(new Error('Blocked unsafe APK path access.'), { statusCode: 400 });
  }
  return fullPath;
}

/**
 * Validates binary APK integrity without spawning external processes:
 * 1. Enforces .apk extension & file size limits.
 * 2. Verifies ZIP Local File Header magic bytes (PK\x03\x04).
 * 3. Locates and parses the ZIP End of Central Directory (PK\x05\x06) and Central Directory entries.
 * 4. Confirms presence of AndroidManifest.xml and blocks path-traversal ZIP entries.
 * 5. Computes SHA-256 integrity hash.
 */
export function validateApkBuffer(
  buffer: Buffer,
  originalFileName: string
): { sha256Checksum: string; entryCount: number; hasSignatureMeta: boolean } {
  const cleanName = String(originalFileName || '').trim();
  if (!cleanName.toLowerCase().endsWith('.apk')) {
    throw Object.assign(new Error('Invalid file type. Only official .apk files are permitted.'), {
      statusCode: 400,
    });
  }

  if (!Buffer.isBuffer(buffer) || buffer.length < MIN_APK_BYTES) {
    throw Object.assign(
      new Error('Uploaded APK file is empty or corrupted. Please upload a valid Android APK.'),
      { statusCode: 400 }
    );
  }

  if (buffer.length > MAX_APK_BYTES) {
    throw Object.assign(
      new Error(`APK file exceeds maximum allowed size (${formatFileSize(MAX_APK_BYTES)}).`),
      { statusCode: 413 }
    );
  }

  // ZIP local file header signature: 0x04034b50 ("PK\x03\x04")
  if (buffer.readUInt32LE(0) !== 0x04034b50) {
    throw Object.assign(
      new Error('APK integrity check failed: file is not a valid Android APK package.'),
      { statusCode: 400 }
    );
  }

  // Locate ZIP End of Central Directory (EOCD) signature 0x06054b50 within last 65557 bytes
  const searchStart = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= searchStart; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw Object.assign(
      new Error('APK integrity check failed: incomplete or corrupted APK archive structure.'),
      { statusCode: 400 }
    );
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    totalEntries < 1 ||
    centralDirOffset + centralDirSize > eocdOffset ||
    centralDirOffset + centralDirSize > buffer.length
  ) {
    throw Object.assign(
      new Error('APK integrity check failed: central directory bounds are invalid.'),
      { statusCode: 400 }
    );
  }

  let cursor = centralDirOffset;
  let parsedEntries = 0;
  let hasAndroidManifest = false;
  let hasSignatureMeta = false;

  while (parsedEntries < totalEntries && cursor + 46 <= centralDirOffset + centralDirSize) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw Object.assign(
        new Error('APK integrity check failed: malformed ZIP central directory entry.'),
        { statusCode: 400 }
      );
    }

    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);

    const entryEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (entryEnd > centralDirOffset + centralDirSize) {
      throw Object.assign(
        new Error('APK integrity check failed: truncated central directory entry.'),
        { statusCode: 400 }
      );
    }

    const entryName = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    if (entryName.includes('..') || entryName.startsWith('/') || entryName.startsWith('\\')) {
      throw Object.assign(
        new Error('APK security validation failed: archive contains unsafe file paths.'),
        { statusCode: 400 }
      );
    }

    if (entryName === 'AndroidManifest.xml') {
      hasAndroidManifest = true;
    }
    if (entryName.startsWith('META-INF/') && (entryName.endsWith('.RSA') || entryName.endsWith('.DSA') || entryName.endsWith('.EC') || entryName.endsWith('.SF') || entryName === 'META-INF/MANIFEST.MF')) {
      hasSignatureMeta = true;
    }

    cursor = entryEnd;
    parsedEntries += 1;
  }

  if (!hasAndroidManifest) {
    throw Object.assign(
      new Error('APK integrity check failed: AndroidManifest.xml is missing from the package.'),
      { statusCode: 400 }
    );
  }

  const sha256Checksum = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    sha256Checksum,
    entryCount: parsedEntries,
    hasSignatureMeta,
  };
}

function normalizeHost(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(withProto).host.toLowerCase();
  } catch {
    return trimmed.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim().toLowerCase();
  }
}

function getAllowedOfficialHosts(requestHost?: string): Set<string> {
  const hosts = new Set<string>();
  const config = androidReleaseService.getConfig(requestHost);
  if (config.hostDomain) hosts.add(normalizeHost(config.hostDomain));
  if (requestHost) hosts.add(normalizeHost(requestHost));
  if (process.env.APP_URL) hosts.add(normalizeHost(process.env.APP_URL));
  if (process.env.ANDROID_APP_HOST) hosts.add(normalizeHost(process.env.ANDROID_APP_HOST));
  return hosts;
}

function validateOfficialDownloadUrl(rawUrl: string, requestHost?: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';

  // Allow relative official Profit Bull server paths
  if (trimmed.startsWith('/')) {
    if (trimmed === OFFICIAL_DOWNLOAD_PATH || trimmed === '/downloads/profit-bull-latest.apk') {
      return trimmed;
    }
    throw Object.assign(
      new Error(
        `Official download path must be "${OFFICIAL_DOWNLOAD_PATH}" or "/downloads/profit-bull-latest.apk".`
      ),
      { statusCode: 400 }
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw Object.assign(new Error('Official Download URL must be a valid HTTPS URL.'), {
      statusCode: 400,
    });
  }

  if (parsed.protocol !== 'https:') {
    throw Object.assign(
      new Error('Security policy requires HTTPS for the official Profit Bull APK download URL.'),
      { statusCode: 400 }
    );
  }

  const allowedHosts = getAllowedOfficialHosts(requestHost);
  const targetHost = parsed.host.toLowerCase();
  if (!allowedHosts.has(targetHost)) {
    throw Object.assign(
      new Error(
        `APK downloads are restricted to the official Profit Bull server host (${Array.from(allowedHosts).filter(Boolean).join(', ')}). External URLs are blocked.`
      ),
      { statusCode: 400 }
    );
  }

  if (
    parsed.pathname !== OFFICIAL_DOWNLOAD_PATH &&
    parsed.pathname !== '/downloads/profit-bull-latest.apk'
  ) {
    throw Object.assign(
      new Error(
        `Official server download URL must point to "${OFFICIAL_DOWNLOAD_PATH}" or "/downloads/profit-bull-latest.apk".`
      ),
      { statusCode: 400 }
    );
  }

  return `${parsed.origin}${parsed.pathname}`;
}

function buildOfficialServerUrl(requestHost?: string, customDownloadUrl?: string): {
  effectiveUrl: string;
  httpsEnforced: boolean;
} {
  const config = androidReleaseService.getConfig(requestHost);
  const rawHost = normalizeHost(requestHost || '') || normalizeHost(config.hostDomain || '');
  const isLocal = rawHost.startsWith('localhost') || rawHost.startsWith('127.0.0.1');
  const protocol = isLocal ? 'http' : 'https';

  if (customDownloadUrl && customDownloadUrl.trim()) {
    const cleanCustom = customDownloadUrl.trim();
    if (cleanCustom.startsWith('https://')) {
      return { effectiveUrl: cleanCustom, httpsEnforced: true };
    }
    if (cleanCustom.startsWith('/') && rawHost) {
      return {
        effectiveUrl: `${protocol}://${rawHost}${cleanCustom}`,
        httpsEnforced: !isLocal,
      };
    }
  }

  if (rawHost) {
    return {
      effectiveUrl: `${protocol}://${rawHost}${OFFICIAL_DOWNLOAD_PATH}`,
      httpsEnforced: !isLocal,
    };
  }

  return {
    effectiveUrl: OFFICIAL_DOWNLOAD_PATH,
    httpsEnforced: true,
  };
}

function ensureSettingsRow(): void {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM Android_Apk_Settings WHERE id = 1').get() as
    | { id: number }
    | undefined;
  if (existing) return;

  db.prepare(
    `INSERT INTO Android_Apk_Settings (id, official_download_path, custom_download_url, updated_at, updated_by)
     VALUES (1, ?, '', ?, 'SYSTEM')`
  ).run(OFFICIAL_DOWNLOAD_PATH, new Date().toISOString());
}

function mapReleaseRow(row: Record<string, unknown>): AndroidApkReleaseRecord {
  const bytes = Number(row.file_size_bytes || 0);
  return {
    id: String(row.id),
    versionName: String(row.version_name),
    versionCode: Math.max(1, Number(row.version_code) || 1),
    fileName: String(row.file_name),
    fileSizeBytes: bytes,
    fileSizeFormatted: formatFileSize(bytes),
    sha256Checksum: String(row.sha256_checksum),
    releaseNotes: String(row.release_notes || ''),
    isPublished: Number(row.is_published) === 1,
    integrityVerified: Number(row.integrity_verified) === 1,
    releaseDate: String(row.release_date),
    publishedAt: row.published_at ? String(row.published_at) : null,
    uploadedBy: String(row.uploaded_by || 'ADMIN'),
    downloadCount: Number(row.download_count || 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export const androidApkService = {
  getSettings(requestHost?: string): AndroidApkSettingsRecord {
    ensureSettingsRow();
    const db = getDb();
    const row = db
      .prepare(
        `SELECT official_download_path, custom_download_url, updated_at, updated_by
         FROM Android_Apk_Settings WHERE id = 1`
      )
      .get() as Record<string, unknown>;

    const customDownloadUrl = String(row.custom_download_url || '');
    const { effectiveUrl, httpsEnforced } = buildOfficialServerUrl(requestHost, customDownloadUrl);

    return {
      officialDownloadPath: String(row.official_download_path || OFFICIAL_DOWNLOAD_PATH),
      customDownloadUrl,
      effectiveDownloadUrl: effectiveUrl,
      httpsEnforced,
      updatedAt: String(row.updated_at || new Date().toISOString()),
      updatedBy: String(row.updated_by || 'SYSTEM'),
    };
  },

  updateSettings(
    input: { customDownloadUrl?: string },
    actorEmail: string,
    requestHost?: string
  ): AndroidApkSettingsRecord {
    ensureSettingsRow();
    const validatedUrl = validateOfficialDownloadUrl(
      String(input.customDownloadUrl || ''),
      requestHost
    );
    const now = new Date().toISOString();
    const db = getDb();
    db.prepare(
      `UPDATE Android_Apk_Settings
       SET custom_download_url = ?, updated_at = ?, updated_by = ?
       WHERE id = 1`
    ).run(validatedUrl, now, actorEmail || 'ADMIN');

    return this.getSettings(requestHost);
  },

  listReleases(): AndroidApkReleaseRecord[] {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM Android_Apk_Releases
         ORDER BY is_published DESC, datetime(created_at) DESC`
      )
      .all() as Record<string, unknown>[];
    return rows.map(mapReleaseRow);
  },

  getPublishedRelease(): (AndroidApkReleaseRecord & { storedFileName: string }) | null {
    const db = getDb();
    const row = db
      .prepare(
        `SELECT * FROM Android_Apk_Releases
         WHERE is_published = 1 AND integrity_verified = 1
         ORDER BY datetime(published_at) DESC, datetime(created_at) DESC
         LIMIT 1`
      )
      .get() as Record<string, unknown> | undefined;

    if (!row) return null;
    const storedFileName = String(row.stored_file_name || '');
    try {
      const filePath = resolveSafeStoredFilePath(storedFileName);
      if (!fs.existsSync(filePath)) {
        return null;
      }
      return {
        ...mapReleaseRow(row),
        storedFileName,
      };
    } catch {
      return null;
    }
  },

  getPublicLatest(requestHost?: string): PublicAndroidApkSummary {
    const config = androidReleaseService.getConfig(requestHost);
    const settings = this.getSettings(requestHost);
    const published = this.getPublishedRelease();

    if (!published) {
      return {
        available: false,
        appName: config.appName || 'Profit Bull',
        packageName: config.packageName || 'com.profitbull.app',
        versionName: null,
        versionCode: null,
        fileName: null,
        fileSizeBytes: null,
        fileSizeFormatted: null,
        releaseDate: null,
        releaseNotes: null,
        sha256Checksum: null,
        downloadUrl: null,
        officialDownloadUrl: settings.effectiveDownloadUrl,
        httpsEnforced: settings.httpsEnforced,
      };
    }

    let resolvedDownloadPath = OFFICIAL_DOWNLOAD_PATH;
    if (settings.customDownloadUrl) {
      try {
        const parsed = settings.customDownloadUrl.startsWith('/')
          ? new URL(`https://local.invalid${settings.customDownloadUrl}`)
          : new URL(settings.customDownloadUrl);
        if (
          parsed.pathname === OFFICIAL_DOWNLOAD_PATH ||
          parsed.pathname === '/downloads/profit-bull-latest.apk'
        ) {
          resolvedDownloadPath = parsed.pathname;
        }
      } catch {
        resolvedDownloadPath = OFFICIAL_DOWNLOAD_PATH;
      }
    }

    return {
      available: true,
      appName: config.appName || 'Profit Bull',
      packageName: config.packageName || 'com.profitbull.app',
      versionName: published.versionName,
      versionCode: published.versionCode,
      fileName: sanitizeDownloadFileName(published.versionName),
      fileSizeBytes: published.fileSizeBytes,
      fileSizeFormatted: published.fileSizeFormatted,
      releaseDate: published.releaseDate,
      releaseNotes: published.releaseNotes,
      sha256Checksum: published.sha256Checksum,
      downloadUrl: resolvedDownloadPath,
      officialDownloadUrl: settings.effectiveDownloadUrl,
      httpsEnforced: settings.httpsEnforced,
    };
  },

  getAdminOverview(requestHost?: string): {
    publishedRelease: AndroidApkReleaseRecord | null;
    releases: AndroidApkReleaseRecord[];
    settings: AndroidApkSettingsRecord;
    appName: string;
    packageName: string;
  } {
    const config = androidReleaseService.getConfig(requestHost);
    const releases = this.listReleases();
    const publishedRelease = releases.find((r) => r.isPublished) || null;
    const settings = this.getSettings(requestHost);
    return {
      publishedRelease,
      releases,
      settings,
      appName: config.appName,
      packageName: config.packageName,
    };
  },

  uploadNewApk(params: {
    buffer: Buffer;
    originalFileName: string;
    versionName: string;
    versionCode?: number;
    releaseNotes?: string;
    publishNow?: boolean;
    replaceOldVersions?: boolean;
    actorEmail: string;
  }): AndroidApkReleaseRecord {
    const cleanVersion = String(params.versionName || '').trim();
    if (!VERSION_NAME_REGEX.test(cleanVersion)) {
      throw Object.assign(
        new Error('Invalid APK version number. Use semantic format such as 1.0.0 or 2.1.4.'),
        { statusCode: 400 }
      );
    }

    const versionCode =
      params.versionCode !== undefined && Number.isFinite(Number(params.versionCode))
        ? Math.max(1, Math.min(2100000000, Math.floor(Number(params.versionCode))))
        : 1;

    const releaseNotes = String(params.releaseNotes || '').trim().slice(0, 600);
    const validation = validateApkBuffer(params.buffer, params.originalFileName);

    ensureStorageDir();
    const id = `apk_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const storedFileName = `${id}.apk`;
    const filePath = resolveSafeStoredFilePath(storedFileName);

    fs.writeFileSync(filePath, params.buffer, { mode: 0o640 });

    const nowIso = new Date().toISOString();
    const db = getDb();
    const publishFlag = params.publishNow ? 1 : 0;

    try {
      if (params.replaceOldVersions) {
        const oldRows = db
          .prepare('SELECT id, stored_file_name FROM Android_Apk_Releases')
          .all() as Array<{ id: string; stored_file_name: string }>;
        for (const old of oldRows) {
          try {
            const oldPath = resolveSafeStoredFilePath(old.stored_file_name);
            if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
          } catch {
            // Best-effort cleanup of replaced files
          }
        }
        db.prepare('DELETE FROM Android_Apk_Releases').run();
      } else if (publishFlag === 1) {
        db.prepare(
          'UPDATE Android_Apk_Releases SET is_published = 0, updated_at = ? WHERE is_published = 1'
        ).run(nowIso);
      }

      db.prepare(
        `INSERT INTO Android_Apk_Releases (
          id, version_name, version_code, file_name, stored_file_name,
          file_size_bytes, sha256_checksum, release_notes, is_published,
          integrity_verified, release_date, published_at, uploaded_by,
          download_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 0, ?, ?)`
      ).run(
        id,
        cleanVersion,
        versionCode,
        sanitizeDownloadFileName(cleanVersion),
        storedFileName,
        params.buffer.length,
        validation.sha256Checksum,
        releaseNotes,
        publishFlag,
        nowIso,
        publishFlag === 1 ? nowIso : null,
        params.actorEmail || 'ADMIN',
        nowIso,
        nowIso
      );

      // Keep Android_Release_Config version metadata in sync when published
      if (publishFlag === 1) {
        try {
          androidReleaseService.updateConfig(
            { versionName: cleanVersion, versionCode },
            params.actorEmail || 'ADMIN'
          );
        } catch {
          // Non-fatal metadata sync
        }
      }

      const row = db
        .prepare('SELECT * FROM Android_Apk_Releases WHERE id = ?')
        .get(id) as Record<string, unknown>;
      return mapReleaseRow(row);
    } catch (err) {
      // Remove orphaned file if DB insert fails
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {
        // Ignore cleanup errors
      }
      throw err;
    }
  },

  updateRelease(
    id: string,
    input: {
      versionName?: string;
      versionCode?: number;
      releaseNotes?: string;
      isPublished?: boolean;
    },
    actorEmail: string
  ): AndroidApkReleaseRecord {
    const db = getDb();
    const existing = db
      .prepare('SELECT * FROM Android_Apk_Releases WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;

    if (!existing) {
      throw Object.assign(new Error('Android APK release not found.'), { statusCode: 404 });
    }

    const nextVersionName =
      input.versionName !== undefined
        ? String(input.versionName).trim()
        : String(existing.version_name);
    if (!VERSION_NAME_REGEX.test(nextVersionName)) {
      throw Object.assign(
        new Error('Invalid APK version number. Use semantic format such as 1.0.0 or 2.1.4.'),
        { statusCode: 400 }
      );
    }

    const nextVersionCode =
      input.versionCode !== undefined
        ? Math.max(1, Math.min(2100000000, Math.floor(Number(input.versionCode))))
        : Math.max(1, Number(existing.version_code) || 1);

    const nextReleaseNotes =
      input.releaseNotes !== undefined
        ? String(input.releaseNotes).trim().slice(0, 600)
        : String(existing.release_notes || '');

    const nextPublished =
      input.isPublished !== undefined
        ? Boolean(input.isPublished)
        : Number(existing.is_published) === 1;

    // Re-verify binary file integrity on disk before allowing publish
    if (nextPublished) {
      const filePath = resolveSafeStoredFilePath(String(existing.stored_file_name));
      if (!fs.existsSync(filePath)) {
        throw Object.assign(
          new Error('Cannot publish: APK file is missing from server storage. Please re-upload.'),
          { statusCode: 400 }
        );
      }
      const diskBuf = fs.readFileSync(filePath);
      const diskSha = crypto.createHash('sha256').update(diskBuf).digest('hex');
      if (diskSha !== String(existing.sha256_checksum)) {
        throw Object.assign(
          new Error('Cannot publish: APK SHA-256 integrity verification failed. Please re-upload.'),
          { statusCode: 400 }
        );
      }
    }

    const nowIso = new Date().toISOString();
    if (nextPublished) {
      db.prepare(
        'UPDATE Android_Apk_Releases SET is_published = 0, updated_at = ? WHERE id != ? AND is_published = 1'
      ).run(nowIso, id);
    }

    db.prepare(
      `UPDATE Android_Apk_Releases
       SET version_name = ?,
           version_code = ?,
           file_name = ?,
           release_notes = ?,
           is_published = ?,
           published_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      nextVersionName,
      nextVersionCode,
      sanitizeDownloadFileName(nextVersionName),
      nextReleaseNotes,
      nextPublished ? 1 : 0,
      nextPublished ? (existing.published_at ? String(existing.published_at) : nowIso) : null,
      nowIso,
      id
    );

    if (nextPublished) {
      try {
        androidReleaseService.updateConfig(
          { versionName: nextVersionName, versionCode: nextVersionCode },
          actorEmail || 'ADMIN'
        );
      } catch {
        // Non-fatal sync
      }
    }

    const updated = db
      .prepare('SELECT * FROM Android_Apk_Releases WHERE id = ?')
      .get(id) as Record<string, unknown>;
    return mapReleaseRow(updated);
  },

  deleteRelease(id: string): { deletedId: string; versionName: string } {
    const db = getDb();
    const existing = db
      .prepare('SELECT id, version_name, stored_file_name FROM Android_Apk_Releases WHERE id = ?')
      .get(id) as { id: string; version_name: string; stored_file_name: string } | undefined;

    if (!existing) {
      throw Object.assign(new Error('Android APK release not found.'), { statusCode: 404 });
    }

    try {
      const filePath = resolveSafeStoredFilePath(existing.stored_file_name);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Best-effort file cleanup
    }

    db.prepare('DELETE FROM Android_Apk_Releases WHERE id = ?').run(id);
    return { deletedId: existing.id, versionName: existing.version_name };
  },

  preparePublishedApkDownload(options?: { incrementDownloadCount?: boolean }): {
    filePath: string;
    downloadFileName: string;
    fileSizeBytes: number;
    versionName: string;
    sha256Checksum: string;
  } {
    const published = this.getPublishedRelease();
    if (!published) {
      throw Object.assign(
        new Error('No published Profit Bull Android APK is currently available for download.'),
        { statusCode: 404 }
      );
    }

    const filePath = resolveSafeStoredFilePath(published.storedFileName);
    if (!fs.existsSync(filePath)) {
      throw Object.assign(
        new Error('Published Android APK file is temporarily unavailable on the server.'),
        { statusCode: 404 }
      );
    }

    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < MIN_APK_BYTES) {
      throw Object.assign(
        new Error('Published Android APK file is invalid or incomplete on the server.'),
        { statusCode: 500 }
      );
    }

    // Verify SHA-256 integrity (cached per file path + size + mtimeMs so concurrent/mobile downloads never block)
    const cacheKey = `${filePath}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
    const cachedHash = verifiedApkHashCache.get(cacheKey);
    let liveHash = cachedHash;
    if (!liveHash) {
      const fileBuffer = fs.readFileSync(filePath);
      liveHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
      if (liveHash === published.sha256Checksum) {
        verifiedApkHashCache.clear();
        verifiedApkHashCache.set(cacheKey, liveHash);
      }
    }

    if (liveHash !== published.sha256Checksum) {
      throw Object.assign(
        new Error('APK integrity verification failed. Download blocked for your security.'),
        { statusCode: 500 }
      );
    }

    if (options?.incrementDownloadCount !== false) {
      const db = getDb();
      db.prepare(
        'UPDATE Android_Apk_Releases SET download_count = download_count + 1, updated_at = ? WHERE id = ?'
      ).run(new Date().toISOString(), published.id);
    }

    return {
      filePath,
      downloadFileName: sanitizeDownloadFileName(published.versionName),
      fileSizeBytes: stat.size,
      versionName: published.versionName,
      sha256Checksum: published.sha256Checksum,
    };
  },
};

const verifiedApkHashCache = new Map<string, string>();

