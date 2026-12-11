# PRYDER email verification and password recovery

This update changes **forgot password** from SMS OTP to a verified-email reset link. Login remains mobile number or CNIC plus password. Passwords continue to use the backend's salted scrypt hash; reset tokens are random, stored only as SHA-256 hashes, expire after 30 minutes, and are deleted after one use. A successful reset increments `authVersion`, invalidating previously issued app sessions. CNIC and mobile numbers are not included in reset emails or public profile responses.

## Required email provider configuration

The backend uses the Resend email API. No SMS gateway is needed for password recovery. An email delivery provider is still required.

1. Create a Resend account and verify a domain you control.
2. Create an API key with permission to send email.
3. In Render, open the PRYDER backend service, then **Environment**.
4. Add:
   - `RESEND_API_KEY` = your Resend API key
   - `EMAIL_FROM` = a sender on your verified domain, e.g. `PRYDER <no-reply@mail.yourdomain.com>`
   - `PUBLIC_API_URL` = the public HTTPS URL of the PRYDER backend, with no trailing slash
5. Save the environment changes and redeploy/restart the backend.

Do not put the Resend API key in Flutter, GitHub source, or any public environment variable.

## Supabase migration

Apply `backend/supabase/migrations/202612010004_unique_user_email.sql` to the PRYDER Supabase project. It creates a unique index on the email stored in `app_users.data`; legacy users without an email are not blocked.

## User flow

- Rider and driver registration now require an email address.
- PRYDER sends an email verification link (valid for 24 hours).
- Forgot password asks for that email address and sends a reset link only if the address belongs to a verified account.
- The reset page asks for a new password and confirmation.
- After reset, the user returns to PRYDER and signs in with their registered mobile number or CNIC and new password.

Existing accounts created before this change have no verified email by default. They will need an email added and verified before email recovery can be used. The existing app currently does not expose a self-service email-change flow.

## Verification notes

Backend syntax checks and the focused authentication/ride-flow tests were run. The focused tests cover CNIC login, verified-email reset, single-use token behavior, session invalidation via `authVersion`, and existing ride matching/expiry flows. Flutter APK compilation and live email delivery were not run here.

## Preserved setting

`COMMISSION_RATE` remains `0.05` (5%).
