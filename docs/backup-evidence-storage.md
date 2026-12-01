# Document and backup evidence storage

AssetFlow keeps file access private behind its existing authenticated routes. New upload records retain an immutable storage reference that identifies either their private Replit App Storage object or the exact local file path used when they were written. Changing the active mode or local directory affects new uploads only; older records continue to download from their original backend and path.

## Storage modes

System administrators configure **Document & Backup Evidence Storage** in System Settings:

- **Auto** is the default. It uses Replit App Storage when a live bucket is available. If App Storage is unavailable, uploads fall back to the configured durable local path. Legacy `server/uploads` directories are read-only download sources, never new upload targets.
- **Local / Network Mount Path** never contacts cloud storage. On an on-premises Ubuntu installation, the default is `/var/lib/assetflow/uploads`. `UPLOAD_DIR` can set a different initial path; a path saved in System Settings takes precedence. NAS and Windows Server SMB/NFS shares must be mounted on Ubuntu, for example at `/mnt/assetflow-storage`.
- **Cloud Storage** requires a working Replit App Storage bucket. Saving this mode is rejected unless a temporary object can be written, read back, and deleted.

The installer creates `/var/lib/assetflow/uploads` and its `backup-evidence` subdirectory on every install or update, assigns them to `assetflow:assetflow`, and sets `UPLOAD_DIR` only when it was not already configured. Existing `/opt/assetflow/server/uploads` files are retained for read-only legacy downloads.

## Local path safety

The Test Path and Save operations require an absolute Ubuntu POSIX path. They reject relative paths, `..`, null bytes, Windows paths, and protected system/application directories. UNC paths such as `\\\\server\\share` or `//server/share` are not valid Linux paths; mount the share on Ubuntu and enter its mount point. Before a path can be saved, AssetFlow creates or verifies the directory, writes a temporary probe file, reads it back, deletes it, and reports available space.

Only system administrators can read or change these settings. A successful configuration change and its before/after values are written to the system audit log in the same database transaction as the setting update.

## Existing files and safe migration

Existing file rows are not rewritten when the active mode or path changes. Old relative paths under `server/uploads`, on-prem paths under `/opt/assetflow/server/uploads`, the configured `UPLOAD_DIR`, and previous project/backup upload directories remain read-only download sources. Do not remove an old directory simply because the active path changed: first verify every file that still references it.

For local-path changes, there is no need to copy or rewrite references merely to keep already-readable files working. New files are written to the newly selected path, while existing references continue to point to their original paths. For server replacement or multiple instances, use a persistent shared mount before selecting Local mode; a machine-local disk is not replicated by AssetFlow.

To migrate legacy **backup evidence** into App Storage:

1. Back up the database and copy the existing evidence directory. Keep the original files until post-migration downloads and a separate backup have been verified.
2. Configure a live App Storage bucket for the project. If the files are in a custom location, set `BACKUP_EVIDENCE_UPLOAD_DIR` to that evidence directory when running the migration.
3. Run `npm run migrate:backup-evidence` for a dry run. The script accepts only files contained in a configured evidence root and checks each file against its already-recorded SHA-256 digest.
4. Run `npm run migrate:backup-evidence -- --apply`. Each file is uploaded to a private object, read back, and checked against the trusted digest. Only then is that record's storage reference changed. The source file is never deleted.
5. Verify the existing application download URLs. Records without a trusted digest, with a digest mismatch, or outside the approved source roots remain unchanged and are reported as blocked. Verify those files independently or upload a new version; do not establish a trusted digest by hashing an unverified legacy file.
6. Retain the original files and database backup until the migration report and downloads have been reviewed.

The migration can be safely rerun: already-shared evidence is skipped, and an interrupted upload leaves the database pointing at the original file until the verified copy is ready.
