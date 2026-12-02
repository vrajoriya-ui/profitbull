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

export interface AdminAndroidApkRelease {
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

export interface AdminAndroidApkSettings {
  officialDownloadPath: string;
  customDownloadUrl: string;
  effectiveDownloadUrl: string;
  httpsEnforced: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface AdminAndroidApkOverview {
  publishedRelease: AdminAndroidApkRelease | null;
  releases: AdminAndroidApkRelease[];
  settings: AdminAndroidApkSettings;
  appName: string;
  packageName: string;
}
