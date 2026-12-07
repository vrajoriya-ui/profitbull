#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
KEYSTORE_PROPS="$ANDROID_DIR/keystore.properties"

APP_ID="${ANDROID_PACKAGE_NAME:-com.profitbull.app}"
APP_HOST="${ANDROID_APP_HOST:-ais-pre-qhdvfrfie4of4ozgxid5q6-205588137573.asia-east1.run.app}"
VERSION_CODE="${ANDROID_VERSION_CODE:-1}"
VERSION_NAME="${ANDROID_VERSION_NAME:-1.0.0}"

echo "=================================================================="
echo " Profit Bull — Android Play Store Release Bundle (.aab) Builder"
echo "=================================================================="
echo " Package ID   : $APP_ID"
echo " HTTPS Host   : https://$APP_HOST"
echo " Version      : $VERSION_NAME (code $VERSION_CODE)"
echo ""

if ! command -v java >/dev/null 2>&1; then
  echo "ERROR: JDK 17 is required (java not found in PATH)."
  echo "Install JDK 17 + Android Studio (or run .github/workflows/android-release.yml on GitHub Actions)."
  exit 1
fi

if [ ! -f "$KEYSTORE_PROPS" ] && [ -z "${ANDROID_KEYSTORE_PATH:-}" ]; then
  echo "ERROR: Missing android/keystore.properties (and ANDROID_KEYSTORE_PATH is not set)."
  echo ""
  echo "Step 1: Generate an upload keystore once:"
  echo "  keytool -genkey -v -keystore android/profitbull-upload-key.jks -alias profitbull -keyalg RSA -keysize 2048 -validity 10000"
  echo ""
  echo "Step 2: Copy android/keystore.properties.example -> android/keystore.properties and fill in passwords."
  exit 1
fi

if [ -f "$KEYSTORE_PROPS" ]; then
  STORE_FILE=$(grep '^storeFile=' "$KEYSTORE_PROPS" | cut -d'=' -f2- | tr -d '\r')
  KEY_ALIAS=$(grep '^keyAlias=' "$KEYSTORE_PROPS" | cut -d'=' -f2- | tr -d '\r')
  KEYSTORE_FULL="$ANDROID_DIR/$STORE_FILE"
  if [ -f "$KEYSTORE_FULL" ] && command -v keytool >/dev/null 2>&1; then
    echo "Tip: To view your Upload Key SHA-256 fingerprint for /.well-known/assetlinks.json, run:"
    echo "  keytool -list -v -keystore \"$KEYSTORE_FULL\" -alias \"$KEY_ALIAS\" | grep SHA256"
    echo ""
  fi
fi

GRADLE_CMD=""
if [ -x "$ANDROID_DIR/gradlew" ]; then
  GRADLE_CMD="$ANDROID_DIR/gradlew"
elif command -v gradle >/dev/null 2>&1; then
  GRADLE_CMD="gradle"
else
  echo "ERROR: Neither android/gradlew nor global 'gradle' (8.9+) found."
  echo "Open the /android folder in Android Studio once, or install Gradle 8.9 (brew install gradle / sdk install gradle 8.9)."
  exit 1
fi

echo "Building signed Android APK (.apk) and Play Store App Bundle (.aab)..."
(
  cd "$ANDROID_DIR"
  "$GRADLE_CMD" assembleRelease bundleRelease \
    -PAPP_ID="$APP_ID" \
    -PAPP_HOST="$APP_HOST" \
    -PVERSION_CODE="$VERSION_CODE" \
    -PVERSION_NAME="$VERSION_NAME"
)

APK_PATH="$ANDROID_DIR/app/build/outputs/apk/release/app-release.apk"
AAB_PATH="$ANDROID_DIR/app/build/outputs/bundle/release/app-release.aab"

if [ -f "$APK_PATH" ]; then
  echo ""
  echo "SUCCESS! Signed Android APK created:"
  echo "  $APK_PATH"
  echo "  -> Upload this .apk in Admin Console -> Android App to enable direct downloads on Subscriber Login."
fi

if [ -f "$AAB_PATH" ]; then
  echo ""
  echo "SUCCESS! Google Play Store release bundle created:"
  echo "  $AAB_PATH"
  echo ""
  echo "Next steps:"
  echo "  1. Upload $APK_PATH in Profit Bull Admin Console -> Android App Management (publish live for subscribers)."
  echo "  2. Upload $AAB_PATH in Google Play Console -> Production / Internal Testing -> Create new release."
  echo "  3. Copy Google Play App Signing SHA-256 (Setup -> App signing) into Admin Console -> Android / Play Store."
else
  echo "ERROR: Build finished but app-release.aab was not found at $AAB_PATH."
  exit 1
fi
