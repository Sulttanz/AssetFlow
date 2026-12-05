import express from "express";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerChangeReportLayoutRoutes, type ChangeReportLayoutInput } from "./change-report-layout-routes";

describe("change report layout routes", () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close(error => error ? reject(error) : resolve());
      });
      server = undefined;
    }
  });

  async function startApi() {
    const layouts = new Map<string, { id: string; userId: string; name: string; fieldKeys: string[]; scope: "personal" }>();
    const sharedLayouts = new Map<string, {
      id: string;
      userId: string;
      name: string;
      fieldKeys: string[];
      scope: "shared";
      retired: boolean;
    }>();
    const create = vi.fn(async (userId: string, input: ChangeReportLayoutInput) => {
      const layout = { id: `layout-${layouts.size + 1}`, userId, ...input, scope: "personal" as const };
      layouts.set(layout.id, layout);
      return layout;
    });
    const createShared = vi.fn(async (userId: string, input: ChangeReportLayoutInput) => {
      const layout = {
        id: `shared-${sharedLayouts.size + 1}`,
        userId,
        ...input,
        scope: "shared" as const,
        retired: false,
      };
      sharedLayouts.set(layout.id, layout);
      return layout;
    });
    const updateShared = vi.fn(async (_userId: string, id: string, input: ChangeReportLayoutInput) => {
      const current = sharedLayouts.get(id);
      if (!current || current.retired) return null;
      const layout = { ...current, ...input };
      sharedLayouts.set(id, layout);
      return layout;
    });
    const retireShared = vi.fn(async (_userId: string, id: string) => {
      const current = sharedLayouts.get(id);
      if (!current || current.retired) return false;
      sharedLayouts.set(id, { ...current, retired: true });
      return true;
    });
    const update = vi.fn(async (userId: string, id: string, input: ChangeReportLayoutInput) => {
      const current = layouts.get(id);
      if (!current || current.userId !== userId) return null;
      const layout = { ...current, ...input };
      layouts.set(id, layout);
      return layout;
    });
    const remove = vi.fn(async (userId: string, id: string) => {
      const layout = layouts.get(id);
      if (!layout || layout.userId !== userId) return false;
      return layouts.delete(id);
    });
    const app = express();
    app.use(express.json());
    const requireAuth: express.RequestHandler = (req, res, next) => {
      const userId = req.header("x-user-id");
      if (!userId) return res.status(401).json({ message: "Authentication required" });
      (req as any).user = { id: userId };
      next();
    };
    const requireItsm: express.RequestHandler = (_req, _res, next) => next();
    const requireAdmin: express.RequestHandler = (req, res, next) =>
      req.header("x-admin") === "true" ? next() : res.status(403).json({ message: "Administrator access required" });
    registerChangeReportLayoutRoutes(app, requireAuth, requireItsm, requireAdmin, {
      list: async userId => [
        ...[...layouts.values()].filter(layout => layout.userId === userId),
        ...[...sharedLayouts.values()].filter(layout => !layout.retired),
      ],
      create,
      update,
      remove,
      createShared,
      updateShared,
      retireShared,
    });
    server = app.listen(0);
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind to a TCP port");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const request = (path: string, init: RequestInit = {}, userId = "user-1") => fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(userId ? { "x-user-id": userId } : {}),
        ...(init.headers ?? {}),
      },
    });
    return { request, create, update, remove, createShared, updateShared, retireShared };
  }

  const validLayout = {
    name: "CAB summary",
    fieldKeys: ["changeNumber", "title", "risk"],
  };

  it("requires authentication and returns only layouts owned by the signed-in user", async () => {
    const { request } = await startApi();
    expect((await request("/api/reports/changes/layouts", {}, "")).status).toBe(401);

    await request("/api/reports/changes/layouts", { method: "POST", body: JSON.stringify(validLayout) });
    await request("/api/reports/changes/layouts", {
      method: "POST",
      body: JSON.stringify({ ...validLayout, name: "Other user's layout" }),
    }, "user-2");

    const response = await request("/api/reports/changes/layouts");
    expect(await response.json()).toMatchObject([{ name: "CAB summary", fieldKeys: validLayout.fieldKeys }]);
  });

  it("validates layout names and field selections before saving", async () => {
    const { request, create } = await startApi();
    for (const invalid of [
      { ...validLayout, name: "  " },
      { ...validLayout, name: "x".repeat(81) },
      { ...validLayout, fieldKeys: [] },
      { ...validLayout, fieldKeys: ["title", "title"] },
      { ...validLayout, fieldKeys: ["notAField"] },
    ]) {
      expect((await request("/api/reports/changes/layouts", {
        method: "POST",
        body: JSON.stringify(invalid),
      })).status).toBe(400);
    }
    expect(create).not.toHaveBeenCalled();
  });

  it("updates and deletes only layouts owned by the current user", async () => {
    const { request, update, remove } = await startApi();
    const created = await request("/api/reports/changes/layouts", {
      method: "POST",
      body: JSON.stringify(validLayout),
    });
    const layout = await created.json() as { id: string };

    expect((await request(`/api/reports/changes/layouts/${layout.id}`, {
      method: "PUT",
      body: JSON.stringify({ name: "Updated", fieldKeys: ["title", "changeNumber"] }),
    }, "user-2")).status).toBe(404);
    expect(update).toHaveBeenCalledWith("user-2", layout.id, {
      name: "Updated",
      fieldKeys: ["title", "changeNumber"],
    });

    expect((await request(`/api/reports/changes/layouts/${layout.id}`, {
      method: "PUT",
      body: JSON.stringify({ name: "Updated", fieldKeys: ["title", "changeNumber"] }),
    })).status).toBe(200);
    expect((await request(`/api/reports/changes/layouts/${layout.id}`, {
      method: "DELETE",
    }, "user-2")).status).toBe(404);
    expect((await request(`/api/reports/changes/layouts/${layout.id}`, {
      method: "DELETE",
    })).status).toBe(204);
    expect(remove).toHaveBeenCalledWith("user-1", layout.id);
  });

  it("returns a clear conflict when a save or rename hits a unique-name race", async () => {
    const { request, create, update } = await startApi();
    const uniqueViolation = Object.assign(new Error("duplicate key"), { code: "23505" });
    create.mockRejectedValueOnce(uniqueViolation);

    const createResponse = await request("/api/reports/changes/layouts", {
      method: "POST",
      body: JSON.stringify(validLayout),
    });
    expect(createResponse.status).toBe(409);
    expect(await createResponse.json()).toEqual({ message: "A layout with that name already exists." });

    const existing = await request("/api/reports/changes/layouts", {
      method: "POST",
      body: JSON.stringify(validLayout),
    });
    const layout = await existing.json() as { id: string };
    update.mockRejectedValueOnce(uniqueViolation);

    const updateResponse = await request(`/api/reports/changes/layouts/${layout.id}`, {
      method: "PUT",
      body: JSON.stringify({ ...validLayout, name: "Conflicting name" }),
    });
    expect(updateResponse.status).toBe(409);
    expect(await updateResponse.json()).toEqual({ message: "A layout with that name already exists." });
  });

  it("lets administrators publish and retire shared layouts without exposing other private layouts", async () => {
    const { request, createShared, updateShared, retireShared } = await startApi();
    const privateOneResponse = await request("/api/reports/changes/layouts", {
      method: "POST",
      body: JSON.stringify({ ...validLayout, name: "Private one" }),
    });
    const privateOne = await privateOneResponse.json() as { id: string };
    const privateTwoResponse = await request("/api/reports/changes/layouts", {
      method: "POST",
      body: JSON.stringify({ ...validLayout, name: "Private two" }),
    }, "user-2");
    const privateTwo = await privateTwoResponse.json() as { id: string };

    expect((await request("/api/reports/changes/layouts/shared", {
      method: "POST",
      body: JSON.stringify(validLayout),
    })).status).toBe(403);

    const publishedResponse = await request("/api/reports/changes/layouts/shared", {
      method: "POST",
      body: JSON.stringify(validLayout),
      headers: { "x-admin": "true" },
    });
    expect(publishedResponse.status).toBe(201);
    const published = await publishedResponse.json() as { id: string; scope: string };
    expect(published.scope).toBe("shared");
    expect(createShared).toHaveBeenCalledWith("user-1", validLayout);

    const teammateLayouts = await (await request("/api/reports/changes/layouts", {}, "user-2")).json() as Array<{
      id: string;
      scope: string;
    }>;
    expect(teammateLayouts.map(layout => layout.id)).toEqual([privateTwo.id, published.id]);
    expect(teammateLayouts.find(layout => layout.id === published.id)?.scope).toBe("shared");
    expect(teammateLayouts.some(layout => layout.id === privateOne.id)).toBe(false);

    expect((await request(`/api/reports/changes/layouts/shared/${published.id}`, {
      method: "PUT",
      body: JSON.stringify({ ...validLayout, name: "Updated shared" }),
    })).status).toBe(403);
    expect((await request(`/api/reports/changes/layouts/shared/${published.id}`, {
      method: "DELETE",
    })).status).toBe(403);
    expect(updateShared).not.toHaveBeenCalled();
    expect(retireShared).not.toHaveBeenCalled();

    const updatedResponse = await request(`/api/reports/changes/layouts/shared/${published.id}`, {
      method: "PUT",
      body: JSON.stringify({ ...validLayout, name: "Updated shared" }),
      headers: { "x-admin": "true" },
    });
    expect(updatedResponse.status).toBe(200);
    expect(await updatedResponse.json()).toMatchObject({
      id: published.id,
      name: "Updated shared",
      scope: "shared",
    });
    expect(updateShared).toHaveBeenCalledWith("user-1", published.id, {
      name: "Updated shared",
      fieldKeys: validLayout.fieldKeys,
    });

    expect((await request(`/api/reports/changes/layouts/${privateTwo.id}`, {
      method: "PUT",
      body: JSON.stringify({ ...validLayout, name: "Admin cannot edit this" }),
      headers: { "x-admin": "true" },
    })).status).toBe(404);

    expect((await request(`/api/reports/changes/layouts/shared/${published.id}`, {
      method: "DELETE",
      headers: { "x-admin": "true" },
    })).status).toBe(204);
    expect(retireShared).toHaveBeenCalledWith("user-1", published.id);
    const afterRetirement = await (await request("/api/reports/changes/layouts", {}, "user-2")).json() as Array<{
      id: string;
    }>;
    expect(afterRetirement.map(layout => layout.id)).toEqual([privateTwo.id]);
    const ownerLayouts = await (await request("/api/reports/changes/layouts")).json() as Array<{ id: string }>;
    expect(ownerLayouts.map(layout => layout.id)).toEqual([privateOne.id]);
  });
});
