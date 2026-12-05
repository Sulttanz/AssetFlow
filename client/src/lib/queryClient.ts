import { QueryClient, QueryFunction } from "@tanstack/react-query";

const nonSessionUnauthorizedPaths = new Set([
  "/api/login",
  "/api/auth/verify-password",
  // Logout revocation is broadcast explicitly only after a successful response.
  "/api/logout",
]);

const SESSION_REVOCATION_CHANNEL_NAME = "session-revoked";
const SESSION_REVOCATION_STORAGE_KEY = "assetflow:session-revoked";
const SESSION_REVOCATION_STORAGE_MARKER = "revoked";
type SessionRevocationMessage = {
  type: "session-revoked";
  userId: string;
};

let sessionRevocationChannel: BroadcastChannel | null = null;
let defaultChannelSubscriberCount = 0;
let storageRevocationSequence = 0;

function getSessionRevocationChannel() {
  if (typeof window === "undefined" || typeof window.BroadcastChannel !== "function") {
    return null;
  }
  if (!sessionRevocationChannel) {
    try {
      sessionRevocationChannel = new window.BroadcastChannel(SESSION_REVOCATION_CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sessionRevocationChannel;
}

function clearPrivateQueryState(client: QueryClient, expectedUserId?: string) {
  const currentUser = client.getQueryData<{ id?: string }>(["/api/user"]);
  if (!currentUser || (expectedUserId !== undefined && currentUser.id !== expectedUserId)) {
    return false;
  }

  // Update auth state first so protected routes unmount immediately, then
  // discard every other cached response from the revoked session.
  client.setQueryData(["/api/user"], null);
  client.removeQueries({
    predicate: (query) => query.queryKey[0] !== "/api/user",
  });
  client.getMutationCache().clear();
  return true;
}

export function notifyOtherTabsOfSessionRevocation(userId: string) {
  const channel = getSessionRevocationChannel();
  if (channel) {
    channel.postMessage({
      type: "session-revoked",
      userId,
    } satisfies SessionRevocationMessage);
    return;
  }

  if (typeof window === "undefined") return;
  try {
    // Storage events fire in other same-origin tabs, not in the tab that writes.
    // Keep the stored value free of user, session, and query data.
    window.localStorage.removeItem(SESSION_REVOCATION_STORAGE_KEY);
    window.localStorage.setItem(
      SESSION_REVOCATION_STORAGE_KEY,
      `${SESSION_REVOCATION_STORAGE_MARKER}:${Date.now().toString(36)}:${(++storageRevocationSequence).toString(36)}`,
    );
  } catch {
    // Storage can be disabled by browser policy; local revocation still applies.
  }
}

export function subscribeToSessionRevocation(
  client: QueryClient,
  channel = getSessionRevocationChannel(),
) {
  if (!channel) {
    if (typeof window === "undefined") return () => {};
    const listener = (event: StorageEvent) => {
      if (
        event.key !== SESSION_REVOCATION_STORAGE_KEY ||
        typeof event.newValue !== "string" ||
        !event.newValue.startsWith(`${SESSION_REVOCATION_STORAGE_MARKER}:`)
      ) return;
      clearPrivateQueryState(client);
    };
    window.addEventListener("storage", listener);
    return () => window.removeEventListener("storage", listener);
  }

  const usesDefaultChannel = channel === sessionRevocationChannel;
  const listener = (event: MessageEvent<unknown>) => {
    const message = event.data as Partial<SessionRevocationMessage> | null;
    if (
      !message ||
      message.type !== "session-revoked" ||
      typeof message.userId !== "string"
    ) return;
    clearPrivateQueryState(client, message.userId);
  };
  channel.addEventListener("message", listener);
  if (usesDefaultChannel) defaultChannelSubscriberCount++;
  let subscribed = true;
  return () => {
    if (!subscribed) return;
    subscribed = false;
    channel.removeEventListener("message", listener);
    if (usesDefaultChannel && --defaultChannelSubscriberCount === 0) {
      channel.close();
      sessionRevocationChannel = null;
    }
  };
}

function clearPrivateDataForRevokedSession(url: string, status: number, expectedUserId?: string) {
  const path = url.split(/[?#]/, 1)[0];
  if (status !== 401 || nonSessionUnauthorizedPaths.has(path)) return;
  const currentUser = queryClient.getQueryData<{ id?: string }>(["/api/user"]);
  if (
    !currentUser ||
    (expectedUserId !== undefined && currentUser.id !== expectedUserId)
  ) return;
  if (clearPrivateQueryState(queryClient) && typeof currentUser.id === "string") {
    notifyOtherTabsOfSessionRevocation(currentUser.id);
  }
}

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    throw new Error(`${res.status}: ${text}`);
  }
}

function markOutgoingActivity() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("assetflow:api-activity"));
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
  options?: Pick<RequestInit, "signal">,
): Promise<Response> {
  // Polling reads must not keep an otherwise idle browser signed in forever.
  if (!["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) markOutgoingActivity();
  const res = await fetch(url, {
    method,
    headers: data ? { "Content-Type": "application/json" } : {},
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
    signal: options?.signal,
  });

  clearPrivateDataForRevokedSession(url, res.status);
  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn = <T>(options: {
  on401: UnauthorizedBehavior;
  // Session rechecks may finish after logout/account replacement. Check identity
  // before handling status and again after async body parsing, before caching.
  expectedUserId?: string;
}): QueryFunction<T> => {
  const { on401: unauthorizedBehavior, expectedUserId } = options;
  return async ({ queryKey }) => {
    const url = queryKey.join("/") as string;
    const res = await fetch(url, {
      credentials: "include",
    });

    const cachedUser = queryClient.getQueryData<{ id?: string } | null>(["/api/user"]);
    if (expectedUserId !== undefined && cachedUser?.id !== expectedUserId) {
      return (cachedUser ?? null) as T;
    }

    clearPrivateDataForRevokedSession(url, res.status, expectedUserId);
    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null as T;
    }

    await throwIfResNotOk(res);
    const data = await res.json();
    if (expectedUserId !== undefined) {
      const currentUser = queryClient.getQueryData<{ id?: string } | null>(["/api/user"]);
      if (currentUser?.id !== expectedUserId) return (currentUser ?? null) as T;
    }
    return data as T;
  };
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
