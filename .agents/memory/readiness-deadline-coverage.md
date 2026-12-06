---
name: Readiness deadline coverage
description: Keep database health responses bounded across connection acquisition and query execution
---

Database readiness deadlines must cover both connection acquisition and query execution. A driver-level query timeout may not start until a pooled connection has completed its PostgreSQL startup exchange.

**Why:** A database endpoint can accept TCP connections but stall during PostgreSQL setup, leaving health checks waiting on the pool's longer connection timeout instead of the query timeout.

When testing a stalled Neon handshake, keep the CAB event listener off the health-check proxy (for example, use the native PostgreSQL driver for that test listener). Its separate WebSocket can otherwise be mistaken for a pending health-check handshake.

**How to apply:** When changing database health checks, enforce an outer deadline around the whole pool operation and test both a stalled startup response and a dropped established connection; verify the endpoint recovers when the fault is removed. To reproduce an in-flight Neon query, let `SELECT 1` reach PostgreSQL, pause response reads, then terminate the WebSocket. A local Neon WebSocket proxy test using PostgreSQL trust authentication must disable Neon connection pipelining, which assumes password authentication. When stalling health setup, terminate only sockets identified by the health query; closing every socket can also drop the separate PostgreSQL LISTEN connection used by CAB events.
