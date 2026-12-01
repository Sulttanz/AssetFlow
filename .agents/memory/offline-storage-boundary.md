---
name: Offline storage boundary
description: On-premises storage must work offline and preserve historical attachment access.
---

On-premises document and backup evidence storage must work without internet
access using Ubuntu disk directories or mounted NAS/Windows SMB/NFS shares.
Administrators enter the Ubuntu mount path, not a Windows UNC path.
Legacy upload folders are read-only compatibility sources; changing the active
storage mode or path must never relocate or delete existing files implicitly.

**Why:** The user requires fully offline Ubuntu installations and uninterrupted
historical attachment/evidence access when storage settings change.

**How to apply:** Keep local-only operations independent of cloud availability.
Retain per-file historical locations and require explicit, verified migration
before moving old data. Never weaken recorded backup-evidence digest checks to
make unverified historical files appear trusted.
