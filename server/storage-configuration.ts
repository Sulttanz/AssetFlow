import type { Express, Request, RequestHandler, Response } from "express";
import { randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { auditLogs, systemSettings } from "@shared/schema";
import { db } from "./db";
import {
  appStorageBackupEvidenceStore,
} from "./backup-evidence-storage";
import {
  canonicalizeStoragePath,
  isLegacyUploadPath,
  probeStoragePath,
  resolveDefaultUploadRoot,
  type StoragePathProbe,
} from "./storage-paths";

export type DocumentStorageMode = "auto" | "local" | "cloud";
export type StorageBackend = "local" | "cloud" | "unavailable";

const MODE_SETTING = "document_storage_mode";
const PATH_SETTING = "document_storage_local_path";
const settingKeys = [MODE_SETTING, PATH_SETTING];
const modeSchema = z.enum(["auto", "local", "cloud"]);
const saveSchema = z.object({
  mode: modeSchema,
  localPath: z.string().min(1).max(4096),
}).strict();
const testPathSchema = z.object({ localPath: z.string().min(1).max(4096) }).strict();
const cloudProbeTtlMs = 10_000;
const cloudProbeObjectPrefix = "assetflow-uploads/storage-probes/";

export type StorageConfiguration = {
  mode: DocumentStorageMode;
  localPath: string;
  localPathSource: "saved" | "environment" | "default";
};

export type StorageConfigurationStatus = {
  mode: DocumentStorageMode;
  localPath: string;
  effectiveBackend: StorageBackend;
  resolvedPath: string | null;
  freeBytes: number | null;
  totalBytes: number | null;
  cloudAvailable: boolean;
  localPathAvailable: boolean;
};

let cloudProbeCache: { checkedAt: number; available: boolean } | undefined;
let cloudProbeInFlight: Promise<boolean> | undefined;

function defaultLocalPath(): { path: string; source: "environment" | "default" } {
  const envPath = process.env.UPLOAD_DIR?.trim();
  const path = resolveDefaultUploadRoot(envPath);
  return {
    path,
    source: envPath && !isLegacyUploadPath(envPath) ? "environment" : "default",
  };
}

async function rawConfiguration(executor: any = db): Promise<StorageConfiguration> {
  const rows = await executor.select({
    key: systemSettings.key,
    value: systemSettings.value,
  }).from(systemSettings).where(inArray(systemSettings.key, settingKeys));
  const settings = new Map<string, string | null>(
    rows.map((row: { key: string; value: string | null }) => [row.key, row.value] as [string, string | null]),
  );
  const savedPath = settings.get(PATH_SETTING);
  const fallback = defaultLocalPath();
  return {
    mode: modeSchema.parse(settings.get(MODE_SETTING) ?? "auto"),
    localPath: canonicalizeStoragePath(savedPath ?? fallback.path),
    localPathSource: savedPath ? "saved" : fallback.source,
  };
}

export async function getStorageConfigurationForFiles(): Promise<StorageConfiguration> {
  return rawConfiguration();
}

export async function getDocumentStorageConfiguration(): Promise<Pick<StorageConfiguration, "mode" | "localPath">> {
  const { mode, localPath } = await rawConfiguration();
  return { mode, localPath };
}

async function probeAppStorageUncached(timeoutMs: number): Promise<boolean> {
  const objectName = `${cloudProbeObjectPrefix}${randomUUID()}.txt`;
  const contents = Buffer.from(randomUUID(), "utf8");
  let reference: string | undefined;
  const operation = (async () => {
    try {
      reference = await appStorageBackupEvidenceStore.upload(objectName, contents);
      const stored = await appStorageBackupEvidenceStore.download(reference);
      if (!stored.equals(contents)) return false;
      await appStorageBackupEvidenceStore.delete(reference);
      reference = undefined;
      return true;
    } catch {
      return false;
    } finally {
      if (reference) await appStorageBackupEvidenceStore.delete(reference).catch(() => {});
    }
  })();

  return new Promise<boolean>(resolve => {
    const timeout = setTimeout(() => resolve(false), timeoutMs);
    operation.then(result => {
      clearTimeout(timeout);
      resolve(result);
    }, () => {
      clearTimeout(timeout);
      resolve(false);
    });
  });
}

export async function probeAppStorage(options: { force?: boolean; timeoutMs?: number } = {}): Promise<boolean> {
  const now = Date.now();
  if (!options.force && cloudProbeCache && now - cloudProbeCache.checkedAt < cloudProbeTtlMs) {
    return cloudProbeCache.available;
  }
  if (cloudProbeInFlight) return cloudProbeInFlight;

  cloudProbeInFlight = probeAppStorageUncached(options.timeoutMs ?? 2500);
  try {
    const available = await cloudProbeInFlight;
    cloudProbeCache = { checkedAt: Date.now(), available };
    return available;
  } finally {
    cloudProbeInFlight = undefined;
  }
}

export async function getLocalStoragePathCandidates(configuration: StorageConfiguration): Promise<string[]> {
  const candidates = [configuration.localPath];
  if (configuration.localPathSource !== "saved") {
    const envPath = process.env.UPLOAD_DIR?.trim();
    if (envPath && !isLegacyUploadPath(envPath)) candidates.push(canonicalizeStoragePath(envPath));
  }
  return Array.from(new Set(candidates));
}

async function probeFirstAvailableLocalPath(configuration: StorageConfiguration): Promise<StoragePathProbe | null> {
  for (const candidate of await getLocalStoragePathCandidates(configuration)) {
    try {
      return await probeStoragePath(candidate);
    } catch {
      // Only approved durable roots are write candidates; legacy roots are read-only.
    }
  }
  return null;
}

export async function getStorageConfigurationStatus(): Promise<StorageConfigurationStatus> {
  const configuration = await rawConfiguration();
  const cloudAvailable = configuration.mode === "local" ? false : await probeAppStorage();
  const localProbe = configuration.mode === "cloud" && cloudAvailable
    ? null
    : await probeFirstAvailableLocalPath(configuration);
  const effectiveBackend: StorageBackend = configuration.mode === "cloud"
    ? cloudAvailable ? "cloud" : "unavailable"
    : configuration.mode === "local"
      ? localProbe ? "local" : "unavailable"
      : cloudAvailable ? "cloud" : localProbe ? "local" : "unavailable";

  return {
    mode: configuration.mode,
    localPath: configuration.localPath,
    effectiveBackend,
    resolvedPath: effectiveBackend === "local" ? localProbe?.path ?? null : null,
    freeBytes: effectiveBackend === "local" ? localProbe?.freeBytes ?? null : null,
    totalBytes: effectiveBackend === "local" ? localProbe?.totalBytes ?? null : null,
    cloudAvailable,
    localPathAvailable: Boolean(localProbe),
  };
}

export async function saveDocumentStorageConfiguration(
  input: z.infer<typeof saveSchema>,
  actor: { id: string; ipAddress?: string | null; userAgent?: string | null },
  checkCloudAvailability: typeof probeAppStorage = probeAppStorage,
): Promise<StorageConfigurationStatus> {
  const { path: localPath } = await probeStoragePath(canonicalizeStoragePath(input.localPath));
  if (input.mode === "cloud" && !await checkCloudAvailability({ force: true, timeoutMs: 5000 })) {
    throw Object.assign(new Error("Cloud Storage is unavailable. Configure a live Replit App Storage bucket before selecting Cloud Storage."), { status: 409 });
  }

  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(3174891, 5217)`);
    const current = await rawConfiguration(tx);
    const before = { mode: current.mode, localPath: current.localPath };
    const after = { mode: input.mode, localPath };
    if (before.mode === after.mode && before.localPath === after.localPath) return;

    const timestamp = new Date();
    for (const [key, value] of [
      [MODE_SETTING, after.mode],
      [PATH_SETTING, after.localPath],
    ] as const) {
      await tx.insert(systemSettings).values({
        key,
        value,
        description: key === MODE_SETTING ? "Document and backup evidence storage mode" : "Local document storage root",
        category: "system",
        updatedAt: timestamp,
        updatedBy: actor.id,
      }).onConflictDoUpdate({
        target: systemSettings.key,
        set: { value, updatedAt: timestamp, updatedBy: actor.id },
      });
    }

    await tx.insert(auditLogs).values({
      userId: actor.id,
      action: "UPDATE",
      tableName: "system_settings",
      recordId: "document-storage",
      recordName: "Document & Backup Evidence Storage",
      oldValues: JSON.stringify(before),
      newValues: JSON.stringify(after),
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
    });
  });

  // Cloud mode was just saved only after a successful live write/read/delete
  // probe. Reuse that result for the response instead of immediately probing
  // again and reporting a transient second-probe failure after saving.
  cloudProbeCache = input.mode === "cloud"
    ? { checkedAt: Date.now(), available: true }
    : undefined;
  return getStorageConfigurationStatus();
}

function respondStorageError(res: Response, error: unknown, fallback: string) {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ message: "Invalid storage settings", errors: error.issues });
  }
  const status = Number((error as any)?.status);
  if (status >= 400 && status < 600) {
    return res.status(status).json({ message: error instanceof Error ? error.message : fallback });
  }
  return res.status(500).json({ message: fallback });
}

export function registerStorageConfigurationRoutes(
  app: Express,
  requireAuth: RequestHandler,
  requireSystemAdministrator: RequestHandler,
) {
  app.get("/api/system-settings/storage", requireAuth, requireSystemAdministrator, async (_req, res) => {
    try {
      res.json(await getStorageConfigurationStatus());
    } catch (error) {
      respondStorageError(res, error, "Could not read document storage status");
    }
  });

  app.post("/api/system-settings/storage/test-path", requireAuth, requireSystemAdministrator, async (req, res) => {
    try {
      const { localPath } = testPathSchema.parse(req.body);
      res.json(await probeStoragePath(localPath));
    } catch (error) {
      respondStorageError(res, error, "Could not verify the local storage path");
    }
  });

  app.put("/api/system-settings/storage", requireAuth, requireSystemAdministrator, async (req, res) => {
    try {
      const input = saveSchema.parse(req.body);
      if (!req.user?.id) return res.status(401).json({ message: "Authentication required" });
      res.json(await saveDocumentStorageConfiguration(input, {
        id: req.user.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      }));
    } catch (error) {
      respondStorageError(res, error, "Could not save document storage settings");
    }
  });
}
