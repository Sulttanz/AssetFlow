import { createContext, ReactNode, useContext, useEffect, useState } from "react";
import {
  useQuery,
  useMutation,
  UseMutationResult,
} from "@tanstack/react-query";
import { insertUserSchema, User as SelectUser, InsertUser, UserWithDetails } from "@shared/schema";
import {
  getQueryFn,
  apiRequest,
  queryClient,
  notifyOtherTabsOfSessionRevocation,
  subscribeToSessionRevocation,
} from "../lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { ModuleSettingView } from "@/hooks/use-modules";
import { installIdleLogout } from "@/lib/idle-timeout";
import { DEFAULT_SESSION_IDLE_TIMEOUT_MS } from "@shared/session-policy";

type AuthenticatedUser = UserWithDetails & { sessionIdleTimeoutMs?: number };
type CabAlertStatus = "none" | "paused" | "reconnecting" | "access-check-unavailable";
type AuthContextType = {
  user: AuthenticatedUser | null;
  isLoading: boolean;
  error: Error | null;
  cabAlertStatus: CabAlertStatus;
  loginMutation: UseMutationResult<AuthenticatedUser, Error, LoginData>;
  logoutMutation: UseMutationResult<void, Error, void>;
  registerMutation: UseMutationResult<SelectUser, Error, InsertUser>;
};

type LoginData = Pick<InsertUser, "username" | "password">;

const ITSM_ACCESS_RECHECK_INTERVAL_MS = 30_000;
const AUTH_SESSION_RECHECK_INTERVAL_MS = 5 * 60_000;
const CAB_RECONNECT_NOTICE_DELAY_MS = 5_000;
const CAB_ACCESS_FAILURE_NOTICE_DELAY_MS = 60_000;

export const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const { toast } = useToast();
  const [cabAlertStatus, setCabAlertStatus] = useState<CabAlertStatus>("none");
  const {
    data: user,
    error,
    isLoading,
  } = useQuery<AuthenticatedUser | undefined, Error>({
    queryKey: ["/api/user"],
    queryFn: getQueryFn({ on401: "returnNull" }),
    staleTime: 1000 * 60 * 5, // 5 minutes
    gcTime: 1000 * 60 * 10, // 10 minutes (previously cacheTime)
  });

  useEffect(() => subscribeToSessionRevocation(queryClient), []);

  useEffect(() => {
    if (!user?.id) return;
    let checkingSession = false;
    let hiddenSince = document.visibilityState === "hidden" ? Date.now() : null;
    let refreshProtectedDataAfterCheck = false;

    const refreshProtectedQueries = () => {
      void queryClient.invalidateQueries({
        predicate: (query) => {
          const endpoint = query.queryKey[0];
          return typeof endpoint === "string" &&
            endpoint.startsWith("/api/") &&
            endpoint !== "/api/user";
        },
      });
    };

    const checkSession = (refreshProtectedData = false) => {
      if (document.visibilityState === "hidden") return;
      refreshProtectedDataAfterCheck ||= refreshProtectedData;
      if (checkingSession) return;
      checkingSession = true;
      void queryClient.fetchQuery<AuthenticatedUser | null>({
        queryKey: ["/api/user"],
        queryFn: getQueryFn({ on401: "returnNull", expectedUserId: user.id }),
        staleTime: 0,
      }).then((currentUser) => {
        const shouldRefreshProtectedData = refreshProtectedDataAfterCheck;
        refreshProtectedDataAfterCheck = false;
        if (
          shouldRefreshProtectedData &&
          currentUser?.id === user.id &&
          currentUser.isActive
        ) {
          refreshProtectedQueries();
        }
      }).catch(() => {
        // A network or server failure is not proof that the session was revoked.
        refreshProtectedDataAfterCheck = false;
      }).finally(() => {
        checkingSession = false;
        if (refreshProtectedDataAfterCheck && document.visibilityState !== "hidden") {
          checkSession(true);
        }
      });
    };

    const shouldRefreshAfterHiddenPeriod = () => {
      if (hiddenSince === null) return false;
      const wasHiddenLongEnough = Date.now() - hiddenSince >= AUTH_SESSION_RECHECK_INTERVAL_MS;
      hiddenSince = null;
      return wasHiddenLongEnough;
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenSince ??= Date.now();
        return;
      }
      checkSession(shouldRefreshAfterHiddenPeriod());
    };
    const handleForegroundReturn = () => {
      checkSession(shouldRefreshAfterHiddenPeriod());
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) handleForegroundReturn();
    };

    const interval = setInterval(checkSession, AUTH_SESSION_RECHECK_INTERVAL_MS);
    window.addEventListener("focus", handleForegroundReturn);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);

    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", handleForegroundReturn);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) return;
    const idleTimeoutMs = user.sessionIdleTimeoutMs ?? DEFAULT_SESSION_IDLE_TIMEOUT_MS;
    const keepAliveIntervalMs = Math.min(2 * 60_000, idleTimeoutMs / 3);
    let lastKeepAlive = Date.now();
    return installIdleLogout(() => {
      const abort = new AbortController();
      const timeout = setTimeout(() => abort.abort(), 5000);
      void apiRequest("POST", "/api/logout", undefined, { signal: abort.signal })
        .then(() => {
          // Only revoke other tabs after the server confirms this logout.
          notifyOtherTabsOfSessionRevocation(user.id);
        })
        .catch(() => undefined)
        .finally(() => {
          clearTimeout(timeout);
          queryClient.setQueryData(["/api/user"], null);
          queryClient.clear();
          window.location.replace("/auth?reason=idle");
        });
    }, idleTimeoutMs, () => {
      if (Date.now() - lastKeepAlive < keepAliveIntervalMs) return;
      lastKeepAlive = Date.now();
      // Renew active readers' sessions even on pages with no polling or writes.
      void apiRequest("GET", "/api/user").catch(() => undefined);
    }, `assetflow_activity_${user.id}`);
  }, [user?.id, user?.sessionIdleTimeoutMs]);

  useEffect(() => {
    if (!user?.id) {
      setCabAlertStatus("none");
      return;
    }
    let disposed = false;
    let checkingAccess = false;
    let pendingAccessCheck = false;
    let itsmDisabled = false;
    let events: EventSource | null = null;
    let accessEvents: EventSource | null = null;
    let accessRecheckTimer: ReturnType<typeof setTimeout> | undefined;
    let reconnectNoticeTimer: ReturnType<typeof setTimeout> | undefined;
    let accessFailureNoticeTimer: ReturnType<typeof setTimeout> | undefined;
    let accessFailureNoticeVisible = false;
    let connectionGeneration = 0;
    const refreshCab = () => {
      queryClient.invalidateQueries({ queryKey: ["/api/changes"] });
      queryClient.invalidateQueries({ queryKey: ["/api/alerts"] });
    };

    const clearReconnectNoticeTimer = () => {
      if (reconnectNoticeTimer) clearTimeout(reconnectNoticeTimer);
      reconnectNoticeTimer = undefined;
    };

    const clearAccessFailureNoticeTimer = () => {
      if (accessFailureNoticeTimer) clearTimeout(accessFailureNoticeTimer);
      accessFailureNoticeTimer = undefined;
      const wasVisible = accessFailureNoticeVisible;
      accessFailureNoticeVisible = false;
      return wasVisible;
    };

    const clearRecoveryNoticeTimers = () => {
      clearReconnectNoticeTimer();
      clearAccessFailureNoticeTimer();
    };

    const scheduleReconnectNotice = () => {
      if (disposed || reconnectNoticeTimer) return;
      reconnectNoticeTimer = setTimeout(() => {
        reconnectNoticeTimer = undefined;
        if (!disposed && !itsmDisabled && !accessFailureNoticeVisible) {
          setCabAlertStatus("reconnecting");
        }
      }, CAB_RECONNECT_NOTICE_DELAY_MS);
    };

    const scheduleAccessFailureNotice = () => {
      if (disposed || accessFailureNoticeTimer) return;
      accessFailureNoticeTimer = setTimeout(() => {
        accessFailureNoticeTimer = undefined;
        if (!disposed) {
          accessFailureNoticeVisible = true;
          setCabAlertStatus("access-check-unavailable");
        }
      }, CAB_ACCESS_FAILURE_NOTICE_DELAY_MS);
    };

    const fetchCurrentUser = async () => {
      const response = await apiRequest("GET", "/api/user");
      const currentUser = await response.json() as UserWithDetails | null;
      const cachedUser = queryClient.getQueryData<{ id?: string } | null>(["/api/user"]);
      if (!disposed && cachedUser?.id === user.id) {
        queryClient.setQueryData(["/api/user"], currentUser);
      }
      return currentUser;
    };

    const closeEvents = () => {
      if (!events) return;
      events.removeEventListener("open", handleEventsOpen);
      events.removeEventListener("cab-change", refreshCab);
      events.removeEventListener("error", handleError);
      events.close();
      events = null;
    };

    const closeAccessEvents = () => {
      if (!accessEvents) return;
      accessEvents.removeEventListener("itsm-enabled", handleItsmEnabled);
      accessEvents.removeEventListener("error", handleAccessEventsError);
      accessEvents.close();
      accessEvents = null;
    };

    function handleEventsOpen() {
      connectionGeneration += 1;
      clearRecoveryNoticeTimers();
      if (!itsmDisabled) setCabAlertStatus("none");
      refreshCab();
    }

    function handleItsmEnabled() {
      void checkForRestoredAccess();
    }

    function handleAccessEventsError() {
      // Stop native EventSource retries while access is paused. The normal
      // access check will try the signal stream again on its next interval.
      closeAccessEvents();
      scheduleAccessRecheck();
    }

    const startAccessEvents = () => {
      if (disposed || !itsmDisabled || accessEvents) return;
      const source = new EventSource("/api/module-settings/events");
      accessEvents = source;
      source.addEventListener("itsm-enabled", handleItsmEnabled);
      source.addEventListener("error", handleAccessEventsError);
    };

    const scheduleAccessRecheck = () => {
      if (disposed || !itsmDisabled || accessRecheckTimer) return;
      accessRecheckTimer = setTimeout(() => {
        accessRecheckTimer = undefined;
        void checkForRestoredAccess();
      }, ITSM_ACCESS_RECHECK_INTERVAL_MS);
    };

    const checkForRestoredAccess = async () => {
      if (disposed || !itsmDisabled) return;
      if (checkingAccess) {
        pendingAccessCheck = true;
        return;
      }
      checkingAccess = true;
      try {
        const modules = await queryClient.fetchQuery<ModuleSettingView[]>({
          queryKey: ["/api/module-settings"],
          staleTime: 0,
        });
        if (disposed || !itsmDisabled) return;
        const itsmModule = modules.find((module) => module.key === "itsm");
        if (!itsmModule?.enabled) {
          clearRecoveryNoticeTimers();
          setCabAlertStatus("paused");
          scheduleAccessRecheck();
          startAccessEvents();
          return;
        }

        // Access may have changed while the CAB stream was paused. Confirm the
        // same active user is still signed in before starting another stream.
        const currentUser = await fetchCurrentUser();
        if (disposed || !itsmDisabled) return;
        if (!currentUser || !currentUser.isActive || currentUser.id !== user.id) {
          itsmDisabled = false;
          clearRecoveryNoticeTimers();
          setCabAlertStatus("none");
          closeAccessEvents();
          return;
        }

        itsmDisabled = false;
        clearReconnectNoticeTimer();
        clearAccessFailureNoticeTimer();
        setCabAlertStatus("reconnecting");
        closeAccessEvents();
        startEvents();
      } catch {
        // Keep checking at a low frequency if the access endpoint is temporarily
        // unavailable; do not leave EventSource reconnecting while ITSM is off.
        scheduleAccessFailureNotice();
        scheduleAccessRecheck();
      } finally {
        checkingAccess = false;
        if (!itsmDisabled) {
          pendingAccessCheck = false;
        } else if (pendingAccessCheck) {
          pendingAccessCheck = false;
          void checkForRestoredAccess();
        }
      }
    };

    const reconcileAccess = async (source: EventSource) => {
      if (checkingAccess || disposed || source !== events) return;
      const generation = connectionGeneration;
      checkingAccess = true;
      try {
        // The normal auth query is cached for five minutes; a failed stream needs
        // a fresh server answer before EventSource is allowed to keep retrying.
        const currentUser = await fetchCurrentUser();
        if (disposed || source !== events) return;
        if (!currentUser || !currentUser.isActive || currentUser.id !== user.id) {
          clearRecoveryNoticeTimers();
          setCabAlertStatus("none");
          closeEvents();
          return;
        }
        const modules = await queryClient.fetchQuery<ModuleSettingView[]>({
          queryKey: ["/api/module-settings"],
          staleTime: 0,
        });
        if (disposed || source !== events || generation !== connectionGeneration) return;
        const wasAccessFailureVisible = clearAccessFailureNoticeTimer();
        if (
          !disposed &&
          source === events &&
          modules.some((module) => module.key === "itsm" && !module.enabled)
        ) {
          itsmDisabled = true;
          clearRecoveryNoticeTimers();
          setCabAlertStatus("paused");
          closeEvents();
          scheduleAccessRecheck();
          startAccessEvents();
        } else if (!disposed && source === events && wasAccessFailureVisible) {
          clearReconnectNoticeTimer();
          setCabAlertStatus("reconnecting");
        }
      } catch {
        // A failed access check can be a network outage; keep EventSource's
        // automatic reconnect so an authorized user recovers when it clears.
        if (!disposed && source === events && generation === connectionGeneration) {
          scheduleAccessFailureNotice();
        }
      } finally {
        checkingAccess = false;
      }
    };

    function handleError() {
      if (events) {
        scheduleReconnectNotice();
        void reconcileAccess(events);
      }
    }

    function startEvents() {
      if (disposed || events || itsmDisabled) return;
      const source = new EventSource("/api/changes/events");
      events = source;
      source.addEventListener("open", handleEventsOpen);
      source.addEventListener("cab-change", refreshCab);
      source.addEventListener("error", handleError);
    }

    // A reconnect can miss events; reconcile with the server each time it opens.
    startEvents();
    return () => {
      disposed = true;
      clearRecoveryNoticeTimers();
      setCabAlertStatus("none");
      if (accessRecheckTimer) clearTimeout(accessRecheckTimer);
      closeEvents();
      closeAccessEvents();
    };
  }, [user?.id]);

  const loginMutation = useMutation<AuthenticatedUser, Error, LoginData>({
    mutationFn: async (credentials: LoginData) => {
      const res = await apiRequest("POST", "/api/login", credentials);
      return await res.json() as AuthenticatedUser;
    },
    onSuccess: async (signedInUser) => {
      const previousUser = queryClient.getQueryData<{ id?: string }>(["/api/user"]);
      const isAccountSwitch = typeof previousUser?.id === "string" && previousUser.id !== signedInUser.id;
      // The new server session supersedes any check made before login.
      await queryClient.cancelQueries({ queryKey: ["/api/user"], exact: true });
      if (isAccountSwitch) {
        // Stop work started for the previous account before replacing its cache.
        await queryClient.cancelQueries();
        queryClient.setQueryData(["/api/user"], null);
        queryClient.removeQueries({
          predicate: (query) => query.queryKey[0] !== "/api/user",
        });
        notifyOtherTabsOfSessionRevocation(previousUser.id!);
      } else {
        // A successful login replaces this account's previous session; notify
        // only tabs that still hold this user's cached private state.
        notifyOtherTabsOfSessionRevocation(signedInUser.id);
      }
      // Fetch full permissions without reusing the previous account's guarded
      // recheck function (the login response alone is not a complete user).
      void queryClient.fetchQuery({
        queryKey: ["/api/user"],
        queryFn: getQueryFn({ on401: "returnNull" }),
        staleTime: 0,
      }).catch(() => undefined);
      toast({
        title: "Login successful",
        description: "Welcome back!",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Login failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const registerMutation = useMutation({
    mutationFn: async (credentials: InsertUser) => {
      const res = await apiRequest("POST", "/api/register", credentials);
      return await res.json();
    },
    onSuccess: (user: SelectUser) => {
      toast({
        title: "User created successfully",
        description: `Account created for ${user.username}`,
      });
      // Don't automatically log in after registration since this is admin-only
      queryClient.invalidateQueries({ queryKey: ["/api/users"] });
    },
    onError: (error: Error) => {
      toast({
        title: "User creation failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const logoutMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/logout");
    },
    onSuccess: () => {
      const currentUser = queryClient.getQueryData<{ id?: string }>(["/api/user"]);
      if (typeof currentUser?.id === "string") {
        notifyOtherTabsOfSessionRevocation(currentUser.id);
      }
      queryClient.setQueryData(["/api/user"], null);
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] !== "/api/user",
      });
      queryClient.getMutationCache().clear();
      toast({
        title: "Logged out successfully",
        description: "You have been signed out.",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Logout failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  return (
    <AuthContext.Provider
      value={{
        user: user ?? null,
        isLoading,
        error,
        cabAlertStatus,
        loginMutation,
        logoutMutation,
        registerMutation,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}

// Permission checking utilities
export function useHasPermission(permission: string): boolean {
  const { user } = useAuth();
  return user?.permissions?.includes(permission) ?? false;
}

export function useHasAnyPermission(permissions: string[]): boolean {
  const { user } = useAuth();
  if (!user?.permissions) return false;
  return permissions.some(permission => user.permissions!.includes(permission));
}