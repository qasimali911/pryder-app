# Pryder Android build on GitHub Actions

Builds the release APK (and the Play Store `.aab`) on GitHub's runners,
so no local Flutter install is needed.

## Step 0: activate the workflow (one time, after merging)

The Muse GitHub App cannot write workflow files, so the workflow is
parked in the repo root as `android-build-workflow.yml`. Move it into
place once, either:

- on GitHub: open `android-build-workflow.yml` → **…** (top right) →
  **Move file** → change the path to
  `.github/workflows/android-build.yml` → **Commit changes**, or
- locally: `git mv android-build-workflow.yml .github/workflows/android-build.yml`,
  commit and push.

After that move, the **Android build** workflow appears in the Actions
tab. (The same one-time move is still pending for
`ios-build-workflow.yml`; see IOS-BUILD.md.)

It runs:

- manually, from the repo's **Actions** tab → **Android build** →
  **Run workflow** (optional version name/code overrides), and
- automatically on every push to `main` that touches `mobile/`.

Each run does `flutter pub get`, `flutter analyze`, `flutter test`,
then builds with Flutter stable (checked to be 3.44.2 or newer, which
`mapbox_maps_flutter` 3.36+ requires).

## Download the APK

Repo → **Actions** → open the finished **Android build** run → scroll
to **Artifacts** → download `pryder-android-<run number>`. It contains
`app-release.apk` (install on a phone) and `app-release.aab` (Play
Store upload). Artifacts are kept for 14 days.

## Secrets to add (one time)

Repo → **Settings** → **Secrets and variables** → **Actions** →
**New repository secret**. Add each of these; never paste the values
into chat or commit them to code.

| Secret | Value |
| --- | --- |
| `API_URL` | `https://pryder-api-sg.onrender.com` (if unset, the workflow uses this as the default) |
| `MAPBOX_PUBLIC_TOKEN` | The public `pk.…` Mapbox token (same one used in local builds; never a secret `sk.…` token) |
| `FIREBASE_PROJECT_ID` | From the Firebase Android app config |
| `FIREBASE_MESSAGING_SENDER_ID` | Firebase project number / sender ID |
| `FIREBASE_APP_ID` | Firebase Android app ID (`1:…:android:…`) |
| `FIREBASE_API_KEY` | Firebase Android API key |

Without the Mapbox/Firebase secrets the build still succeeds, but the
app falls back to OpenStreetMap tiles and push notifications stay
disabled. The run log warns about each missing secret.

## Play-ready signing (optional, needed for Play uploads)

Release builds are signed with the private upload key. To let GitHub
sign them, add these secrets too:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | The upload keystore file (`.jks`) encoded as base64 |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Key alias (e.g. `upload`) |
| `ANDROID_KEY_PASSWORD` | Key password |

Encode the keystore on Windows PowerShell:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\upload-keystore.jks")) | Set-Clipboard
```

Then paste into the `ANDROID_KEYSTORE_BASE64` secret. Do not send the
keystore or its passwords in chat.

Without these secrets, CI builds are debug-signed: the APK installs on
a phone for testing, but the AAB cannot be uploaded to Play. The run
summary states which signing was used.

## Version codes for Play

Play rejects an upload whose version code is not higher than the last
one. Either bump `version:` in `mobile/pubspec.yaml` before merging,
or run the workflow manually and fill in **build_number** (and
**build_name**) with the next values.
