# AXOLOTL CAMERA (AXOLOTL CAM)
Build 1.0.0, 2026-11-30

Offline camera for Android 10 and newer. No AI, no internet permission, no location permission.

## First time
    npm install
    npm run android:add
    npm run android:open

## After any change
    npm run android:sync

`npm test` checks the metadata scrubbers (needs a JDK).

## Your icons
- `www/icon.png`: emblem on the settings page
- `www/small-icon.png`: launcher icon (square PNG, 512 x 512 works well)

Add them, then run `npm run android:sync`. Built-in axolotl drawings show until you do.

## What a saved file keeps
- Photo: orientation, colour space, colour profile, date and time taken
- Video: rotation, creation and modification time, audio and video tracks

## Limits
- Android keeps its own record of file name and saved time outside the file.
- Video frames are not re-encoded, so anything the phone's encoder writes inside the picture stream stays.
- No app can remove a sensor's natural noise pattern from the pixels.
- Filters apply to photos, not video.

## Not in this build yet
Manual (Pro) mode, histogram, focus peaking, QR scanner, slow motion, RAW, HDR, night mode,
portrait, panorama, 2K video, audio source and audio bitrate choices, torch strength,
reordering modes, picking any save folder outside DCIM.

## Where things live
- `www/index.html`: screens, filters, settings
- `scripts/patch-android.mjs`: manifest, permissions, Java camera code, launcher icon
