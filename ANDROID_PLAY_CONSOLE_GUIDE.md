# Profit Bull — Android Release (.aab) & Google Play Console Guide

Profit Bull is configured as a **Google Play Trusted Web Activity (TWA)** Android application targeting **Android 15 (API 35)** (`minSdk 24`, `targetSdk 35`) under `/android`, paired with live server endpoints for Digital Asset Links, Privacy Policy, Account Deletion, and PWA manifest verification.

Because Profit Bull runs a full-stack Node.js + SQLite + Angel One SmartAPI backend (`server.ts`), the TWA architecture wraps your live HTTPS deployment inside a native Android Play Store app (`com.profitbull.app`) with full-screen Chrome rendering (zero browser address bar once verified), native splash screen, adaptive launcher icons, hardware back navigation, and instant backend/UI updates without re-submitting to Google Play.

---

## Option 1 (Fastest — No Android Studio Needed): Build Signed `.aab` via GitHub Actions

1. Push this repository to GitHub.
2. Generate your Play Store Upload Keystore once on any computer with Java (`keytool`):
   ```bash
   keytool -genkey -v \
     -keystore profitbull-upload-key.jks \
     -alias profitbull \
     -keyalg RSA -keysize 2048 -validity 10000
   ```
   *(Keep `profitbull-upload-key.jks` and its passwords safely backed up — never commit it to Git!)*
3. Base64-encode the keystore:
   ```bash
   base64 -w 0 profitbull-upload-key.jks   # Linux
   # or: base64 -i profitbull-upload-key.jks | tr -d '\n'   # macOS
   ```
4. In your GitHub repo, go to **Settings → Secrets and variables → Actions** and add:
   - `ANDROID_KEYSTORE_BASE64`: the base64 output above
   - `ANDROID_KEYSTORE_PASSWORD`: your keystore password
   - `ANDROID_KEY_ALIAS`: `profitbull`
   - `ANDROID_KEY_PASSWORD`: your key password
5. Go to **Actions → Build Android Play Store Release (.aab) → Run workflow**:
   - Enter your `app_id` (e.g., `com.profitbull.app`), production `app_host` (without `https://`), `version_code` (`1`), and `version_name` (`1.0.0`).
6. Download the signed `app-release.aab` artifact from the completed workflow run.

---

## Option 2: Build Signed `.aab` Locally (Android Studio or CLI)

### Using Android Studio
1. Open the `/android` folder in **Android Studio** (JDK 17, Android SDK 35).
2. Create `android/keystore.properties` from `android/keystore.properties.example` pointing to your `profitbull-upload-key.jks`.
3. In Android Studio, choose **Build → Generate Signed App Bundle / APK → Android App Bundle → release**.
4. Your Play Console bundle is output to:
   `android/app/build/outputs/bundle/release/app-release.aab`

### Using Command Line
```bash
chmod +x scripts/build-android-release.sh
ANDROID_APP_HOST="your-production-domain.com" \
ANDROID_PACKAGE_NAME="com.profitbull.app" \
ANDROID_VERSION_CODE=1 \
ANDROID_VERSION_NAME="1.0.0" \
./scripts/build-android-release.sh
```

---

## Step-by-Step Google Play Console Publishing Checklist

1. **Create App in Google Play Console**
   - App Name: **Profit Bull**
   - Default language: English (India) / English (United States)
   - App or game: **App** (Category: **Finance**)
   - Free or paid: **Free** (subscriptions managed externally or via your approved subscriber flow)

2. **Upload `app-release.aab`**
   - Go to **Release → Testing → Internal testing** (recommended first) or **Production → Create new release**.
   - Opt in to **Play App Signing** (required for new apps) and upload `app-release.aab`.

3. **Remove the Browser Address Bar (Digital Asset Links Verification)**
   - In Google Play Console, go to **Setup → App signing → App signing key certificate** and copy the **SHA-256 certificate fingerprint**.
   - Open Profit Bull **Admin Console → Android / Play Store** tab.
   - Paste BOTH your **Google Play App Signing SHA-256** and your **Upload Key SHA-256** (one per line) and click **Save & Publish Asset Links**.
   - Verify `https://<your-domain>/.well-known/assetlinks.json` returns HTTP 200 with your package name and SHA-256 fingerprints.

4. **Complete Mandatory App Content Declarations**
   - **Privacy Policy URL**: `https://<your-domain>/privacy-policy`
   - **Account & Data Deletion URL** (Data Safety section): `https://<your-domain>/account-deletion`
   - **App Access (Login Credentials for Play Reviewer)**: Provide a temporary test subscriber mobile number (approved in Admin Console) so Google Play's review team can log in and inspect the dashboard.
   - **Financial Features Declaration**: Declare that Profit Bull is a market screening, analytics, and user-configured broker API tool (not a loan/lending app or wallet).
   - **Data Safety Form**: Declare phone number (account management), optional encrypted broker credentials (app functionality), and confirm data is encrypted in transit (HTTPS) and not sold to third parties.

5. **Store Listing Assets**
   - App Icon: `public/pwa-512x512.png` (512×512 PNG)
   - Feature Graphic: 1024×500 PNG banner
   - Phone Screenshots: At least 2–4 mobile screenshots of the Dashboard, Breakout Alerts, Auto Trading, and Performance tabs.
