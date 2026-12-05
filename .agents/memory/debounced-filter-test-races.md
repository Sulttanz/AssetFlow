---
name: Debounced filter test races
description: Why UI tests must wait for debounced search to reach the request before acting on the results
---

Before clicking an action that depends on the list result, wait for the request
that includes every applied filter, including the debounced search, and for
React Query to stop fetching. A visible count alone is not a reliable signal.

**Why:** The change report test showed "250 matching changes" before its 300 ms
search debounce fired because other filters already produced the same count.
The later refetch briefly cleared the total, disabled Export and swallowed the
click, so the test waited for page two until it timed out. The failure looked
like full-suite CPU contention, but it also occurred in a one-worker isolated
run, and isolating the file did not fix it.

**How to apply:** For debounced search tests, use distinct counts or assert the
settled request parameters and `queryClient.isFetching() === 0`. Before changing
worker settings for an intermittent timeout, reproduce it in isolation.
