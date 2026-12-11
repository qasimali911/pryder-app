# Rider can switch to driver (one account, two modes)

A rider can earn with PRYDER without creating a second account.

- **Rider home:** "Want to earn with PRYDER?" card. Also in *My profile* ("Start earning as a driver").
- **First time:** the rider enters vehicle type, registration number, model and licence number, then the account switches to driver mode.
  The usual driver KYC card appears (CNIC front/back, licence, vehicle registration); the driver can go online only after admin approval.
  The CNIC given at sign-up is reused.
- **Switch back:** swap icon in the driver app bar, or *My profile*. The driver goes offline. Verification is kept, so switching to driver again needs no new KYC.
- **Rules:** cannot switch to driver with an active ride as a rider, or to rider with an active ride as a driver.
  Once KYC is approved, vehicle details can only be changed through support.
- Cash commission (5% / PKR 1000 limit) belongs to the account and carries across modes.

Backend: `POST /api/me/driver-profile`, `POST /api/me/mode`; `/api/me` now includes `hasDriverProfile`.
The account's `role` is its current mode, so every existing role check keeps working. No database migration.
Builds on branch `feature/driver-cash-commission` (commission fields).
