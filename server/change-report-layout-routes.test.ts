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
    const layouts = new Map<string, { id: string; userId: string; name: string; fieldKeys: string[] }>();
    const create = vi.fn(async (userId: string, input: ChangeReportLayoutInput) => {
      const layout = { id: `layout-${layouts.size + 1}`, userId, ...input };
      layouts.set(layout.id, layout);
      return layout;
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
    registerChangeReportLayoutRoutes(app, requireAuth, requireItsm, {
      list: async userId => [...layouts.values()].filter(layout => layout.userId === userId),
      create,
      update,
      remove,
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
    return { request, create, update, remove };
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
});
