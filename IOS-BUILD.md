# Building PRYDER for iOS without a Mac

PRYDER is Flutter, so the same code builds for Android and iPhone. There is
no Mac available, so iOS builds run on GitHub's macOS runners via
`.github/workflows/ios-build.yml`:

- **Unsigned compile check** — runs automatically on every pull request and
  push to `main` that touches `mobile/`. Needs no Apple account and no
  secrets. This proves the iOS code compiles.
- **TestFlight upload** — manual only (Actions tab → *iOS build* → *Run
  workflow* → tick *upload_testflight*). Needs the Apple account and the
  GitHub secrets below. It builds a signed IPA and uploads it to TestFlight,
  where you and testers install it on iPhones.

Bundle identifier: **`com.pryder.app`** (same as the Android applicationId).

## Step 0 — Activate the workflow file (one-time, 2 minutes)

The workflow is committed as `ios-build-workflow.yml` in the repo root
because the Muse GitHub App is not allowed to write files under
`.github/workflows/`. Move it into place once, either:

- on github.com: open `ios-build-workflow.yml` → pencil (edit) → change the
  file name at the top to `.github/workflows/ios-build.yml` → Commit; or
- locally: `mkdir -p .github/workflows && git mv ios-build-workflow.yml
  .github/workflows/ios-build.yml && git commit && git push`.

After that, the *iOS build* workflow appears in the Actions tab and the
unsigned compile check runs on pull requests automatically.

## What is already set up in the repo

- Bundle ID `com.pryder.app`, display name PRYDER, iOS 15 deployment target.
- `Info.plist` usage texts: location (when-in-use and always — drivers are
  tracked in the background while online, same as Android), camera, photo
  library, microphone (in-app calls).
- Background modes: `location` and `remote-notification` (FCM push).
- `Runner.entitlements` with the Push Notifications capability
  (`aps-environment`). The provisioning profile must include Push too
  (step 2 below).
- `ios/Podfile` with the permission_handler macros for the permissions the
  app actually uses (location, camera, photos, microphone, notifications).
- Firebase is initialised from `--dart-define` values in `lib/push.dart`
  (same approach as Android — there is no `google-services.json` /
  `GoogleService-Info.plist` in the repo). Without the values the app still
  builds and runs, with push reported as OFF. So no plist file needs to be
  added; instead the iOS Firebase values go into GitHub secrets (step 4).

Note: the Android floating ride-request window has no iOS equivalent —
Apple does not allow drawing over other apps. iOS drivers get push
notifications instead; the code already handles iOS alerts separately.

## Step 1 — Apple Developer account (only you can do this)

1. Enrol at <https://developer.apple.com/programs/enroll/> ($99/year).
   Use the Apple ID you want to own the app long-term.
2. Note your **Team ID**: developer.apple.com → Account → Membership
   details. It is a 10-character code. This becomes the `APPLE_TEAM_ID`
   secret.

## Step 2 — App ID, certificate and provisioning profile (no Mac needed)

All of this is done in the browser at
<https://developer.apple.com/account/resources>:

1. **App ID**: Identifiers → + → App IDs → App. Description `PRYDER`,
   Bundle ID **Explicit** = `com.pryder.app`. Tick **Push Notifications**
   in the capabilities list. Register.
2. **Distribution certificate without a Mac**: Apple asks for a Certificate
   Signing Request (CSR). Generate one with OpenSSL on Windows/Linux
   (Git Bash, WSL or any Linux shell):

   ```bash
   openssl genrsa -out pryder-distribution.key 2048
   openssl req -new -key pryder-distribution.key \
     -out pryder-distribution.csr \
     -subj "/emailAddress=YOUR_EMAIL/CN=PRYDER/O=PRYDER/C=ES"
   ```

   Then Certificates → + → **Apple Distribution** → upload the `.csr` →
   download the resulting `distribution.cer`. Convert certificate + key to
   the `.p12` file the workflow imports:

   ```bash
   openssl x509 -inform DER -in distribution.cer -out distribution.pem
   openssl pkcs12 -export -inkey pryder-distribution.key \
     -in distribution.pem -out distribution.p12
   # It asks for an export password: choose one and remember it.
   # That password becomes the IOS_CERTIFICATE_PASSWORD secret.
   ```

   Keep `pryder-distribution.key` and `distribution.p12` somewhere safe and
   private — never commit them to the repo.
3. **Provisioning profile**: Profiles → + → **App Store Connect** (under
   Distribution) → select the `com.pryder.app` App ID → select the
   distribution certificate from step 2 → name it e.g. `PRYDER App Store`
   → download the `.mobileprovision` file.

## Step 3 — App Store Connect app record and API key

1. <https://appstoreconnect.apple.com> → My Apps → + → New App:
   platform iOS, name `PRYDER`, bundle ID `com.pryder.app`, SKU e.g.
   `pryder-ios`. (If the name PRYDER is taken, pick a variation — it can be
   changed before release.)
2. API key for uploads: Users and Access → Integrations → App Store Connect
   API → + → name `GitHub Actions`, role **App Manager**. Download the
   `.p8` file (only downloadable once), and note the **Key ID** and the
   **Issuer ID** shown on that page.

## Step 4 — Firebase for iOS push

In the Firebase console (same project as Android):

1. Add app → iOS → bundle ID `com.pryder.app`. Firebase offers a
   `GoogleService-Info.plist` download — you do **not** need to commit it,
   because the app passes Firebase options in code. But note the values on
   the setup screen / inside that plist: `API_KEY` and `GOOGLE_APP_ID`
   (the iOS ones — different from Android's). `PROJECT_ID` and
   `GCM_SENDER_ID` are the same as Android's.
2. APNs auth key: Apple Developer → Keys → + → tick **Apple Push
   Notifications service (APNs)** → download the `.p8` (once only), note
   the Key ID. Then Firebase console → Project settings → Cloud Messaging
   → Apple app configuration → upload that `.p8` with the Key ID and your
   Team ID. Without this, iOS push will not arrive even though the app
   builds.

## Step 5 — GitHub secrets

Repo → Settings → Secrets and variables → Actions → New repository secret.
Add each of these (values never go in code or chat):

| Secret | Value |
| --- | --- |
| `APPLE_TEAM_ID` | 10-character Team ID (step 1) |
| `IOS_CERTIFICATE_P12_BASE64` | `distribution.p12` encoded: `base64 -w0 distribution.p12` (Linux) / `[Convert]::ToBase64String([IO.File]::ReadAllBytes("distribution.p12"))` (PowerShell) |
| `IOS_CERTIFICATE_PASSWORD` | Password chosen when creating the `.p12` |
| `IOS_PROVISIONING_PROFILE_BASE64` | The `.mobileprovision` file, base64-encoded the same way |
| `KEYCHAIN_PASSWORD` | Any password you invent; only used for the temporary keychain on the build machine |
| `APP_STORE_CONNECT_KEY_ID` | API Key ID (step 3) |
| `APP_STORE_CONNECT_ISSUER_ID` | Issuer ID (step 3) |
| `APP_STORE_CONNECT_PRIVATE_KEY` | Full contents of the API `.p8` file, including the BEGIN/END lines |
| `FIREBASE_API_KEY_IOS` | iOS `API_KEY` from Firebase (step 4) |
| `FIREBASE_APP_ID_IOS` | iOS `GOOGLE_APP_ID` from Firebase (step 4) |
| `FIREBASE_MESSAGING_SENDER_ID` | Same sender ID as Android |
| `FIREBASE_PROJECT_ID` | Same project ID as Android |

## Step 6 — Build and test

1. **Compile check**: open a pull request touching `mobile/`, or push to
   `main`. The *iOS build* workflow runs the unsigned build on a cloud Mac.
   The `.app` is attached to the run as an artifact (not installable — it is
   unsigned; it only proves compilation).
2. **TestFlight**: Actions tab → *iOS build* → *Run workflow* → tick
   *upload_testflight* → Run. If a secret is missing the job stops and
   names it. On success the IPA is uploaded to TestFlight; processing takes
   some minutes, then add yourself as an internal tester in App Store
   Connect → TestFlight and install via the TestFlight app on an iPhone.
3. Bump `version:` in `mobile/pubspec.yaml` for each new TestFlight upload —
   Apple rejects a build number it has already seen.

## Costs and limits

- While the repo is **public**, GitHub macOS runner minutes are free. If
  the repo becomes private, macOS minutes are billed at a higher rate than
  Linux (a build takes roughly 10–20 minutes), so keep an eye on usage.
- The Apple Developer membership ($99/year) must stay active or the app
  stops being installable/updateable.
- Certificates and profiles expire (certificate 1 year, profile tied to it).
  When they do, repeat step 2 and update the two base64 secrets.
