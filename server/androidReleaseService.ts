import {
  renderAccountDeletionHtml as renderBaseAccountDeletionHtml,
  renderPrivacyPolicyHtml as renderBasePrivacyPolicyHtml,
} from './legalPages.ts';

interface AssetLinkStatement {
  relation: string[];
  target: {
    namespace: 'android_app';
    package_name: string;
    sha256_cert_fingerprints: string[];
  };
}

function parseSha256Fingerprints(): string[] {
  const raw = String(
    process.env.ANDROID_SHA256_FINGERPRINTS ||
      process.env.ANDROID_SHA256_CERT_FINGERPRINT ||
      ''
  ).trim();
  if (!raw) return [];
  return raw
    .split(/[\s,;]+/)
    .map((fp) => fp.trim().toUpperCase())
    .filter((fp) => /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/.test(fp));
}

export const androidReleaseService = {
  buildAssetLinksPayload(_requestHost?: string): AssetLinkStatement[] {
    const packageName = String(
      process.env.ANDROID_PACKAGE_NAME || 'com.profitbull.app'
    ).trim();
    const fingerprints = parseSha256Fingerprints();

    if (fingerprints.length === 0) {
      return [];
    }

    return [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: packageName,
          sha256_cert_fingerprints: fingerprints,
        },
      },
    ];
  },

  renderPrivacyPolicyHtml(_requestHost?: string): string {
    return renderBasePrivacyPolicyHtml();
  },

  renderAccountDeletionHtml(_requestHost?: string): string {
    return renderBaseAccountDeletionHtml();
  },

  buildPwaManifest(_requestHost?: string) {
    return {
      name: 'Profit Bull — NSE Smart Intraday Scanner',
      short_name: 'Profit Bull',
      description:
        'Institutional-grade real-time NSE intraday scanner, F&O analytics, and SmartAPI trading workspace.',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      orientation: 'portrait',
      background_color: '#060b16',
      theme_color: '#060b16',
      icons: [
        {
          src: '/pwa-192x192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-maskable-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
      ],
    };
  },
};
