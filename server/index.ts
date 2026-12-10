import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import type { Server } from "node:http";
import type { PoolClient } from "pg";
import { createGracefulShutdown, registerShutdownTask, stopBackgroundTasks } from "./graceful-shutdown";
import { setupVite, serveStatic, log } from "./vite";
import { startCabEventListener } from "./cab-events";
import { startContractRenewalChecker } from "./services/contract-renewal-checker";
import { startOperationalEmailAlertChecker } from "./services/operational-email-alert-checker";
import { apiErrorMiddleware } from "./api-error-handler";
import { runStartupMigrations, StartupMigrationError } from "./startup-migrations";
import { resolveServerBindAddress } from "./server-bind";
import {
  apiSecurityMiddleware,
  clearSystemDataRateLimit,
  dataMigrationRateLimit,
  securityHeaders,
} from "./security-middleware";

// Production startup logging
console.log("🚀 Starting IT Asset Management System...");
console.log(`📊 Environment: ${process.env.NODE_ENV || 'development'}`);
console.log(`🔧 Bind address: ${process.env.BIND_HOST || process.env.HOST || (process.env.ENABLE_HTTPS === "true" ? "127.0.0.1" : "0.0.0.0")}:${process.env.BIND_PORT || process.env.PORT || "5000"}`);
console.log(`💾 Database URL configured: ${!!process.env.DATABASE_URL}`);

// Process error handlers to prevent crashes
process.on('uncaughtException', (error: Error) => {
  console.error('💥 UNCAUGHT EXCEPTION:', error);
  console.error(error.stack);
  // In production, log error but don't exit immediately - let health checks handle it
  if (process.env.NODE_ENV !== 'production') {
    process.exit(1);
  }
});

process.on('unhandledRejection', (reason: any, promise: Promise<any>) => {
  console.error('💥 UNHANDLED REJECTION at:', promise);
  console.error('Reason:', reason);
  // In production, log error but don't exit immediately
  if (process.env.NODE_ENV !== 'production') {
    process.exit(1);
  }
});

let httpServer: Server | undefined;
let stopping = false;
const shutdown = createGracefulShutdown({
  server: () => httpServer,
  stopTasks: stopBackgroundTasks,
  closeDatabase: async () => {
    const { pool } = await import("./db");
    await pool.end();
  },
  exit: code => process.exit(code),
});
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    stopping = true;
    void shutdown(signal);
  });
}

const app = express();
const HEALTH_CHECK_TIMEOUT_MS = 5_000;
let readinessProbe: Promise<void> | undefined;
let pendingReadinessProbeCount = 0;

function getReadinessProbe(pool: { query: (query: { text: string; query_timeout: number }) => Promise<unknown> }) {
  if (!readinessProbe) {
    const probe = Promise.resolve()
      .then(() => {
        pendingReadinessProbeCount += 1;
        return pool.query({ text: "SELECT 1", query_timeout: HEALTH_CHECK_TIMEOUT_MS });
      })
      .then(() => undefined)
      .finally(() => {
        pendingReadinessProbeCount -= 1;
        if (readinessProbe === probe) readinessProbe = undefined;
      });
    readinessProbe = probe;
  }
  return readinessProbe;
}

app.use(securityHeaders);
app.use("/api/report-exports/xlsx", express.json({ limit: "10mb" }));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
let readinessTestPoolClients: PoolClient[] = [];
let readinessTestPoolQueries: Array<Promise<{ error?: unknown }>> = [];
if (process.env.READINESS_POOL_SATURATION_TEST === "1") {
  app.post("/api/health/test/pool-saturation", async (req, res) => {
    if (readinessTestPoolClients.length > 0) {
      return void res.status(409).json({ status: "already-saturated" });
    }

    const { pool, DATABASE_POOL_MAX } = await import("./db");
    const requestedConnections = req.body?.connections ?? DATABASE_POOL_MAX;
    if (!Number.isInteger(requestedConnections) || requestedConnections < 1 || requestedConnections > DATABASE_POOL_MAX) {
      return void res.status(400).json({ status: "invalid-connection-count" });
    }

    const clients: PoolClient[] = [];
    try {
      for (let index = 0; index < requestedConnections; index += 1) {
        clients.push(await pool.connect());
      }
      const queries = clients.map(client =>
        client.query("SELECT pg_sleep(10)").then(
          () => ({}),
          (error: unknown) => ({ error }),
        ),
      );
      readinessTestPoolClients = clients;
      readinessTestPoolQueries = queries;
      if (clients.length === DATABASE_POOL_MAX) {
        res.json({ status: "saturated", connections: clients.length });
      } else {
        res.json({
          status: "busy",
          connections: clients.length,
          availableConnections: DATABASE_POOL_MAX - clients.length,
        });
      }
    } catch (error) {
      for (const client of clients) client.release();
      throw error;
    }
  });
  app.delete("/api/health/test/pool-saturation", async (_req, res) => {
    const queryResults = await Promise.all(readinessTestPoolQueries);
    const released = readinessTestPoolClients.length;
    for (const client of readinessTestPoolClients) client.release();
    readinessTestPoolClients = [];
    readinessTestPoolQueries = [];
    const failedQuery = queryResults.find(result => result.error);
    if (failedQuery) {
      return void res.status(503).json({
        status: "query-failed",
        error: failedQuery.error instanceof Error ? failedQuery.error.message : String(failedQuery.error),
      });
    }
    res.json({ status: "released", connections: released });
  });
  app.get("/api/health/test/probe-state", async (_req, res) => {
    const { pool } = await import("./db");
    res.json({
      pendingReadinessProbes: pendingReadinessProbeCount,
      waitingPoolRequests: pool.waitingCount,
    });
  });
}
app.use("/api", apiSecurityMiddleware());
app.use("/api/data-migrations", dataMigrationRateLimit);
app.use("/api/import", dataMigrationRateLimit);
app.use("/api/system/clear-data", clearSystemDataRateLimit);
app.get("/api/health", async (_req, res) => {
  if (stopping) return void res.status(503).json({ status: "stopping" });
  try {
    const { pool } = await import("./db");
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        getReadinessProbe(pool),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error("Health check deadline exceeded")), HEALTH_CHECK_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    res.status(200).json({ status: "ok" });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      if (logLine.length > 80) {
        logLine = logLine.slice(0, 79) + "…";
      }

      log(logLine);
    }
  });

  next();
});

(async () => {
  try {
    console.log("🔧 Initializing server...");
    
    // Verify required environment variables
    if (!process.env.DATABASE_URL) {
      console.error("❌ FATAL: DATABASE_URL environment variable is not set");
      process.exit(1);
    }
    if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.trim().length < 32) {
      console.error("❌ FATAL: SESSION_SECRET must be set to at least 32 characters.");
      process.exit(1);
    }
    
    console.log("✅ Environment variables validated");

    // Fail fast before serving requests if a safe additive upgrade cannot be
    // applied. The runner uses its own ledger and excludes workspace history.
    console.log("🗃️  Applying on-prem database migrations...");
    await runStartupMigrations();
    if (stopping) return;
    const { getSystemMigrationStatus, recordAppReleaseIfUpgraded } = await import("./app-release-history");
    const migrationStatus = await getSystemMigrationStatus();
    const release = await recordAppReleaseIfUpgraded(undefined, migrationStatus.schemaMigrationCount);
    if (release) {
      console.log(`Application release recorded: ${release.fromVersion ?? "initial installation"} → ${release.toVersion}.`);
    }
    const { reconcileSystemUpdateJobAtStartup } = await import("./system-update-execution");
    const reconciledUpdate = await reconcileSystemUpdateJobAtStartup();
    if (reconciledUpdate) {
      console.log(`Self-hosted update job reconciled as ${reconciledUpdate.status}.`);
    }
    const { ensureDefaultCatalogs } = await import("./default-catalogs");
    await ensureDefaultCatalogs();
    console.log("Default service, incident, and change catalogs are ready.");
    const { syncSystemManualArticles } = await import("./knowledge-manual-sync");
    const manualSync = await syncSystemManualArticles();
    console.log(
      `System manual sync: ${manualSync.inserted} added, ${manualSync.updated} updated, ${manualSync.archived} archived, ${manualSync.unchanged} unchanged.`,
    );
    const { ensureDropdownIntegrity } = await import("./dropdown-integrity");
    const dropdownCleanup = await ensureDropdownIntegrity();
    console.log(`Dropdown integrity: ${dropdownCleanup.deleted} redundant options archived and removed.`);
    const { ensureBuiltinDropdowns } = await import("./builtin-dropdowns");
    const builtinSync = await ensureBuiltinDropdowns();
    console.log(`Built-in reference data: ${builtinSync.created} added, ${builtinSync.protectedCount} protected.`);
    if (stopping) return;
    
    // Register routes and setup authentication
    console.log("🛣️  Registering routes...");
    const server = await registerRoutes(app);
    httpServer = server;
    if (stopping) return;
    server.once("close", () => { stopping = true; });
    console.log("✅ Routes registered successfully");
    startCabEventListener();
    startContractRenewalChecker();
    startOperationalEmailAlertChecker();
    
    // Test database connectivity - non-blocking, server will start regardless
    // Database will be retried on first request if initial connection fails
    console.log("🔌 Testing database connectivity...");
    let dbConnected = false;
    
    try {
      const { db } = await import("./db");
      const { sql } = await import("drizzle-orm");
      await db.execute(sql`SELECT 1`);
      console.log("✅ Database connection successful");
      dbConnected = true;
    } catch (dbError: any) {
      console.warn("⚠️  Database not immediately available - server will start anyway");
      console.warn("   Database will be available when it wakes from hibernation");
      console.warn(`   Error: ${dbError.message || dbError}`);
    }

    // Error handling middleware
    app.use(apiErrorMiddleware);

    // Setup Vite in development or serve static files in production
    if (app.get("env") === "development") {
      console.log("🔨 Setting up Vite dev server...");
      await setupVite(app, server);
      console.log("✅ Vite dev server ready");
    } else {
      console.log("📦 Serving static files...");
      serveStatic(app);
      console.log("✅ Static files configured");
    }
    if (stopping) return;

    // BIND_* can override service binding; HOST/PORT remain supported for
    // existing Replit, container and on-prem installations. HTTPS-only
    // deployments default to loopback so Nginx remains the network edge.
    const { host, port } = resolveServerBindAddress();
    
    console.log(`🌐 Starting server on ${host}:${port}...`);
    
    server.listen({
      port,
      host,
      reusePort: true,
    }, () => {
      console.log(`✅ Server successfully started!`);
      console.log(`🚀 Listening on http://${host}:${port}`);
      console.log(`📊 Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`💾 Database: ${dbConnected ? 'Connected' : 'Pending (will connect on first request)'}`);
      log(`serving on port ${port}`);
    });

    // ── SLA Enforcement Background Job ──────────────────────────────────────
    // Runs every 5 minutes. Finds open/in_progress tickets past their SLA
    // resolution deadline and escalates priority + adds a system comment.
    const SLA_JOB_INTERVAL_MS = 5 * 60 * 1000;
    const runSlaEnforcement = async () => {
      try {
        const { db } = await import("./db");
        const { tickets, ticketComments, users, userRoles, roles } = await import("@shared/schema");
        const { eq, and, lte, notInArray, sql: drizzleSql } = await import("drizzle-orm");

        // Find a System Administrator user to attribute SLA comments to
        const [systemUser] = await db
          .select({ id: users.id })
          .from(users)
          .innerJoin(userRoles, eq(userRoles.userId, users.id))
          .innerJoin(roles, and(eq(roles.id, userRoles.roleId), eq(roles.name, "system_admin")))
          .limit(1);
        const systemAuthorId = systemUser?.id ?? null;
        if (!systemAuthorId) return; // No admin user; skip this run

        const now = new Date();
        const breachedTickets = await db
          .select({ id: tickets.id, priority: tickets.priority, slaResolutionDueAt: tickets.slaResolutionDueAt })
          .from(tickets)
          .where(
            and(
              notInArray(tickets.status, ["resolved", "closed", "cancelled"]),
              lte(tickets.slaResolutionDueAt, now)
            )
          );

        for (const t of breachedTickets) {
          // Escalate to critical if not already
          const updates: Record<string, any> = { updatedAt: now };
          if (t.priority !== "critical") updates.priority = "critical";
          await db.update(tickets).set(updates).where(eq(tickets.id, t.id));

          // Add system comment — avoid duplicates by checking for existing SLA breach comment
          const SLA_BREACH_MARKER = "⚠️ SLA Breached:";
          const existing = await db
            .select({ id: ticketComments.id, message: ticketComments.message })
            .from(ticketComments)
            .where(
              and(
                eq(ticketComments.ticketId, t.id),
                eq(ticketComments.isInternal, true)
              )
            );
          const hasSlaComment = existing.some(c => c.message?.startsWith(SLA_BREACH_MARKER));
          if (!hasSlaComment) {
            await db.insert(ticketComments).values({
              ticketId: t.id,
              authorId: systemAuthorId,
              message: `${SLA_BREACH_MARKER} This ticket has exceeded its resolution SLA deadline. Priority escalated to Critical automatically.`,
              isInternal: true,
              createdAt: now,
            });
          }
        }

        if (breachedTickets.length > 0) {
          console.log(`⏰ SLA job: escalated ${breachedTickets.length} breached ticket(s)`);
        }
      } catch (err) {
        console.error("SLA enforcement job error:", err);
      }
    };

    // Run once after 30s startup delay, then every 5 minutes
    let slaInterval: ReturnType<typeof setInterval> | undefined;
    const slaStartupTimer = setTimeout(() => {
      void runSlaEnforcement();
      slaInterval = setInterval(() => void runSlaEnforcement(), SLA_JOB_INTERVAL_MS);
    }, 30_000);
    registerShutdownTask(() => {
      clearTimeout(slaStartupTimer);
      if (slaInterval) clearInterval(slaInterval);
    });
    
    // Handle server startup errors
    server.on('error', (error: any) => {
      console.error('💥 Server error:', error);
      if (error.code === 'EADDRINUSE') {
        console.error(`❌ Port ${port} is already in use`);
      }
      process.exit(1);
    });
    
  } catch (error) {
    if (error instanceof StartupMigrationError) {
      console.error("❌ STARTUP_SCHEMA_UPGRADE_FAILED", JSON.stringify(error.diagnostic));
      // Listening is deliberately deferred until after required schema checks.
      // Exiting here keeps readiness false and gives operators a safe failure signal.
      process.exit(1);
      return;
    }
    console.error("💥 FATAL: Failed to start server:", error);
    if (error instanceof Error) {
      console.error(error.stack);
    }
    process.exit(1);
  }
})();
