# PRYDER update: ride alerts, decline, ratings and chat pictures

## What changed

1. **Driver new-ride sound.** The old alert used `SystemSound.play`, which is silent on most Android phones,
   and `PushService.showNewRide` was never called. Now:
   - App open: the PRYDER alert (`pryder_ride_alert.wav`) plays through `lib/sound.dart` (3 rings, 4 s apart, plus vibration).
     It stops as soon as the driver accepts, declines, or no request is left.
   - App in the background (but still running): a local notification with the PRYDER sound is shown.
2. **Decline / cancel.** Each request card has **Decline** next to **Accept** (`POST /api/rides/:id/decline`).
   The request is hidden for that driver only. After accepting, the **Cancel this ride** button is now a clear red button
   (the ride returns to the queue for other drivers, as before).
3. **Driver experience on the rider's phone.** The driver card shows "N rides completed".
4. **Ratings with comments, both ways.** After a trip the driver is asked to rate the rider (stars + comment).
   The rider's rating box also has a comment field. Ratings are private: you only ever see the rating you gave.
   Rider ratings are averaged on the rider's account and shown to the driver on the ride card.
5. **Pictures in ride chat.** A camera button next to the message box lets either person take or pick a photo,
   preview it, and send it. Pictures are limited to 1.5 MB and 15 per ride, are loaded one by one, and are
   deleted from the server when the trip ends or the rider cancels.

## After copying these files

```bash
cd mobile
flutter pub get        # installs the new `audioplayers` package
./setup.sh             # re-run so iOS camera / photo-library text is added
cd ../backend && npm test
```

No database migration is needed (rides and users are stored as JSON).

## Limits to know about

- There is no Firebase in this build (see `RIDE_NOTIFICATION_UPDATE.md`). A driver hears the alert while the app is open
  or recently backgrounded. A phone that is locked with the app fully closed cannot receive it until FCM is set up.
- Rating averages are not re-created if you delete a ride from the database by hand.
