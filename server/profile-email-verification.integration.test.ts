// @vitest-environment node
import express from "express";
import type { Server } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { users } from "@shared/schema";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const integrationEnabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1";

vi.mock("./auth", async importOriginal => {
  const actual = await importOriginal<typeof import("./auth")>();
  return {
    ...actual,
    setupAuth: (app: express.Express) => app.use((req, _res, next) => {
      const id = req.get("x-test-user");
      if (id) {
        req.user = { id, username: id } as any;
        req.isAuthenticated = (() => true) as any;
      }
      next();
    }),
    requireAuth: (req: express.Request, res: express.Response, next: express.NextFunction) =>
      req.isAuthenticated?.() ? next() : res.sendStatus(401),
    requirePermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
    requireAnyPermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  };
});

describe.runIf(integrationEnabled)("profile email verification concurrent claims", () => {
  const originalDatabaseUrl = process.env.DATABASE_URL!;
  const schemaName = `test_profile_email_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const accountIds = [randomUUID(), randomUUID()];
  const priorEmails = ["prior-one@example.test", "prior-two@example.test"];
  const rawTokens = [
    `${randomUUID()}-${randomUUID()}-verification-token-one`,
    `${randomUUID()}-${randomUUID()}-verification-token-two`,
  ];
  const tokenHashes = rawTokens.map(token => createHash("sha256").update(token).digest("hex"));
  let setupPool: Pool;
  let appPool: Pool;
  let db: typeof import("./db").db;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const url = new URL(originalDatabaseUrl);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) ||
        !url.searchParams.get("options")?.includes("test_full_")) {
      throw new Error("Profile email verification integration tests require the disposable full-suite database.");
    }
    setupPool = new Pool({ connectionString: originalDatabaseUrl });
    const setupClient = await setupPool.connect();
    try {
      await initializeTestSchema(setupClient, schemaName);
    } finally {
      setupClient.release();
    }

    process.env.DATABASE_URL = testDatabaseUrlForSchema(originalDatabaseUrl, schemaName);
    ({ db, pool: appPool } = await import("./db"));
    await db.insert(users).values(accountIds.map((id, index) => ({
      id,
      username: `email-race-${id}`,
      email: priorEmails[index],
      pendingEmail: index === 0 ? "Shared@Example.test" : " shared@example.TEST ",
      emailVerificationTokenHash: tokenHashes[index],
      emailVerificationExpiresAt: new Date(Date.now() + 60_000),
      password: "not-a-login-credential",
      firstName: "Race",
      lastName: `Account ${index + 1}`,
    })));

    const app = express();
    app.use(express.json());
    server = await (await import("./routes")).registerRoutes(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP test listener");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 60_000);

  afterAll(async () => {
    if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    if (appPool) await appPool.end();
    process.env.DATABASE_URL = originalDatabaseUrl;
    if (setupPool) {
      await setupPool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      await setupPool.end();
    }
  });

  it("lets one concurrent claimant win and leaves the other active email unchanged", async () => {
    const responses = await Promise.all(rawTokens.map(token => fetch(
      `${baseUrl}/api/profile/email-verification/confirm`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      },
    )));
    const outcomes = await Promise.all(responses.map(async response => ({
      status: response.status,
      body: await response.json(),
    })));

    expect(outcomes.map(result => result.status).sort()).toEqual([200, 409]);
    expect(outcomes.find(result => result.status === 409)?.body)
      .toMatchObject({ message: "That email address is already used by another account." });

    const rows = await Promise.all(accountIds.map(async id => {
      const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
      return row;
    }));
    const winnerIndex = rows.findIndex(row => row.email === "shared@example.test");
    expect(winnerIndex).toBeGreaterThanOrEqual(0);
    expect(rows[1 - winnerIndex]?.email).toBe(priorEmails[1 - winnerIndex]);
  }, 30_000);
});
