# PRYDER Admin AI — safe implementation plan

## Scope in this pull request

This first implementation adds an AI-assisted operations view to the existing `/admin` dashboard. It is advisory and read-only.

- The administrator can generate an operational briefing from aggregate counts and totals already held by the backend.
- The model receives no rider/driver names, phone numbers, transaction references, identity documents, precise GPS coordinates, or support-message contents.
- The briefing returns a short summary, prioritised review items, and suggested human checks.
- The administrator can explicitly email a generated briefing to the configured admin recipient.
- New SOS alerts and support escalations send a short email notification when the Resend email settings and admin recipient are configured.
- Existing dashboard live updates remain the in-dashboard notification channel.

## Human approval boundary

AI does not call mutation endpoints and cannot perform or approve:
- customer payment confirmation or rejection;
- driver payouts or commission settlement;
- refunds;
- driver KYC approval, suspension, or account enforcement;
- SOS resolution or emergency response closure.

The AI output is a recommendation, not proof that a payment was received or that a safety event was handled. Operators must use the existing admin workflows and verify evidence independently.

## Required backend environment

- `OPENAI_API_KEY`: existing server-side OpenAI key used by PRYDER AI.
- `OPENAI_ADMIN_MODEL`: optional model override; defaults to `gpt-4.1-mini`.
- `ADMIN_ALERT_EMAIL`: administrator mailbox for alerts and briefing reports.
- `RESEND_API_KEY` and `EMAIL_FROM`: existing Resend email delivery settings; sender domain must be verified with Resend.

Keep all values in Render environment settings or local untracked `.env`; never commit real secrets.

## Important data-persistence limitation

The current backend starts by loading users, rides and SOS records from Supabase, but the codebase still has a JSON-file store and only selected mutation paths explicitly call the Supabase repository. This PR deliberately does not change persistence or migrate existing data. The AI reads the current in-memory operational snapshot and must not be treated as a reconciliation ledger.

Before adding autonomous write actions or allowing AI to trigger money/account/safety changes, complete and verify a separate persistence migration so every relevant read and write has one authoritative, durable Supabase owner. Reconcile existing JSON and Supabase records before changing that architecture.

## Rollout and verification

1. Review and merge this PR only after the backend test workflow passes.
2. Configure the environment variables above in Render; test email delivery with a controlled admin mailbox.
3. Open `/admin`, sign in, and generate a briefing. Confirm the summary matches the dashboard's aggregate counts.
4. Trigger a test SOS/support escalation in a non-production environment and verify the email contains no personal or location data.
5. Keep all high-impact actions human-approved. Review AI output for accuracy before acting.
6. Only after the persistence migration and operational evidence are complete should the team consider further automation.

## Privacy and operations

Use the minimum aggregate data needed for analysis. Do not send customer support transcripts, CNIC/KYC data, phone numbers, payment references, or precise locations to the AI service or email notifications. Configure access to the admin mailbox and dashboard for authorised operators only.
