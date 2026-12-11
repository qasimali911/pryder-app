# Cash commission (5%) update

**Rule:** when a ride paid in cash is completed, 5% of the fare is added to what the driver owes PRYDER.
When the total reaches PKR 1000 (`COMMISSION_DEBT_LIMIT`) the driver is taken offline and cannot go online
or accept rides until the balance is paid. JazzCash/Easypaisa rides add nothing (PRYDER already holds that money).

## Driver app
- Dashboard card "Owed to PRYDER": amount, progress bar toward PKR 1000, tap to pay.
- Trip-complete dialog shows the commission added and the new total.
- Online switch opens a "Pay your commission first" prompt while blocked.
- New screen `commission_screen.dart`: pay by JazzCash/Easypaisa (amount + transaction ID) and see recent payments.

## Backend (`backend/src/app.js`)
- Balance is stored on the driver (`commissionOwed`, `commissionPayments`), so it persists in Supabase `app_users` with no migration.
- Each cash ride records `commissionAmount` / `commissionAccrued` (never counted twice).
- `GET /api/driver/commission`, `POST /api/driver/commission/payment` (driver reports a payment, status pending_review).
- `/api/me` and `/api/driver/earnings` include a `commission` object.
- Blocked drivers get HTTP 402 on `/api/driver/status` (online) and on accepting rides.

## Admin dashboard (Drivers page)
- New "Cash commission owed" column: balance, Blocked badge, **Record payment** (cash at office),
  and **Verify / Reject** for payments the driver submitted. A balance only drops when admin verifies.
- API: `GET /api/admin/commission`, `POST /api/admin/drivers/:id/commission-payments/:pid`, `POST /api/admin/drivers/:id/commission-settle`.

Pay-to numbers come from the existing `JAZZCASH_RECEIVER`, `EASYPAISA_RECEIVER`, `PAYMENT_ACCOUNT_NAME` env vars.
