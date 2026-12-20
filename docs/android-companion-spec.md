# NOVA OS — Android Companion Specification (`companion-android`)

**Owner:** Dudu (Dulasi)  
**Target:** Android 10+ (API 29–35), Kotlin + Jetpack + Coroutines  
**Design Goal:** Pair cleanly with the NOVA Chrome PWA using official OS APIs only — **no Accessibility hacks** for messaging, battery-aware foreground service, and explicit user confirmation before external actions.

---

## 1. Architecture & Loopback Pairing
- The Android companion runs a lightweight loopback HTTP server strictly bound to `127.0.0.1:8766`.
- Every command endpoint requires an **`X-Pairing-Token`** header generated once on first launch and stored in Android `EncryptedSharedPreferences`.
- No remote ports are opened to Wi-Fi/internet.

## 2. Official OS Mechanisms & Permissions
| Capability | Android API / Mechanism | Permission | Safety Guardrail |
| :--- | :--- | :--- | :--- |
| Alarms & Timers | `AlarmClock.ACTION_SET_ALARM` / `ACTION_SET_TIMER` | `SET_ALARM` | Opens native Clock confirmation UI |
| Calendar Schedules | `Intent.ACTION_INSERT` (`CalendarContract.Events`) | None (Intent handoff) | User reviews event before saving |
| Allowlisted App Launcher | `PackageManager.getLaunchIntentForPackage()` | `<queries>` allowlist | Strict package allowlist only |
| Voice WhatsApp Reply | `NotificationListenerService` + `RemoteInput` | User enables Notification Access | Reads aloud, requires explicit "Yes / Send" tap/voice confirmation — **zero Accessibility UI clicking hacks** |
| Circle-to-Explain Overlay | `MediaProjection` + overlay Canvas | `FOREGROUND_SERVICE_MEDIA_PROJECTION` + `SYSTEM_ALERT_WINDOW` | User taps capture prompt each session |
| Screen-Off Clap-to-Wake | Battery-aware `ForegroundService` (`microphone`) | `RECORD_AUDIO` + `FOREGROUND_SERVICE_MICROPHONE` | Persistent notification with 1-tap Stop & pause toggle on low battery (<15%) |

## 3. Battery & Privacy Guardrails
- **Clap Foreground Service** drops to low-power RMS polling when screen is off and automatically pauses below 15% battery (unless charging).
- All audio DSP runs **on-device**; zero raw audio leaves the phone.
- Screen captures are cropped & compressed (`≤1024px`, JPEG `0.82`) only for the single requested Vision turn and discarded immediately afterward.
- WhatsApp message replies strictly use Android's official `RemoteInput` notification action (the same API used by Android Auto and Wear OS).

## 4. Build & Sideload Steps (Android Studio)
1. Open `nova-os/companion-android/` in Android Studio.
2. Sync Gradle, connect your Android phone (USB Debugging ON), and click **Run**.
3. Grant Microphone / Notification Access / Overlay permissions selectively for the capabilities you want active.
4. Copy the generated pairing token from the companion status screen into NOVA PWA Settings (Phase 6 encrypted sync optional).
