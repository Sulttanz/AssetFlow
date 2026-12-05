---
name: Real-browser idle logout checks
description: How to verify idle logout across two real tabs without waiting hours or having all tabs expire together.
---
Idle activity is shared across tabs through localStorage, so every open tab normally times out at the same moment; this hides whether the other tab was cleared by the cross-tab notice or by its own timer.

**How to apply:** run a separate dev server instance on another port with the shortest allowed idle timeout (60 s) instead of changing the main workflow. Drive a local headless Chromium over CDP; in the tab that should go idle, inject a script that moves its clock back one hour, so it ignores the other tab's activity timestamps. Keep the other tab active with real input, then stop input before the idle tab expires. To simulate a failed logout, intercept only the idle tab's logout request and fail it.

**Observed (December 2026):** after a successful logout, the other tab moved to the sign-in page before making any request of its own. After a failed logout, the other tab stayed signed in. The idle tab briefly showed the sign-in page and then returned to the dashboard because its server session was still valid.

**Why:** the simulated-channel unit tests cannot show real tab timing or BroadcastChannel delivery.
