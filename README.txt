VERSOR — BROWSER TEST BUILD

Run from a local web server (not by opening index.html directly):
1. Extract this package.
2. In Termux, cd into the www folder.
3. Run: python -m http.server 8000
4. Open http://127.0.0.1:8000 in Chrome.

Included additions:
- One-time first-launch ads notice after the Tapwit Labs splash, with a 3-second close meter.
- Contextual run messages in the ROCKET DOWN panel.
- Session rating prompt after the second completed run, with a 4-second close meter.
- Top-left rate shortcut and rewarded-gem shortcut placeholder.
- Updated synthesized crash impact sound.

Integration limitations:
- Play Store rating URL is intentionally blank until the published listing exists.
- Google Play does not expose whether a user submitted a rating; no rating reward is offered.
- Rewarded ads are UI-only placeholders until an ad SDK/provider is integrated.
- Test package is not a signed production APK/AAB.

Layout/audio patch: top-left shortcuts rearranged; background music playback retries on mobile user gestures.

Crash-state repair: collision handler is idempotent, stops controls immediately, catches optional mission/message failures, clears feature overlays, and guarantees the ROCKET DOWN popup after 1.5 seconds while a crash checkpoint is pending.
