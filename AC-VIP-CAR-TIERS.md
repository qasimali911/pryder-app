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
- Declaring VIP is not enough: an admin must approve it after checking the
  actual car. A VIP applicant must submit the car **model year** (required
  when declaring VIP at sign-up, rider-to-driver switch, or in profile) plus
  **exterior and interior car photos** — uploaded with the KYC documents, or
  later from the profile screen. Photos use the same private storage as KYC
  documents and are only visible to admin, never to riders.
- VIP status (`vipStatus`): `pending_photos` (year/photos missing) →
  `pending_approval` (ready for admin to check) → `approved`. In the admin
  dashboard's Drivers table, applicants show "VIP waiting for car photos/year"
  or "VIP ready to check" with the model year; **View documents** shows the
  exterior/interior photos next to the KYC documents. The **Approve VIP**
  button stays disabled until year + both photos are submitted, and the API
  (`POST /api/admin/drivers/:id/vip-approval`) returns 409 until then.
  Drivers who declared VIP before photos existed are prompted in the app and
  cannot be approved (or keep receiving VIP rides) until they submit them.
- VIP drivers can also upload **up to 6 optional extra car pictures**
  (front, back, sides, seats, dashboard, boot — free choice) at the
  documents step or later from profile, and can replace or delete each one
  (`POST /api/driver/vip-car-photos` with `photos.extra`, plus
  `.../extra/:id/replace` and `.../extra/:id/delete`). Extra pictures are
  stored in `vipCarPhotos.extra` in the same private storage, shown to admin
  as a gallery in **View documents**, and never exposed to riders (the
  driver's own profile only gets photo ids and the limit, no URLs). They
  are optional: they never block VIP approval, which still only needs the
  model year plus exterior and interior photos.
- Replacing a car photo, adding/replacing/removing an extra car picture, or
  changing the vehicle model, model year or plate after approval, resets VIP
  approval pending a fresh admin check. Turning
  AC off, or turning VIP off, also clears VIP approval; re-declaring VIP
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
