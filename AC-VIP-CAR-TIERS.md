# Car service tiers: Normal, AC and VIP

Riders booking a car now choose one of three tiers:

| Tier | Who can take it | Fare |
| --- | --- | --- |
| Normal car | Any online car driver | Normal car fare |
| AC car | Car drivers who declared `hasAirConditioning` | Normal fare × `AC_CAR_FARE_MULTIPLIER` (default **1.2**) |
| VIP car | Car drivers who declared `offersVip`, have AC, **and** were approved by admin (`vipApproved`) | Normal fare × `VIP_CAR_FARE_MULTIPLIER` (default **1.6**) |

Both multipliers live at the top of `backend/src/fare.js` — change those two
numbers to tune pricing. Fare estimates include `car`, `car_ac` and `car_vip`
options, and the ride stores `serviceTier` (`normal` / `ac` / `vip`) plus
`requiresAirConditioning` for AC and VIP rides.

## Drivers

- Car drivers answer "Does your car have air conditioning (AC)?" at sign-up
  and when switching from rider to driver. They can also tick "I offer VIP
  service (premium car)" — VIP requires AC, enforced in the app and backend.
- Existing car drivers can set AC / VIP in their profile screen.
- Declaring VIP is not enough: an admin must approve it. In the admin
  dashboard's Drivers table, VIP-declared drivers show "VIP pending approval"
  with an **Approve VIP** button (and **Revoke VIP** once approved). The API is
  `POST /api/admin/drivers/:id/vip-approval` with `{ "approved": true|false }`.
- Turning AC off, or turning VIP off, clears VIP approval; re-declaring VIP
  needs fresh admin approval. Drivers can never approve themselves.

## Matching

Tier eligibility is enforced in all three places, mirroring the female-driver
preference: dispatch/push (`eligibleDrivers`), the driver's request list, and
the accept guard. AC/VIP tiers are rejected for bikes and rickshaws.

## Database

No migration needed. Users and rides are stored as JSON in Supabase
(`app_users.data`, `rides.data`), so the new fields persist automatically.
Existing drivers default to no AC / no VIP until they declare otherwise, and
existing rides are treated as the normal tier.
