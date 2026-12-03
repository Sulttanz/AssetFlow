// @vitest-environment node
import express from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "@shared/schema";
import { db } from "./db";
import { hashPassword } from "./auth";
import { registerRoutes } from "./routes";

const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : null;
const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" && url &&
  ["localhost", "127.0.0.1"].includes(url.hostname) &&
  /search_path=test_full_[a-z0-9_]+/.test(url.searchParams.get("options") ?? "");

describe.runIf(Boolean(enabled))("employee access dropdown reference safety", () => {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const actorId = randomUUID();
  const roleId = randomUUID();
  const optionId = randomUUID();
  let server: Server | undefined;
  let base = "";
  let cookie = "";

  beforeAll(async () => {
    if (!url) throw new Error("Disposable PostgreSQL database required");
    const app = express();
    app.use(express.json());
    server = await registerRoutes(app);
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const username = `access-race-${suffix}`;
    const password = `temporary-${randomUUID()}`;
    await db.insert(s.users).values({
      id: actorId,
      username,
      password: await hashPassword(password),
      email: `${username}@example.test`,
      firstName: "Access",
      lastName: "Race",
    });
    await db.insert(s.roles).values({ id: roleId, name: `Access race ${suffix}` });
    for (const name of ["system_admin", "employee_update"]) {
      await db.insert(s.permissions).values({ name }).onConflictDoNothing();
      const [permission] = await db.select().from(s.permissions).where(eq(s.permissions.name, name));
      await db.insert(s.rolePermissions).values({ roleId, permissionId: permission.id });
    }
    await db.insert(s.userRoles).values({ userId: actorId, roleId });
    await db.insert(s.dropdownOptions).values({
      id: optionId, category: "access_network_vpn", value: `vpn-${suffix}`,
      label: `VPN ${suffix}`, isActive: true,
    });

    const login = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    expect(login.status).toBe(200);
    cookie = login.headers.get("set-cookie")!.split(";")[0];
  }, 60_000);

  afterAll(async () => {
    if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()));
  });

  it("rejects unsupported dropdown grants before the referenced option is removed", async () => {
    const directGrant = await fetch(`${base}/api/employees/not-used/access-rights`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        catalogSource: "dropdown", catalogItemId: optionId, accessType: "network_vpn",
        privilegeLevel: "viewer", businessJustification: "Regression check",
      }),
    });
    expect(directGrant.status).toBe(409);
    expect((await directGrant.json()).message).toMatch(/direct grants are disabled/i);

    const governedRequest = await fetch(`${base}/api/access-governance/requests`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        employeeIds: ["not-used"],
        catalogSource: "dropdown",
        catalogItemId: optionId,
        privilegeTier: "standard_user",
        grantType: "permanent",
        startDate: "2026-12-03",
        businessJustification: "Regression check for dropdown references",
      }),
    });
    expect(governedRequest.status).toBe(400);

    // The current enterprise workflow only accepts application/server targets,
    // so no concurrent dropdown-backed insert is possible through its routes.
    // Confirm removal leaves no dangling entitlement in this supported state.
    const removal = await fetch(`${base}/api/dropdowns/options/${optionId}`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(removal.status).toBe(200);
    expect(await db.select().from(s.employeeAccessRights).where(eq(s.employeeAccessRights.catalogItemId, optionId)))
      .toHaveLength(0);
    expect(await db.select().from(s.dropdownOptions).where(eq(s.dropdownOptions.id, optionId))).toHaveLength(0);
  }, 30_000);
});
