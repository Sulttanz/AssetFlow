---
name: Replit preview framing
description: Why development responses must not send X-Frame-Options SAMEORIGIN.
---
Development responses must not send `X-Frame-Options: SAMEORIGIN`; use CSP `frame-ancestors` to allow Replit preview hosts instead. Production keeps `SAMEORIGIN` and `frame-ancestors 'self'`.

**Why:** Replit loads the dev app in a cross-origin iframe. Direct screenshots and curl can succeed while the user's preview pane is blank because the browser blocks framing.

**How to apply:** When a user's preview is blank but the app loads directly, inspect framing headers before investigating React or Vite.
