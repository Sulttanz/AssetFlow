---
name: Backup evidence digest trust
description: Trust boundary for integrity checks on backup evidence uploaded before digest recording.
---

**Rule:** Do not establish a trusted digest for pre-existing backup evidence by hashing the file at download time. If its digest is absent, block the download until the file is verified against a trusted source or re-uploaded as a new version.

**Why:** Hashing an already-stored file only records its current bytes; it cannot show that the file stayed unchanged before the digest existed. Released on-prem migration files are checksummed, so schema changes belong in a new additive migration.

**How to apply:** When extending backup evidence integrity checks, keep legacy records fail-closed and make any recovery flow explicit about independent verification. Add future schema updates in a new migration rather than editing an applied one.
