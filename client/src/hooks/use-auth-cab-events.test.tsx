import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Route } from "wouter";
import { AuthProvider, useAuth } from "./use-auth";
import * as idleTimeout from "@/lib/idle-timeout";
import {
  apiRequest,
  getQueryFn,
  queryClient,
  subscribeToSessionRevocation,
} from "@/lib/queryClient";
import { ProtectedRoute } from "@/lib/protected-route";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/use-modules", () => ({
  useModules: () => ({
    isModuleEnabled: () => true,
    isLoading: false,
    modules: [],
  }),
}));

class FakeEventSource extends EventTarget {
  static instances: FakeEventSource[] = [];
  close = vi.fn();
  constructor(public url: string) {
    super();
    FakeEventSource.instances.push(this);
  }
}

class FakeBroadcastChannel extends EventTarget {
  static instances: FakeBroadcastChannel[] = [];
  onmessage: ((this: BroadcastChannel, ev: MessageEvent) => unknown) | null = null;
  onmessageerror: ((this: BroadcastChannel, ev: MessageEvent) => unknown) | null = null;
  postedMessages: unknown[] = [];
  closed = false;

  constructor(public name: string) {
    super();
    FakeBroadcastChannel.instances.push(this);
  }

  postMessage(data: unknown) {
    this.postedMessages.push(data);
    for (const peer of FakeBroadcastChannel.instances) {
      if (peer === this || peer.closed || peer.name !== this.name) continue;
      queueMicrotask(() => peer.dispatchEvent(new MessageEvent("message", { data })));
    }
  }

  close() {
    this.closed = true;
  }
}

function response(status: number, body?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    json: async () => body,
    text: async () => "",
  } as Response;
}

function renderAuthWithStream(showCabPauseState = false) {
  vi.stubGlobal("EventSource", FakeEventSource);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>{showCabPauseState ? <CabPauseState /> : <div />}</AuthProvider>
    </QueryClientProvider>,
  );
  return FakeEventSource.instances[0];
}

function PrivatePage() {
  const { data } = useQuery<{ secret: string }>({ queryKey: ["/api/private"] });
  return <div>{data?.secret}</div>;
}

function LogoutButton() {
  const { logoutMutation } = useAuth();
  return <button onClick={() => logoutMutation.mutate()}>Log out</button>;
}

function LoginButton() {
  const { loginMutation } = useAuth();
  return <button onClick={() => loginMutation.mutate({ username: "alice", password: "correct-password" })}>Log in</button>;
}

function LoginAsBobButton() {
  const { loginMutation } = useAuth();
  return <button onClick={() => loginMutation.mutate({ username: "bob", password: "correct-password" })}>Log in as Bob</button>;
}

function AuthStatus() {
  const { user } = useAuth();
  return <div>{user ? "Signed in" : "Signed out"}</div>;
}

function CabPauseState() {
  const { cabAlertStatus } = useAuth();
  return <div data-testid="cab-pause-state">{cabAlertStatus}</div>;
}

async function flushAsyncWork() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

function dispatchPageShow(persisted: boolean) {
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: persisted });
  act(() => window.dispatchEvent(event));
}

afterEach(() => {
  cleanup();
  queryClient.clear();
  window.localStorage.removeItem("assetflow:session-revoked");
  window.history.replaceState({}, "", "/");
  FakeEventSource.instances = [];
  for (const channel of FakeBroadcastChannel.instances) channel.close();
  FakeBroadcastChannel.instances = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("uses the server idle policy and renews active readers before a short window expires", async () => {
  vi.useFakeTimers();
  const sessionUser = { id: "alice", isActive: true, sessionIdleTimeoutMs: 90_000 };
  queryClient.setQueryData(["/api/user"], sessionUser);
  vi.stubGlobal("EventSource", FakeEventSource);
  const fetchSession = vi.fn().mockResolvedValue(response(200, sessionUser));
  vi.stubGlobal("fetch", fetchSession);
  const install = vi.spyOn(idleTimeout, "installIdleLogout");
  render(<QueryClientProvider client={queryClient}><AuthProvider><div /></AuthProvider></QueryClientProvider>);
  expect(install).toHaveBeenCalledWith(
    expect.any(Function), 90_000, expect.any(Function), "assetflow_activity_alice",
  );
  vi.advanceTimersByTime(31_000);
  window.dispatchEvent(new Event("keydown"));
  await flushAsyncWork();
  expect(fetchSession).toHaveBeenCalledWith(
    "/api/user", expect.objectContaining({ method: "GET", credentials: "include" }),
  );
});

it("refreshes both CAB views on events and reconnects, and closes on sign-out", async () => {
  const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
  renderAuthWithStream();
  await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
  const stream = FakeEventSource.instances[0];
  expect(stream.url).toBe("/api/changes/events");

  stream.dispatchEvent(new Event("cab-change"));
  stream.dispatchEvent(new Event("open"));
  expect(invalidate.mock.calls.map(([options]) => options?.queryKey)).toEqual([
    ["/api/changes"], ["/api/alerts"],
    ["/api/changes"], ["/api/alerts"],
  ]);

  queryClient.setQueryData(["/api/user"], null);
  await waitFor(() => expect(stream.close).toHaveBeenCalledOnce());
  stream.dispatchEvent(new Event("cab-change"));
  expect(invalidate).toHaveBeenCalledTimes(4);
});

it("refreshes the cached user on stream failure and stops retrying after sign-out", async () => {
  const fetchUser = vi.fn().mockResolvedValue(response(401));
  vi.stubGlobal("fetch", fetchUser);
  const stream = renderAuthWithStream();
  stream.dispatchEvent(new Event("error"));

  await waitFor(() => expect(stream.close).toHaveBeenCalled());
  expect(fetchUser).toHaveBeenCalledWith("/api/user", expect.objectContaining({
    method: "GET",
    credentials: "include",
  }));
  expect(queryClient.getQueryData(["/api/user"])).toBeNull();
  expect(FakeEventSource.instances).toHaveLength(1);
});

it("signs out and hides an open protected page when its API request is unauthorized", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(401)));
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "private page data" });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText("private page data")).toBeTruthy();

  await act(async () => {
    await expect(
      queryClient.fetchQuery({
        queryKey: ["/api/private"],
        queryFn: getQueryFn({ on401: "throw" }),
        staleTime: 0,
      }),
    ).rejects.toThrow("CancelledError");
  });

  await waitFor(() => expect(queryClient.getQueryData(["/api/user"])).toBeNull());
  expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();
  expect(screen.queryByText("private page data")).toBeNull();
  expect(screen.getByText("Sign-in page")).toBeTruthy();
});

it("signs out and redirects when the Executive Dashboard snapshot request returns 401", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(401)));
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/dashboard/executive", { days: 30 }], { presence: { activeUsersNow: 3 } });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );

  await act(async () => {
    await expect(apiRequest("GET", "/api/dashboard/executive?days=30")).rejects.toThrow("401:");
  });

  await waitFor(() => {
    expect(queryClient.getQueryData(["/api/user"])).toBeNull();
    expect(queryClient.getQueryData(["/api/dashboard/executive", { days: 30 }])).toBeUndefined();
    expect(screen.getByText("Sign-in page")).toBeTruthy();
  });
});

it("signs out and hides an open protected page when an idle session is revoked", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  const fetchSession = vi.fn().mockResolvedValue(response(401));
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "private page data" });
  const intervalSpy = vi.spyOn(globalThis, "setInterval");

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText("private page data")).toBeTruthy();

  const sessionCheck = intervalSpy.mock.calls
    .find(([, delay]) => delay === 5 * 60_000)?.[0];
  await act(async () => {
    if (typeof sessionCheck === "function") sessionCheck();
    await flushAsyncWork();
  });
  await flushAsyncWork();

  expect(typeof sessionCheck).toBe("function");
  expect(fetchSession).toHaveBeenCalledWith("/api/user", { credentials: "include" });
  expect(queryClient.getQueryData(["/api/user"])).toBeNull();
  expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();
  await waitFor(() => {
    expect(screen.queryByText("private page data")).toBeNull();
    expect(screen.getByText("Sign-in page")).toBeTruthy();
  });
});

it("clears the matching session in other tabs after a confirmed revocation", async () => {
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);

  const aliceTabClient = new QueryClient();
  const aliceTabChannel = new FakeBroadcastChannel("session-revoked");
  aliceTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  aliceTabClient.setQueryData(["/api/private"], { secret: "alice private data" });
  const unsubscribeAlice = subscribeToSessionRevocation(aliceTabClient, aliceTabChannel);

  const bobTabClient = new QueryClient();
  const bobTabChannel = new FakeBroadcastChannel("session-revoked");
  bobTabClient.setQueryData(["/api/user"], { id: "bob", isActive: true });
  bobTabClient.setQueryData(["/api/private"], { secret: "bob private data" });
  const unsubscribeBob = subscribeToSessionRevocation(bobTabClient, bobTabChannel);

  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "revoked tab data" });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(401)));

  await expect(apiRequest("GET", "/api/private")).rejects.toThrow("401:");

  await waitFor(() => {
    expect(aliceTabClient.getQueryData(["/api/user"])).toBeNull();
    expect(aliceTabClient.getQueryData(["/api/private"])).toBeUndefined();
  });
  expect(bobTabClient.getQueryData(["/api/user"])).toEqual({
    id: "bob",
    isActive: true,
  });
  expect(bobTabClient.getQueryData(["/api/private"])).toEqual({
    secret: "bob private data",
  });
  expect(FakeBroadcastChannel.instances.flatMap((channel) => channel.postedMessages)).toEqual([
    { type: "session-revoked", userId: "alice" },
  ]);

  unsubscribeAlice();
  unsubscribeBob();
});

it("clears private data in other tabs through storage when BroadcastChannel is unavailable", async () => {
  vi.stubGlobal("BroadcastChannel", undefined);

  const otherTabClient = new QueryClient();
  otherTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  otherTabClient.setQueryData(["/api/private"], { secret: "other tab private data" });
  const unsubscribe = subscribeToSessionRevocation(otherTabClient);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "current tab private data" });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(401)));

  await expect(apiRequest("GET", "/api/private")).rejects.toThrow("401:");

  const marker = window.localStorage.getItem("assetflow:session-revoked");
  expect(marker).toMatch(/^revoked:[a-z0-9]+:[a-z0-9]+$/);
  expect(marker).not.toContain("alice");
  expect(marker).not.toContain("private");
  expect(FakeBroadcastChannel.instances).toHaveLength(0);
  expect(queryClient.getQueryData(["/api/user"])).toBeNull();
  expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();

  act(() => {
    window.dispatchEvent(new StorageEvent("storage", {
      key: "assetflow:session-revoked",
      newValue: marker,
    }));
  });

  expect(otherTabClient.getQueryData(["/api/user"])).toBeNull();
  expect(otherTabClient.getQueryData(["/api/private"])).toBeUndefined();
  unsubscribe();
});

it("clears private data through storage when BroadcastChannel construction throws", async () => {
  // Earlier tests may leave the shared test channel cached after its API is
  // stubbed away. Close that cached instance before simulating constructor failure.
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  const closeCachedChannel = subscribeToSessionRevocation(new QueryClient());
  closeCachedChannel();
  FakeBroadcastChannel.instances = [];

  let constructorCalls = 0;
  class ThrowingBroadcastChannel {
    constructor() {
      constructorCalls++;
      throw new Error("BroadcastChannel initialization failed");
    }
  }
  vi.stubGlobal("BroadcastChannel", ThrowingBroadcastChannel);

  const otherTabClient = new QueryClient();
  otherTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  otherTabClient.setQueryData(["/api/private"], { secret: "other tab private data" });
  const unsubscribe = subscribeToSessionRevocation(otherTabClient);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "current tab private data" });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(401)));

  await expect(apiRequest("GET", "/api/private")).rejects.toThrow("401:");

  const marker = window.localStorage.getItem("assetflow:session-revoked");
  expect(marker).toMatch(/^revoked:[a-z0-9]+:[a-z0-9]+$/);
  expect(constructorCalls).toBeGreaterThanOrEqual(2);
  expect(queryClient.getQueryData(["/api/user"])).toBeNull();
  expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();

  act(() => {
    window.dispatchEvent(new StorageEvent("storage", {
      key: "assetflow:session-revoked",
      newValue: marker,
    }));
  });
  expect(otherTabClient.getQueryData(["/api/user"])).toBeNull();
  expect(otherTabClient.getQueryData(["/api/private"])).toBeUndefined();

  unsubscribe();
});

it("notifies other tabs only after a manual logout succeeds", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  const otherTabClient = new QueryClient();
  otherTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  otherTabClient.setQueryData(["/api/private"], { secret: "other tab data" });
  const otherTabChannel = new FakeBroadcastChannel("session-revoked");
  const unsubscribe = subscribeToSessionRevocation(otherTabClient, otherTabChannel);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "current tab data" });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) =>
    Promise.resolve(response(url === "/api/logout" ? 200 : 401)),
  ));

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><LogoutButton /></AuthProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Log out" }));

  await waitFor(() => {
    expect(otherTabClient.getQueryData(["/api/user"])).toBeNull();
    expect(otherTabClient.getQueryData(["/api/private"])).toBeUndefined();
  });
  expect(queryClient.getQueryData(["/api/user"])).toBeNull();
  expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();

  unsubscribe();
});

it.each(["manual logout", "cross-tab logout"])(
  "does not restore a signed-out account when an earlier session check returns after %s",
  async (logoutKind) => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  let resolveLateSession!: (value: Response) => void;
  const lateSessionCheck = new Promise<Response>((resolve) => {
    resolveLateSession = resolve;
  });
  const fetchSession = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/user") return lateSessionCheck;
    if (url === "/api/logout") return Promise.resolve(response(200));
    return Promise.resolve(response(200, {}));
  });
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "alice private data" });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AuthStatus />
        <LogoutButton />
      </AuthProvider>
    </QueryClientProvider>,
  );

  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(fetchSession).toHaveBeenCalledWith("/api/user", { credentials: "include" }));
  expect(queryClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });

  if (logoutKind === "manual logout") {
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
  } else {
    const sender = new FakeBroadcastChannel("session-revoked");
    act(() => sender.postMessage({ type: "session-revoked", userId: "alice" }));
  }
  await waitFor(() => {
    expect(screen.getByText("Signed out")).toBeTruthy();
    expect(queryClient.getQueryData(["/api/user"])).toBeNull();
    expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();
  });

  await act(async () => {
    resolveLateSession(response(200, { id: "alice", isActive: true }));
    await flushAsyncWork();
  });

  expect(queryClient.getQueryData(["/api/user"])).toBeNull();
  expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();
  expect(screen.getByText("Signed out")).toBeTruthy();
});

it.each(["response", "response body"])(
  "keeps the new account when an earlier session check's %s returns late",
  async (delayedPart) => {
  vi.stubGlobal("EventSource", FakeEventSource);
  let resolveLateSession!: (value: Response) => void;
  const lateSessionCheck = new Promise<Response>((resolve) => {
    resolveLateSession = resolve;
  });
  let resolveLateBody!: (value: unknown) => void;
  const lateBody = new Promise((resolve) => {
    resolveLateBody = resolve;
  });
  const readBody = vi.fn(() => lateBody);
  let userRequestCount = 0;
  const fetchSession = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/user") {
      userRequestCount += 1;
      if (userRequestCount === 1) {
        return delayedPart === "response"
          ? lateSessionCheck
          : Promise.resolve({ ...response(200), json: readBody });
      }
      return Promise.resolve(response(200, { id: "bob", isActive: true, username: "bob" }));
    }
    if (url === "/api/login") {
      return Promise.resolve(response(200, { id: "bob", isActive: true, username: "bob" }));
    }
    return Promise.resolve(response(200, {}));
  });
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "alice private data" });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AuthStatus />
        <LoginAsBobButton />
      </AuthProvider>
    </QueryClientProvider>,
  );

  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(fetchSession).toHaveBeenCalledWith("/api/user", { credentials: "include" }));
  if (delayedPart === "response body") {
    await waitFor(() => expect(readBody).toHaveBeenCalledOnce());
  }
  fireEvent.click(screen.getByRole("button", { name: "Log in as Bob" }));
  await waitFor(() => expect(queryClient.getQueryData(["/api/user"])).toEqual({
    id: "bob",
    isActive: true,
    username: "bob",
  }));
  expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();

  await act(async () => {
    const oldUser = { id: "alice", isActive: true, username: "alice" };
    if (delayedPart === "response") resolveLateSession(response(200, oldUser));
    else resolveLateBody(oldUser);
    await flushAsyncWork();
  });

  expect(queryClient.getQueryData(["/api/user"])).toEqual({
    id: "bob",
    isActive: true,
    username: "bob",
  });
  expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();
  expect(screen.getByText("Signed in")).toBeTruthy();
});

it("notifies other tabs through storage after a successful manual logout without BroadcastChannel", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", undefined);
  const otherTabClient = new QueryClient();
  otherTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  otherTabClient.setQueryData(["/api/private"], { secret: "other tab data" });
  const unsubscribe = subscribeToSessionRevocation(otherTabClient);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "current tab data" });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) =>
    Promise.resolve(response(url === "/api/logout" ? 200 : 401)),
  ));

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><LogoutButton /></AuthProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Log out" }));

  await waitFor(() => {
    expect(window.localStorage.getItem("assetflow:session-revoked")).toMatch(/^revoked:[a-z0-9]+:[a-z0-9]+$/);
    expect(queryClient.getQueryData(["/api/user"])).toBeNull();
    expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();
  });
  const marker = window.localStorage.getItem("assetflow:session-revoked");
  expect(FakeBroadcastChannel.instances).toHaveLength(0);
  expect(otherTabClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });

  act(() => {
    window.dispatchEvent(new StorageEvent("storage", {
      key: "assetflow:session-revoked",
      newValue: marker,
    }));
  });
  expect(otherTabClient.getQueryData(["/api/user"])).toBeNull();
  expect(otherTabClient.getQueryData(["/api/private"])).toBeUndefined();

  unsubscribe();
});

it("does not signal other tabs through storage when a manual logout fails", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", undefined);
  const otherTabClient = new QueryClient();
  otherTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  otherTabClient.setQueryData(["/api/private"], { secret: "other tab data" });
  const unsubscribe = subscribeToSessionRevocation(otherTabClient);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "current tab data" });
  const failedLogout = vi.fn().mockResolvedValue(response(500));
  vi.stubGlobal("fetch", failedLogout);

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><LogoutButton /></AuthProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Log out" }));
  await waitFor(() => expect(failedLogout).toHaveBeenCalledWith("/api/logout", expect.objectContaining({ method: "POST" })));
  await flushAsyncWork();

  expect(window.localStorage.getItem("assetflow:session-revoked")).toBeNull();
  expect(FakeBroadcastChannel.instances).toHaveLength(0);
  expect(queryClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });
  expect(queryClient.getQueryData(["/api/private"])).toEqual({ secret: "current tab data" });
  expect(otherTabClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });
  expect(otherTabClient.getQueryData(["/api/private"])).toEqual({ secret: "other tab data" });

  unsubscribe();
});

it("notifies only the displaced account's tabs after a login succeeds", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  const aliceTabClient = new QueryClient();
  aliceTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  aliceTabClient.setQueryData(["/api/private"], { secret: "alice private data" });
  const aliceTabChannel = new FakeBroadcastChannel("session-revoked");
  const unsubscribeAlice = subscribeToSessionRevocation(aliceTabClient, aliceTabChannel);

  const bobTabClient = new QueryClient();
  bobTabClient.setQueryData(["/api/user"], { id: "bob", isActive: true });
  bobTabClient.setQueryData(["/api/private"], { secret: "bob private data" });
  const bobTabChannel = new FakeBroadcastChannel("session-revoked");
  const unsubscribeBob = subscribeToSessionRevocation(bobTabClient, bobTabChannel);

  queryClient.setQueryData(["/api/user"], null);
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => Promise.resolve(
    url === "/api/login"
      ? response(200, { id: "alice", isActive: true, username: "alice" })
      : response(200, { id: "alice", isActive: true, username: "alice" }),
  )));
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><LoginButton /></AuthProvider>
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  await waitFor(() => {
    expect(aliceTabClient.getQueryData(["/api/user"])).toBeNull();
    expect(aliceTabClient.getQueryData(["/api/private"])).toBeUndefined();
  });
  expect(bobTabClient.getQueryData(["/api/user"])).toEqual({ id: "bob", isActive: true });
  expect(bobTabClient.getQueryData(["/api/private"])).toEqual({ secret: "bob private data" });
  expect(FakeBroadcastChannel.instances.flatMap(channel => channel.postedMessages)).toEqual([
    { type: "session-revoked", userId: "alice" },
  ]);

  unsubscribeAlice();
  unsubscribeBob();
});

it("leaves existing tabs unchanged when a login fails", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  const otherTabClient = new QueryClient();
  otherTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  otherTabClient.setQueryData(["/api/private"], { secret: "alice private data" });
  const otherTabChannel = new FakeBroadcastChannel("session-revoked");
  const unsubscribe = subscribeToSessionRevocation(otherTabClient, otherTabChannel);

  queryClient.setQueryData(["/api/user"], null);
  const failedLogin = vi.fn().mockResolvedValue(response(401));
  vi.stubGlobal("fetch", failedLogin);
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><LoginButton /></AuthProvider>
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  await waitFor(() => expect(failedLogin).toHaveBeenCalledWith("/api/login", expect.objectContaining({ method: "POST" })));
  await flushAsyncWork();
  expect(FakeBroadcastChannel.instances.flatMap(channel => channel.postedMessages)).toEqual([]);
  expect(otherTabClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });
  expect(otherTabClient.getQueryData(["/api/private"])).toEqual({ secret: "alice private data" });

  unsubscribe();
});

it("notifies other tabs after an idle logout succeeds", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  const otherTabClient = new QueryClient();
  otherTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  otherTabClient.setQueryData(["/api/private"], { secret: "other tab data" });
  const otherTabChannel = new FakeBroadcastChannel("session-revoked");
  const unsubscribe = subscribeToSessionRevocation(otherTabClient, otherTabChannel);
  queryClient.setQueryData(["/api/user"], {
    id: "alice", isActive: true, sessionIdleTimeoutMs: 60_000,
  });
  queryClient.setQueryData(["/api/private"], { secret: "current tab data" });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) =>
    Promise.resolve(response(200, url === "/api/logout" ? undefined : { id: "alice", isActive: true })),
  ));
  const install = vi.spyOn(idleTimeout, "installIdleLogout");

  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <div />
      </AuthProvider>
    </QueryClientProvider>,
  );
  const idleLogout = install.mock.calls[0]?.[0];
  expect(idleLogout).toBeTypeOf("function");

  await act(async () => {
    idleLogout?.();
    await flushAsyncWork();
  });

  await waitFor(() => {
    expect(otherTabClient.getQueryData(["/api/user"])).toBeNull();
    expect(otherTabClient.getQueryData(["/api/private"])).toBeUndefined();
  });
  expect(FakeBroadcastChannel.instances.flatMap(channel => channel.postedMessages)).toEqual([
    { type: "session-revoked", userId: "alice" },
  ]);
  rendered.unmount();
  unsubscribe();
});

it("redirects a protected page when another tab reports a successful logout", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "private page data" });
  const senderChannel = new FakeBroadcastChannel("session-revoked");

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText("private page data")).toBeTruthy();

  act(() => {
    senderChannel.postMessage({ type: "session-revoked", userId: "alice" });
  });

  await waitFor(() => {
    expect(queryClient.getQueryData(["/api/user"])).toBeNull();
    expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();
    expect(screen.queryByText("private page data")).toBeNull();
    expect(screen.getByText("Sign-in page")).toBeTruthy();
  });
});

it.each([
  { name: "a 401 response", fetchResult: () => Promise.resolve(response(401)) },
  { name: "a failed response", fetchResult: () => Promise.resolve(response(500)) },
  { name: "a network error", fetchResult: () => Promise.reject(new Error("offline")) },
])("does not notify other tabs after an idle logout has $name", async ({ fetchResult }) => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  const otherTabClient = new QueryClient();
  otherTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  otherTabClient.setQueryData(["/api/private"], { secret: "other tab data" });
  const otherTabChannel = new FakeBroadcastChannel("session-revoked");
  const unsubscribe = subscribeToSessionRevocation(otherTabClient, otherTabChannel);
  queryClient.setQueryData(["/api/user"], {
    id: "alice", isActive: true, sessionIdleTimeoutMs: 60_000,
  });
  vi.stubGlobal("fetch", vi.fn(fetchResult));
  const install = vi.spyOn(idleTimeout, "installIdleLogout");

  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><div /></AuthProvider>
    </QueryClientProvider>,
  );
  const idleLogout = install.mock.calls[0]?.[0];
  expect(idleLogout).toBeTypeOf("function");
  rendered.unmount();
  await act(async () => {
    idleLogout?.();
    await flushAsyncWork();
  });

  expect(FakeBroadcastChannel.instances.flatMap(channel => channel.postedMessages)).toEqual([]);
  expect(otherTabClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });
  expect(otherTabClient.getQueryData(["/api/private"])).toEqual({ secret: "other tab data" });
  unsubscribe();
});

it("does not notify other tabs when a manual logout fails", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  const otherTabClient = new QueryClient();
  otherTabClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  otherTabClient.setQueryData(["/api/private"], { secret: "other tab data" });
  const otherTabChannel = new FakeBroadcastChannel("session-revoked");
  const unsubscribe = subscribeToSessionRevocation(otherTabClient, otherTabChannel);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "current tab data" });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(500)));

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><LogoutButton /></AuthProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Log out" }));

  await waitFor(() => expect(screen.getByRole("button", { name: "Log out" })).toBeTruthy());
  await flushAsyncWork();
  expect(queryClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });
  expect(queryClient.getQueryData(["/api/private"])).toEqual({ secret: "current tab data" });
  expect(otherTabClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });
  expect(otherTabClient.getQueryData(["/api/private"])).toEqual({ secret: "other tab data" });
  expect(FakeBroadcastChannel.instances.flatMap((channel) => channel.postedMessages)).toEqual([]);

  unsubscribe();
});

it.each([
  {
    name: "a permission denial",
    method: "GET",
    url: "/api/private",
    fetchResult: () => Promise.resolve(response(403)),
  },
  {
    name: "a network failure",
    method: "GET",
    url: "/api/private",
    fetchResult: () => Promise.reject(new Error("offline")),
  },
  {
    name: "an invalid login attempt",
    method: "POST",
    url: "/api/login",
    fetchResult: () => Promise.resolve(response(401)),
  },
])("does not broadcast sign-out after $name", async ({ fetchResult, method, url }) => {
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  const receiverClient = new QueryClient();
  receiverClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  receiverClient.setQueryData(["/api/private"], { secret: "still private" });
  const receiverChannel = new FakeBroadcastChannel("session-revoked");
  const unsubscribe = subscribeToSessionRevocation(receiverClient, receiverChannel);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  vi.stubGlobal("fetch", vi.fn(fetchResult));

  await expect(apiRequest(method, url, method === "POST" ? {} : undefined)).rejects.toThrow();

  expect(receiverClient.getQueryData(["/api/user"])).toEqual({
    id: "alice",
    isActive: true,
  });
  expect(receiverClient.getQueryData(["/api/private"])).toEqual({
    secret: "still private",
  });
  expect(queryClient.getQueryData(["/api/user"])).toEqual({
    id: "alice",
    isActive: true,
  });
  expect(FakeBroadcastChannel.instances.flatMap((channel) => channel.postedMessages)).toEqual([]);
  unsubscribe();
});

it.each([
  { name: "a permission denial", fetchResult: () => Promise.resolve(response(403)) },
  { name: "a network failure", fetchResult: () => Promise.reject(new Error("offline")) },
])("keeps the session when the idle check encounters $name", async ({ fetchResult }) => {
  vi.stubGlobal("EventSource", FakeEventSource);
  const fetchSession = vi.fn(fetchResult);
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "private page data" });
  const intervalSpy = vi.spyOn(globalThis, "setInterval");

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );

  const sessionCheck = intervalSpy.mock.calls
    .find(([, delay]) => delay === 5 * 60_000)?.[0];
  await act(async () => {
    if (typeof sessionCheck === "function") sessionCheck();
    await flushAsyncWork();
  });
  await flushAsyncWork();

  expect(typeof sessionCheck).toBe("function");
  expect(fetchSession).toHaveBeenCalledWith("/api/user", { credentials: "include" });
  expect(queryClient.getQueryData(["/api/user"])).toEqual({
    id: "alice",
    isActive: true,
  });
  expect(queryClient.getQueryData(["/api/private"])).toEqual({
    secret: "private page data",
  });
  expect(screen.getByText("private page data")).toBeTruthy();
  expect(screen.queryByText("Sign-in page")).toBeNull();
});

it("keeps a protected page available through a temporary session-check outage and recovers on the next poll", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  const fetchSession = vi.fn()
    .mockResolvedValueOnce(response(503))
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true, username: "alice" }));
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "private page data" });
  const intervalSpy = vi.spyOn(globalThis, "setInterval");

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );

  const sessionCheck = intervalSpy.mock.calls
    .find(([, delay]) => delay === 5 * 60_000)?.[0];
  expect(typeof sessionCheck).toBe("function");

  await act(async () => {
    if (typeof sessionCheck === "function") sessionCheck();
    await flushAsyncWork();
  });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(queryClient.getQueryData(["/api/user"])).toEqual({
    id: "alice",
    isActive: true,
  });
  expect(queryClient.getQueryData(["/api/private"])).toEqual({
    secret: "private page data",
  });
  expect(screen.getByText("private page data")).toBeTruthy();
  expect(screen.queryByText("Sign-in page")).toBeNull();

  await act(async () => {
    if (typeof sessionCheck === "function") sessionCheck();
    await flushAsyncWork();
  });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(fetchSession).toHaveBeenCalledTimes(2);
  expect(queryClient.getQueryData(["/api/user"])).toEqual({
    id: "alice",
    isActive: true,
    username: "alice",
  });
  expect(queryClient.getQueryData(["/api/private"])).toEqual({
    secret: "private page data",
  });
  expect(screen.getByText("private page data")).toBeTruthy();
  expect(screen.queryByText("Sign-in page")).toBeNull();
});

it("deduplicates session checks when focus and visibility return together", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  let resolveFirstCheck!: (value: Response) => void;
  let resolveSecondCheck!: (value: Response) => void;
  const fetchSession = vi.fn()
    .mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveFirstCheck = resolve;
    }))
    .mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveSecondCheck = resolve;
    }));
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "private page data" });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );

  act(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(1));

  expect(queryClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });
  expect(screen.getByText("private page data")).toBeTruthy();
  expect(screen.queryByText("Sign-in page")).toBeNull();

  await act(async () => {
    resolveFirstCheck(response(200, { id: "alice", isActive: true, username: "alice" }));
    await flushAsyncWork();
  });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(queryClient.getQueryData(["/api/user"])).toEqual({
    id: "alice",
    isActive: true,
    username: "alice",
  });
  expect(screen.getByText("private page data")).toBeTruthy();
  expect(screen.queryByText("Sign-in page")).toBeNull();

  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(2));

  await act(async () => {
    resolveSecondCheck(response(200, { id: "alice", isActive: true, username: "alice" }));
    await flushAsyncWork();
  });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(fetchSession).toHaveBeenCalledTimes(2);
  expect(queryClient.getQueryData(["/api/private"])).toEqual({ secret: "private page data" });
  expect(screen.getByText("private page data")).toBeTruthy();
  expect(screen.queryByText("Sign-in page")).toBeNull();
});

it("skips the periodic session check while hidden and checks again when visible", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeEventSource);
  let visibilityState: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibilityState);
  const fetchSession = vi.fn().mockResolvedValue(
    response(200, { id: "alice", isActive: true, username: "alice" }),
  );
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><div /></AuthProvider>
    </QueryClientProvider>,
  );

  visibilityState = "hidden";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await flushAsyncWork();
  });

  expect(fetchSession).not.toHaveBeenCalled();

  visibilityState = "visible";
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await flushAsyncWork();
  });
  expect(fetchSession).toHaveBeenCalledTimes(1);
  expect(fetchSession).toHaveBeenCalledWith("/api/user", { credentials: "include" });
});

it("rechecks a valid session when browser history restores a protected page", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  const fetchSession = vi.fn().mockResolvedValue(
    response(200, { id: "alice", isActive: true, username: "alice" }),
  );
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "private page data" });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText("private page data")).toBeTruthy();

  dispatchPageShow(false);
  expect(fetchSession).not.toHaveBeenCalled();
  dispatchPageShow(true);

  await waitFor(() => expect(fetchSession).toHaveBeenCalledWith("/api/user", { credentials: "include" }));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(queryClient.getQueryData(["/api/user"])).toEqual({
    id: "alice",
    isActive: true,
    username: "alice",
  });
  expect(queryClient.getQueryData(["/api/private"])).toEqual({ secret: "private page data" });
  expect(screen.getByText("private page data")).toBeTruthy();
  expect(screen.queryByText("Sign-in page")).toBeNull();
});

it("clears a revoked session when browser history restores a protected page", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  const fetchSession = vi.fn().mockResolvedValue(response(401));
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "private page data" });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText("private page data")).toBeTruthy();
  dispatchPageShow(true);

  await waitFor(() => {
    expect(fetchSession).toHaveBeenCalledWith("/api/user", { credentials: "include" });
    expect(queryClient.getQueryData(["/api/user"])).toBeNull();
    expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();
    expect(screen.queryByText("private page data")).toBeNull();
    expect(screen.getByText("Sign-in page")).toBeTruthy();
  });
});

it("refreshes active protected data after a long hidden period without hiding the page", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  let now = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  let visibilityState: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibilityState);
  let resolvePrivateRefresh!: (value: Response) => void;
  const pendingPrivateRefresh = new Promise<Response>((resolve) => {
    resolvePrivateRefresh = resolve;
  });
  const fetchSession = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/user") {
      return Promise.resolve(response(200, { id: "alice", isActive: true, username: "alice" }));
    }
    if (url === "/api/private") return pendingPrivateRefresh;
    return Promise.resolve(response(200, {}));
  });
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "cached private data" });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText("cached private data")).toBeTruthy();

  visibilityState = "hidden";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  now += 5 * 60_000 + 1;
  expect(fetchSession).not.toHaveBeenCalled();

  visibilityState = "visible";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await waitFor(() => expect(fetchSession).toHaveBeenCalledWith("/api/user", { credentials: "include" }));
  await waitFor(() => expect(fetchSession).toHaveBeenCalledWith("/api/private", { credentials: "include" }));
  expect(screen.getByText("cached private data")).toBeTruthy();
  expect(screen.queryByText("Sign-in page")).toBeNull();

  await act(async () => {
    resolvePrivateRefresh(response(200, { secret: "fresh private data" }));
    await flushAsyncWork();
  });
  await waitFor(() => expect(screen.getByText("fresh private data")).toBeTruthy());
  expect(screen.queryByText("Sign-in page")).toBeNull();
});

it("refreshes CAB data once when a suspended tab resumes without a stream reopen", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  let now = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  let visibilityState: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibilityState);
  const fetchSession = vi.fn().mockResolvedValue(
    response(200, { id: "alice", isActive: true, username: "alice" }),
  );
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/changes"], { records: ["cached change"] });
  queryClient.setQueryData(["/api/alerts"], { alerts: ["cached alert"] });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
  const stream = renderAuthWithStream();

  visibilityState = "hidden";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  now += 5 * 60_000 + 1;
  visibilityState = "visible";
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await flushAsyncWork();

  expect(fetchSession).toHaveBeenCalledTimes(1);
  expect(stream.close).not.toHaveBeenCalled();
  expect(FakeEventSource.instances).toHaveLength(1);
  expect(invalidate).toHaveBeenCalledOnce();
  const refreshPredicate = invalidate.mock.calls[0]?.[0]?.predicate;
  expect(refreshPredicate).toBeTypeOf("function");
  expect(refreshPredicate?.(queryClient.getQueryCache().find({ queryKey: ["/api/changes"] })!)).toBe(true);
  expect(refreshPredicate?.(queryClient.getQueryCache().find({ queryKey: ["/api/alerts"] })!)).toBe(true);
  expect(refreshPredicate?.(queryClient.getQueryCache().find({ queryKey: ["/api/user"] })!)).toBe(false);
});

it("clears protected data instead of refreshing it after a long break with a revoked session", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  let now = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  let visibilityState: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibilityState);
  const fetchSession = vi.fn().mockResolvedValue(response(401));
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "private page data" });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText("private page data")).toBeTruthy();

  visibilityState = "hidden";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  now += 5 * 60_000 + 1;
  visibilityState = "visible";
  act(() => document.dispatchEvent(new Event("visibilitychange")));

  await waitFor(() => {
    expect(fetchSession).toHaveBeenCalledWith("/api/user", { credentials: "include" });
    expect(queryClient.getQueryData(["/api/user"])).toBeNull();
    expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();
    expect(fetchSession).not.toHaveBeenCalledWith("/api/private", { credentials: "include" });
    expect(screen.queryByText("private page data")).toBeNull();
    expect(screen.getByText("Sign-in page")).toBeTruthy();
  });
});

it.each([
  {
    name: "keeps the protected page usable after recovery",
    recoveryResponse: response(200, { id: "alice", isActive: true, username: "alice" }),
    expectedUser: { id: "alice", isActive: true, username: "alice" },
    expectedPage: "private page data",
  },
  {
    name: "signs out when the recovered check returns 401",
    recoveryResponse: response(401),
    expectedUser: null,
    expectedPage: "Sign-in page",
  },
])("$name when returning to a visible tab after a temporary session-check failure", async ({
  recoveryResponse,
  expectedUser,
  expectedPage,
}) => {
  vi.stubGlobal("EventSource", FakeEventSource);
  const visibilityState = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const fetchSession = vi.fn()
    .mockResolvedValueOnce(response(503))
    .mockResolvedValueOnce(recoveryResponse);
  vi.stubGlobal("fetch", fetchSession);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "private page data" });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProtectedRoute path="/" component={PrivatePage} />
        <Route path="/auth"><div>Sign-in page</div></Route>
      </AuthProvider>
    </QueryClientProvider>,
  );

  visibilityState.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(queryClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });
  expect(queryClient.getQueryData(["/api/private"])).toEqual({ secret: "private page data" });
  expect(screen.getByText("private page data")).toBeTruthy();
  expect(screen.queryByText("Sign-in page")).toBeNull();

  visibilityState.mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  visibilityState.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(queryClient.getQueryData(["/api/user"])).toEqual(expectedUser);
  if (expectedUser) {
    expect(queryClient.getQueryData(["/api/private"])).toEqual({ secret: "private page data" });
    expect(screen.getByText(expectedPage)).toBeTruthy();
    expect(screen.queryByText("Sign-in page")).toBeNull();
  } else {
    expect(queryClient.getQueryData(["/api/private"])).toBeUndefined();
    expect(screen.queryByText("private page data")).toBeNull();
    expect(screen.getByText(expectedPage)).toBeTruthy();
  }
});

it.each(["/api/login", "/api/auth/verify-password"])(
  "keeps the session when %s returns 401 for invalid credentials",
  async (url) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(401)));
    queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
    queryClient.setQueryData(["/api/private"], { secret: "still private" });

    await expect(apiRequest("POST", url, {})).rejects.toThrow("401:");

    expect(queryClient.getQueryData(["/api/user"])).toEqual({
      id: "alice",
      isActive: true,
    });
    expect(queryClient.getQueryData(["/api/private"])).toEqual({
      secret: "still private",
    });
  },
);

it("keeps this session and other tabs signed in after a wrong current profile password", async () => {
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  const otherTab = new QueryClient();
  otherTab.setQueryData(["/api/user"], { id: "alice", isActive: true });
  otherTab.setQueryData(["/api/private"], { secret: "other tab data" });
  const otherChannel = new FakeBroadcastChannel("session-revoked");
  const unsubscribe = subscribeToSessionRevocation(otherTab, otherChannel);

  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "current tab data" });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(400, { message: "Current password is incorrect." })));

  await expect(apiRequest("POST", "/api/profile/password", {
    currentPassword: "mistyped",
    newPassword: "Valid-strong-password-123",
  })).rejects.toThrow("400:");

  expect(queryClient.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });
  expect(queryClient.getQueryData(["/api/private"])).toEqual({ secret: "current tab data" });
  expect(otherTab.getQueryData(["/api/user"])).toEqual({ id: "alice", isActive: true });
  expect(otherTab.getQueryData(["/api/private"])).toEqual({ secret: "other tab data" });
  expect(FakeBroadcastChannel.instances.flatMap(channel => channel.postedMessages)).toEqual([]);
  unsubscribe();
});

it("keeps the session when a protected endpoint denies permission", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(403)));
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  queryClient.setQueryData(["/api/private"], { secret: "still private" });

  await expect(apiRequest("GET", "/api/private")).rejects.toThrow("403:");

  expect(queryClient.getQueryData(["/api/user"])).toEqual({
    id: "alice",
    isActive: true,
  });
  expect(queryClient.getQueryData(["/api/private"])).toEqual({
    secret: "still private",
  });
});

it.each([
  { name: "the account is inactive", user: { id: "alice", isActive: false }, modules: null },
  { name: "ITSM is disabled", user: { id: "alice", isActive: true }, modules: [{ key: "itsm", enabled: false }] },
])("stops retrying when $name", async ({ user, modules }) => {
  const fetchAccess = vi.fn()
    .mockResolvedValueOnce(response(200, user))
    .mockResolvedValueOnce(response(200, modules));
  vi.stubGlobal("fetch", fetchAccess);
  const stream = renderAuthWithStream();
  stream.dispatchEvent(new Event("error"));

  await waitFor(() => expect(stream.close).toHaveBeenCalled());
  expect(fetchAccess.mock.calls.map(([url]) => url)).toEqual(
    modules ? ["/api/user", "/api/module-settings"] : ["/api/user"],
  );
  expect(FakeEventSource.instances).toHaveLength(modules ? 2 : 1);
});

it("reopens the CAB stream after ITSM is restored without retrying while disabled", async () => {
  vi.useFakeTimers();
  const fetchAccess = vi.fn()
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: true }]))
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }));
  vi.stubGlobal("fetch", fetchAccess);
  const firstStream = renderAuthWithStream(true);

  firstStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  expect(firstStream.close).toHaveBeenCalledOnce();
  expect(screen.getByTestId("cab-pause-state").textContent).toBe("paused");
  expect(FakeEventSource.instances).toHaveLength(2);
  expect(FakeEventSource.instances[1].url).toBe("/api/module-settings/events");
  expect(fetchAccess).toHaveBeenCalledTimes(2);

  FakeEventSource.instances[1].dispatchEvent(new Event("itsm-enabled"));
  await flushAsyncWork();
  expect(fetchAccess).toHaveBeenCalledTimes(3);
  expect(FakeEventSource.instances).toHaveLength(2);
  expect(firstStream.close).toHaveBeenCalledOnce();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();
  expect(fetchAccess).toHaveBeenCalledTimes(4);
  expect(FakeEventSource.instances).toHaveLength(2);
  expect(firstStream.close).toHaveBeenCalledOnce();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();
  expect(FakeEventSource.instances).toHaveLength(3);
  expect(fetchAccess).toHaveBeenCalledTimes(6);
  expect(FakeEventSource.instances[1].close).toHaveBeenCalledOnce();
  expect(FakeEventSource.instances[2].url).toBe("/api/changes/events");
  expect(screen.getByTestId("cab-pause-state").textContent).toBe("reconnecting");

  await act(async () => {
    FakeEventSource.instances[2].dispatchEvent(new Event("open"));
  });
  expect(screen.getByTestId("cab-pause-state").textContent).toBe("none");
});

it("restores one CAB stream and refreshes both views in each open tab", async () => {
  vi.stubGlobal("EventSource", FakeEventSource);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  let moduleStatusRequestCount = 0;
  const fetchAccess = vi.fn((url: RequestInfo | URL) => {
    if (String(url) === "/api/user") {
      return Promise.resolve(response(200, { id: "alice", isActive: true }));
    }
    if (String(url) === "/api/module-settings") {
      moduleStatusRequestCount += 1;
      return Promise.resolve(response(200, [{
        key: "itsm",
        enabled: moduleStatusRequestCount > 2,
      }]));
    }
    return Promise.resolve(response(200, {}));
  });
  vi.stubGlobal("fetch", fetchAccess);
  const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><div>Tab one</div></AuthProvider>
      <AuthProvider><div>Tab two</div></AuthProvider>
    </QueryClientProvider>,
  );
  expect(FakeEventSource.instances).toHaveLength(2);

  const firstCabStream = FakeEventSource.instances[0];
  const secondCabStream = FakeEventSource.instances[1];
  firstCabStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  secondCabStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  const firstAccessStream = FakeEventSource.instances[2];
  const secondAccessStream = FakeEventSource.instances[3];
  expect(firstAccessStream.url).toBe("/api/module-settings/events");
  expect(secondAccessStream.url).toBe("/api/module-settings/events");
  expect(firstCabStream.close).toHaveBeenCalledOnce();
  expect(secondCabStream.close).toHaveBeenCalledOnce();

  act(() => {
    firstAccessStream.dispatchEvent(new Event("itsm-enabled"));
    secondAccessStream.dispatchEvent(new Event("itsm-enabled"));
  });
  await flushAsyncWork();

  expect(firstAccessStream.close).toHaveBeenCalledOnce();
  expect(secondAccessStream.close).toHaveBeenCalledOnce();
  const recoveredCabStreams = FakeEventSource.instances.slice(4);
  expect(recoveredCabStreams).toHaveLength(2);
  expect(recoveredCabStreams.map((stream) => stream.url)).toEqual([
    "/api/changes/events",
    "/api/changes/events",
  ]);
  expect(recoveredCabStreams.every((stream) => !stream.close.mock.calls.length)).toBe(true);

  act(() => {
    recoveredCabStreams[0].dispatchEvent(new Event("open"));
    recoveredCabStreams[1].dispatchEvent(new Event("open"));
  });
  expect(invalidate.mock.calls.map(([options]) => options?.queryKey)).toEqual([
    ["/api/changes"],
    ["/api/alerts"],
    ["/api/changes"],
    ["/api/alerts"],
  ]);
});

it("distinguishes reconnecting from prolonged access-check failures and clears on stream recovery", async () => {
  vi.useFakeTimers();
  const fetchAccess = vi.fn().mockRejectedValue(new Error("temporary access check failure"));
  vi.stubGlobal("fetch", fetchAccess);
  const stream = renderAuthWithStream(true);

  act(() => stream.dispatchEvent(new Event("error")));
  await flushAsyncWork();
  expect(screen.getByTestId("cab-pause-state").textContent).toBe("none");

  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(screen.getByTestId("cab-pause-state").textContent).toBe("reconnecting");

  await act(async () => {
    await vi.advanceTimersByTimeAsync(55_000);
  });
  expect(screen.getByTestId("cab-pause-state").textContent).toBe("access-check-unavailable");
  expect(FakeEventSource.instances).toHaveLength(1);

  await act(async () => {
    stream.dispatchEvent(new Event("open"));
  });
  expect(screen.getByTestId("cab-pause-state").textContent).toBe("none");
  expect(FakeEventSource.instances).toHaveLength(1);
});

it("recovers one CAB stream after the restoration stream disconnects", async () => {
  vi.useFakeTimers();
  const fetchAccess = vi.fn()
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]))
    .mockRejectedValueOnce(new Error("temporary module status failure"))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: true }]))
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }));
  vi.stubGlobal("fetch", fetchAccess);
  const cabStream = renderAuthWithStream();

  cabStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  const failedAccessStream = FakeEventSource.instances[1];
  expect(failedAccessStream.url).toBe("/api/module-settings/events");
  expect(cabStream.close).toHaveBeenCalledOnce();

  failedAccessStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  expect(failedAccessStream.close).toHaveBeenCalledOnce();
  expect(FakeEventSource.instances).toHaveLength(2);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();
  expect(fetchAccess.mock.calls.map(([url]) => url)).toEqual([
    "/api/user",
    "/api/module-settings",
    "/api/module-settings",
  ]);
  expect(failedAccessStream.close).toHaveBeenCalledOnce();
  expect(FakeEventSource.instances).toHaveLength(2);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();
  const recoveredCabStream = FakeEventSource.instances[2];
  expect(fetchAccess.mock.calls.map(([url]) => url)).toEqual([
    "/api/user",
    "/api/module-settings",
    "/api/module-settings",
    "/api/module-settings",
    "/api/user",
  ]);
  expect(FakeEventSource.instances).toHaveLength(3);
  expect(recoveredCabStream.url).toBe("/api/changes/events");
  expect(FakeEventSource.instances.filter((source) => source.url === "/api/changes/events"))
    .toHaveLength(2);
  expect(failedAccessStream.close).toHaveBeenCalledOnce();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();

  expect(fetchAccess.mock.calls.map(([url]) => url)).toEqual([
    "/api/user",
    "/api/module-settings",
    "/api/module-settings",
    "/api/module-settings",
    "/api/user",
  ]);
  expect(cabStream.close).toHaveBeenCalledOnce();
  expect(recoveredCabStream.close).not.toHaveBeenCalled();
  expect(FakeEventSource.instances).toHaveLength(3);
  expect(FakeEventSource.instances.filter((source) => source.url === "/api/changes/events"))
    .toHaveLength(2);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();
  expect(fetchAccess).toHaveBeenCalledTimes(5);
  expect(FakeEventSource.instances).toHaveLength(3);
});

it("cleans up CAB recovery polling and both streams when the auth provider unmounts", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeEventSource);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  const fetchAccess = vi.fn()
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]));
  vi.stubGlobal("fetch", fetchAccess);
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><CabPauseState /></AuthProvider>
    </QueryClientProvider>,
  );

  const cabStream = FakeEventSource.instances[0];
  act(() => cabStream.dispatchEvent(new Event("error")));
  await flushAsyncWork();
  const accessStream = FakeEventSource.instances[1];
  expect(cabStream.close).toHaveBeenCalledOnce();
  expect(accessStream.url).toBe("/api/module-settings/events");
  expect(fetchAccess).toHaveBeenCalledTimes(2);

  rendered.unmount();
  expect(accessStream.close).toHaveBeenCalledOnce();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();

  expect(fetchAccess).toHaveBeenCalledTimes(2);
  expect(FakeEventSource.instances).toHaveLength(2);
});

it("ignores an in-flight access check after the auth provider unmounts", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeEventSource);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  let resolveModuleStatus!: (value: Response) => void;
  const pendingModuleStatus = new Promise<Response>((resolve) => {
    resolveModuleStatus = resolve;
  });
  let moduleStatusRequestCount = 0;
  const fetchAccess = vi.fn((url: RequestInfo | URL) => {
    if (String(url) === "/api/user") {
      return Promise.resolve(response(200, { id: "alice", isActive: true }));
    }
    if (String(url) === "/api/module-settings") {
      moduleStatusRequestCount += 1;
      return moduleStatusRequestCount === 1
        ? Promise.resolve(response(200, [{ key: "itsm", enabled: false }]))
        : pendingModuleStatus;
    }
    return Promise.resolve(response(200, {}));
  });
  vi.stubGlobal("fetch", fetchAccess);
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><CabPauseState /></AuthProvider>
    </QueryClientProvider>,
  );

  const cabStream = FakeEventSource.instances[0];
  act(() => cabStream.dispatchEvent(new Event("error")));
  await flushAsyncWork();
  const accessStream = FakeEventSource.instances[1];
  act(() => accessStream.dispatchEvent(new Event("itsm-enabled")));
  await flushAsyncWork();
  expect(fetchAccess).toHaveBeenCalledTimes(3);

  rendered.unmount();
  expect(cabStream.close).toHaveBeenCalledOnce();
  expect(accessStream.close).toHaveBeenCalledOnce();
  await act(async () => {
    resolveModuleStatus(response(200, [{ key: "itsm", enabled: true }]));
    await flushAsyncWork();
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();

  expect(fetchAccess).toHaveBeenCalledTimes(3);
  expect(FakeEventSource.instances).toHaveLength(2);
});

it("keeps CAB alerts paused until module status explicitly enables ITSM", async () => {
  vi.useFakeTimers();
  const fetchAccess = vi.fn()
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]))
    .mockResolvedValueOnce(response(200, []))
    .mockResolvedValueOnce(response(200, []))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: true }]))
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }));
  vi.stubGlobal("fetch", fetchAccess);
  const cabStream = renderAuthWithStream();

  cabStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  const accessStream = FakeEventSource.instances[1];
  expect(accessStream.url).toBe("/api/module-settings/events");
  expect(cabStream.close).toHaveBeenCalledOnce();

  accessStream.dispatchEvent(new Event("itsm-enabled"));
  await flushAsyncWork();
  expect(fetchAccess).toHaveBeenCalledTimes(3);
  expect(FakeEventSource.instances).toHaveLength(2);
  expect(accessStream.close).not.toHaveBeenCalled();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();
  expect(fetchAccess).toHaveBeenCalledTimes(4);
  expect(FakeEventSource.instances).toHaveLength(2);
  expect(accessStream.close).not.toHaveBeenCalled();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();
  expect(fetchAccess).toHaveBeenCalledTimes(6);
  expect(accessStream.close).toHaveBeenCalledOnce();
  expect(FakeEventSource.instances).toHaveLength(3);
  expect(FakeEventSource.instances[2].url).toBe("/api/changes/events");
});

it("reopens the CAB stream promptly after an ITSM-enabled signal", async () => {
  const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
  const fetchAccess = vi.fn()
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: true }]))
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }));
  vi.stubGlobal("fetch", fetchAccess);
  const cabStream = renderAuthWithStream();

  cabStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  const accessStream = FakeEventSource.instances[1];
  expect(accessStream.url).toBe("/api/module-settings/events");
  expect(FakeEventSource.instances).toHaveLength(2);

  cabStream.dispatchEvent(new Event("open"));
  cabStream.dispatchEvent(new Event("cab-change"));
  accessStream.dispatchEvent(new Event("open"));
  accessStream.dispatchEvent(new Event("cab-change"));
  expect(invalidate).not.toHaveBeenCalled();

  accessStream.dispatchEvent(new Event("itsm-enabled"));
  await flushAsyncWork();

  expect(fetchAccess).toHaveBeenCalledTimes(4);
  expect(accessStream.close).toHaveBeenCalledOnce();
  expect(FakeEventSource.instances).toHaveLength(3);
  expect(FakeEventSource.instances[2].url).toBe("/api/changes/events");

  FakeEventSource.instances[2].dispatchEvent(new Event("open"));
  expect(invalidate.mock.calls.map(([options]) => options?.queryKey)).toEqual([
    ["/api/changes"],
    ["/api/alerts"],
  ]);
});

it("does not reopen CAB alerts when an access check finishes after sign-out", async () => {
  let resolveCurrentUser!: (result: Response) => void;
  const currentUserResponse = new Promise<Response>((resolve) => {
    resolveCurrentUser = resolve;
  });
  const fetchAccess = vi.fn()
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: true }]))
    .mockImplementationOnce(() => currentUserResponse);
  vi.stubGlobal("fetch", fetchAccess);
  queryClient.setQueryData(["/api/user"], { id: "alice", isActive: true });
  vi.stubGlobal("EventSource", FakeEventSource);
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider><AuthStatus /></AuthProvider>
    </QueryClientProvider>,
  );
  const cabStream = FakeEventSource.instances[0];

  cabStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  const accessStream = FakeEventSource.instances[1];
  expect(accessStream.url).toBe("/api/module-settings/events");

  accessStream.dispatchEvent(new Event("itsm-enabled"));
  await flushAsyncWork();
  expect(fetchAccess).toHaveBeenCalledTimes(4);

  queryClient.setQueryData(["/api/user"], null);
  await waitFor(() => expect(screen.getByText("Signed out")).toBeTruthy());
  expect(cabStream.close).toHaveBeenCalledOnce();
  expect(accessStream.close).toHaveBeenCalledOnce();

  await act(async () => {
    resolveCurrentUser(response(200, { id: "alice", isActive: true }));
    await flushAsyncWork();
  });

  expect(queryClient.getQueryData(["/api/user"])).toBeNull();
  expect(screen.getByText("Signed out")).toBeTruthy();
  expect(FakeEventSource.instances).toHaveLength(2);
});

it("opens one CAB stream when polling and repeated ITSM-enabled signals overlap", async () => {
  vi.useFakeTimers();
  let resolveEnabledModules!: (result: Response) => void;
  const enabledModules = new Promise<Response>((resolve) => {
    resolveEnabledModules = resolve;
  });
  const fetchAccess = vi.fn()
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]))
    .mockImplementationOnce(() => enabledModules)
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }));
  vi.stubGlobal("fetch", fetchAccess);
  const fetchQuery = vi.spyOn(queryClient, "fetchQuery");
  const cabStream = renderAuthWithStream();

  cabStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  const accessStream = FakeEventSource.instances[1];
  expect(accessStream.url).toBe("/api/module-settings/events");

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  accessStream.dispatchEvent(new Event("itsm-enabled"));
  accessStream.dispatchEvent(new Event("itsm-enabled"));
  await flushAsyncWork();

  expect(fetchAccess).toHaveBeenCalledTimes(3);
  expect(fetchQuery).toHaveBeenCalledTimes(2);

  await act(async () => {
    resolveEnabledModules(response(200, [{ key: "itsm", enabled: true }]));
    await flushAsyncWork();
  });

  expect(fetchAccess.mock.calls.map(([url]) => url)).toEqual([
    "/api/user",
    "/api/module-settings",
    "/api/module-settings",
    "/api/user",
  ]);
  expect(fetchQuery).toHaveBeenCalledTimes(2);
  expect(accessStream.close).toHaveBeenCalledOnce();
  expect(cabStream.close).toHaveBeenCalledOnce();
  expect(FakeEventSource.instances).toHaveLength(3);
  expect(FakeEventSource.instances[2].url).toBe("/api/changes/events");

  accessStream.dispatchEvent(new Event("itsm-enabled"));
  accessStream.dispatchEvent(new Event("itsm-enabled"));
  await flushAsyncWork();
  expect(fetchAccess).toHaveBeenCalledTimes(4);
  expect(fetchQuery).toHaveBeenCalledTimes(2);
  expect(FakeEventSource.instances).toHaveLength(3);
});

it.each([
  {
    name: "the module-status check fails",
    wakeupChecks: [response(503)],
    retryChecks: [
      response(200, [{ key: "itsm", enabled: true }]),
      response(200, { id: "alice", isActive: true }),
    ],
    wakeupRequestCount: 3,
  },
  {
    name: "the account check fails",
    wakeupChecks: [
      response(200, [{ key: "itsm", enabled: true }]),
      response(503),
    ],
    retryChecks: [
      response(200, [{ key: "itsm", enabled: true }]),
      response(200, { id: "alice", isActive: true }),
    ],
    wakeupRequestCount: 4,
  },
])("keeps CAB alerts paused after a wake-up when $name and recovers on polling", async ({
  wakeupChecks,
  retryChecks,
  wakeupRequestCount,
}) => {
  vi.useFakeTimers();
  const fetchAccess = vi.fn()
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]));
  for (const result of [...wakeupChecks, ...retryChecks]) {
    fetchAccess.mockResolvedValueOnce(result);
  }
  vi.stubGlobal("fetch", fetchAccess);
  const cabStream = renderAuthWithStream();

  cabStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  const accessStream = FakeEventSource.instances[1];
  expect(accessStream.url).toBe("/api/module-settings/events");
  expect(cabStream.close).toHaveBeenCalledOnce();

  accessStream.dispatchEvent(new Event("itsm-enabled"));
  await flushAsyncWork();
  expect(fetchAccess).toHaveBeenCalledTimes(wakeupRequestCount);
  expect(FakeEventSource.instances).toHaveLength(2);
  expect(accessStream.close).not.toHaveBeenCalled();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await flushAsyncWork();

  expect(fetchAccess).toHaveBeenCalledTimes(wakeupRequestCount + retryChecks.length);
  expect(accessStream.close).toHaveBeenCalledOnce();
  expect(FakeEventSource.instances).toHaveLength(3);
  expect(FakeEventSource.instances[2].url).toBe("/api/changes/events");
});

it.each([
  { name: "a different signed-in account", currentUser: { id: "bob", isActive: true }, expectedStreams: 3 },
  { name: "an inactive account", currentUser: { id: "alice", isActive: false }, expectedStreams: 2 },
])("does not restore the previous account's CAB stream for $name after an ITSM-enabled signal", async ({ currentUser, expectedStreams }) => {
  vi.useFakeTimers();
  const fetchAccess = vi.fn()
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: false }]))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: true }]))
    .mockResolvedValueOnce(response(200, currentUser));
  vi.stubGlobal("fetch", fetchAccess);
  const cabStream = renderAuthWithStream();

  cabStream.dispatchEvent(new Event("error"));
  await flushAsyncWork();
  const accessStream = FakeEventSource.instances[1];
  accessStream.dispatchEvent(new Event("itsm-enabled"));
  await flushAsyncWork();
  // A new active identity legitimately mounts its own stream. Flush query
  // notifications deterministically instead of racing the old effect cleanup.
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  await flushAsyncWork();

  expect(cabStream.close).toHaveBeenCalledOnce();
  expect(accessStream.close).toHaveBeenCalledOnce();
  expect(FakeEventSource.instances).toHaveLength(expectedStreams);
  if (expectedStreams === 3) expect(FakeEventSource.instances[2].url).toBe("/api/changes/events");
  expect(fetchAccess).toHaveBeenCalledTimes(4);
});

it("keeps the stream alive after a temporary check failure and reconciles on reconnect", async () => {
  const fetchAccess = vi.fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(response(200, { id: "alice", isActive: true }))
    .mockResolvedValueOnce(response(200, [{ key: "itsm", enabled: true }]));
  vi.stubGlobal("fetch", fetchAccess);
  const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
  const stream = renderAuthWithStream();
  stream.dispatchEvent(new Event("error"));
  await waitFor(() => expect(fetchAccess).toHaveBeenCalledTimes(1));
  expect(stream.close).not.toHaveBeenCalled();

  // EventSource retries on its own; the next failure checks access again.
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  stream.dispatchEvent(new Event("error"));
  await waitFor(() => expect(fetchAccess).toHaveBeenCalledTimes(3));
  expect(stream.close).not.toHaveBeenCalled();
  stream.dispatchEvent(new Event("open"));
  expect(invalidate.mock.calls.map(([options]) => options?.queryKey)).toEqual([
    ["/api/changes"], ["/api/alerts"],
  ]);
});