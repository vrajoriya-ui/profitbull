import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { AndroidReleaseConfig } from './androidReleaseService.ts';

interface ZipEntry {
  name: string;
  data: Buffer;
}

function dosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function createZipBuffer(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const { dosTime, dosDate } = dosDateTime(new Date());

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const compressionMethod = useDeflate ? 8 : 0;
    const crc = zlib.crc32(uncompressed) >>> 0;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(compressionMethod, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(compressionMethod, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0); // EOCD signature
  endRecord.writeUInt16LE(0, 4); // disk number
  endRecord.writeUInt16LE(0, 6); // start disk
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirBuf.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localParts, centralDirBuf, endRecord]);
}

function collectFilesRecursive(
  baseDir: string,
  zipPrefix: string,
  entries: ZipEntry[],
  skipNames: Set<string>
): void {
  if (!fs.existsSync(baseDir)) return;
  const items = fs.readdirSync(baseDir, { withFileTypes: true });
  for (const item of items) {
    if (skipNames.has(item.name)) continue;
    const fullPath = path.join(baseDir, item.name);
    const entryName = `${zipPrefix}/${item.name}`;
    if (item.isDirectory()) {
      collectFilesRecursive(fullPath, entryName, entries, skipNames);
    } else if (item.isFile()) {
      // Never include private keystores or real secrets in downloadable archives
      if (
        item.name.endsWith('.jks') ||
        item.name.endsWith('.keystore') ||
        item.name === 'keystore.properties' ||
        item.name === 'local.properties'
      ) {
        continue;
      }
      entries.push({
        name: entryName,
        data: fs.readFileSync(fullPath),
      });
    }
  }
}

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, "\\'");
}

export function buildAndroidStudioProjectZip(config: AndroidReleaseConfig): Buffer {
  const rootDir = process.cwd();
  const androidDir = path.join(rootDir, 'android');
  const entries: ZipEntry[] = [];
  const skipDirs = new Set(['.gradle', 'build', '.idea', 'release']);

  collectFilesRecursive(androidDir, 'profit-bull-android/android', entries, skipDirs);

  // Dynamically inject current Admin-configured packageName, hostDomain, versionName, versionCode
  const gradlePropsIdx = entries.findIndex(
    (e) => e.name === 'profit-bull-android/android/gradle.properties'
  );
  const customGradleProps = `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
org.gradle.parallel=true
org.gradle.caching=true
android.useAndroidX=true
android.nonTransitiveRClass=true

# Configured from Profit Bull Admin Console (${config.updatedAt})
APP_ID=${config.packageName}
APP_HOST=${config.hostDomain}
VERSION_CODE=${config.versionCode}
VERSION_NAME=${config.versionName}
`;
  if (gradlePropsIdx >= 0) {
    entries[gradlePropsIdx].data = Buffer.from(customGradleProps, 'utf8');
  } else {
    entries.push({
      name: 'profit-bull-android/android/gradle.properties',
      data: Buffer.from(customGradleProps, 'utf8'),
    });
  }

  // Inject customized app_name and launcher_name into strings.xml
  const stringsIdx = entries.findIndex(
    (e) => e.name === 'profit-bull-android/android/app/src/main/res/values/strings.xml'
  );
  const customStringsXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${escapeXml(config.appName)}</string>
    <string name="launcher_name">${escapeXml(config.shortName)}</string>
    <integer name="splashScreenFadeOutDuration">300</integer>
</resources>
`;
  if (stringsIdx >= 0) {
    entries[stringsIdx].data = Buffer.from(customStringsXml, 'utf8');
  }

  // Include supporting release files
  const extraFiles: Array<{ src: string; dest: string }> = [
    { src: 'ANDROID_PLAY_CONSOLE_GUIDE.md', dest: 'profit-bull-android/ANDROID_PLAY_CONSOLE_GUIDE.md' },
    { src: 'scripts/build-android-release.sh', dest: 'profit-bull-android/scripts/build-android-release.sh' },
    { src: '.github/workflows/android-release.yml', dest: 'profit-bull-android/.github/workflows/android-release.yml' },
    { src: 'capacitor.config.ts', dest: 'profit-bull-android/capacitor.config.ts' },
  ];

  for (const file of extraFiles) {
    const abs = path.join(rootDir, file.src);
    if (fs.existsSync(abs)) {
      entries.push({
        name: file.dest,
        data: fs.readFileSync(abs),
      });
    }
  }

  // Generate fresh twa-manifest.json matching saved Admin settings
  const twaManifest = {
    packageId: config.packageName,
    host: config.hostDomain,
    name: `${config.appName} — NSE Smart Intraday Scanner`,
    launcherName: config.shortName,
    display: 'standalone',
    themeColor: '#060B16',
    themeColorDark: '#060B16',
    navigationColor: '#060B16',
    navigationColorDark: '#060B16',
    backgroundColor: '#060B16',
    enableNotifications: true,
    startUrl: '/',
    iconUrl: `https://${config.hostDomain}/pwa-512x512.png`,
    maskableIconUrl: `https://${config.hostDomain}/pwa-maskable-512x512.png`,
    splashScreenFadeOutDuration: 300,
    signingKey: {
      path: './android/profitbull-upload-key.jks',
      alias: 'profitbull',
    },
    appVersionName: config.versionName,
    appVersionCode: config.versionCode,
    webManifestUrl: `https://${config.hostDomain}/manifest.webmanifest`,
    fallbackType: 'customtabs',
    fullScopeUrl: `https://${config.hostDomain}/`,
    minSdkVersion: 24,
    orientation: 'portrait',
    fingerprints: config.sha256CertFingerprints.map((value) => ({
      name: 'Play Store / Upload Key',
      value,
    })),
  };

  entries.push({
    name: 'profit-bull-android/twa-manifest.json',
    data: Buffer.from(JSON.stringify(twaManifest, null, 2), 'utf8'),
  });

  return createZipBuffer(entries);
}
