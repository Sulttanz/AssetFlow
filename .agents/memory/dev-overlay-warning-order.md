---
name: Development overlay warning ordering
description: Early browser warning guards and safe generation of inline scripts.
---

Install narrowly scoped browser diagnostic guards before development overlay module scripts, not from the React entry point.

**Why:** ResizeObserver delivery warnings have no Error object; the overlay converts them into a blocking unknown-runtime-error modal. An entry-point listener did not reliably prevent the overlay from receiving them.

**How to apply:** Verify the actual transformed HTML and execute the served guard, keeping real errors visible. Compile inline handlers from source rather than Function.toString(): tsx can inject private `__name` helpers into serialized functions that are undefined in the browser.
