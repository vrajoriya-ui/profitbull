/**
 * Optional Capacitor Android Shell configuration for Profit Bull.
 * Profit Bull also ships with a complete native Trusted Web Activity (TWA)
 * Android Studio Gradle project under /android (recommended for Google Play).
 */
const appHost =
  process.env.ANDROID_APP_HOST ||
  'ais-pre-qhdvfrfie4of4ozgxid5q6-205588137573.asia-east1.run.app';

const config = {
  appId: process.env.ANDROID_PACKAGE_NAME || 'com.profitbull.app',
  appName: 'Profit Bull',
  webDir: 'dist',
  server: {
    url: `https://${appHost.replace(/^https?:\/\//, '').replace(/\/.*$/, '')}`,
    cleartext: false,
    androidScheme: 'https',
  },
  android: {
    backgroundColor: '#060b16',
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      backgroundColor: '#060b16',
      androidSplashResourceName: 'splash',
      showSpinner: false,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#060b16',
    },
  },
};

export default config;
