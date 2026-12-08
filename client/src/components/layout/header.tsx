import { useEffect, useState } from "react";
import { Search, Plus, Bell, Shield, Wrench, DollarSign, Monitor, AlertTriangle, UserCheck, FileSignature, CalendarDays, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useModules } from "@/hooks/use-modules";
import { useLanguage } from "@/hooks/use-language";
import { useAuth } from "@/hooks/use-auth";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  addDismissedAlerts,
  getAlertDismissalKey,
  readDismissedAlerts,
  saveDismissedAlerts,
  type DismissedAlertMap,
} from "@/lib/alert-dismissals";

interface Alert {
  type: "warranty" | "maintenance" | "budget" | "license" | "ticket" | "cab" | "service_contract" | "incident_sla" | "project_risk_review" | "project_risk_review_unassigned" | "change_blackout" | "account_security";
  title?: string;
  message: string;
  severity: "critical" | "warning" | "info" | "high" | "medium" | "low";
  assetId?: number;
  budgetId?: number;
  ticketId?: string;
  changeId?: string;
  notificationId?: string;
  riskId?: string;
  scheduleId?: number;
  incidentId?: string;
  contractId?: number;
  projectId?: string;
  link?: string;
}

interface HeaderProps {
  title: string;
  description?: string;
  onAddClick?: () => void;
  addButtonText?: string;
  showAddButton?: boolean;
  showSearch?: boolean;
  compactTitleActions?: boolean;
  utilityBar?: boolean;
  searchPlaceholder?: string;
  onSearch?: (query: string) => void;
  children?: React.ReactNode;
}

const alertIcons: Record<string, React.ComponentType<{ className?: string }>> = {
  warranty: Shield,
  maintenance: Wrench,
  budget: DollarSign,
  license: Monitor,
  ticket: AlertTriangle,
  cab: UserCheck,
  service_contract: FileSignature,
  incident_sla: AlertTriangle,
  project_risk_review: Shield,
  change_blackout: CalendarDays,
  account_security: Shield,
};

const severityColors: Record<string, string> = {
  critical: "text-destructive",
  high: "text-destructive",
  warning: "text-yellow-600 dark:text-yellow-400",
  medium: "text-yellow-600 dark:text-yellow-400",
  info: "text-blue-600 dark:text-blue-400",
  low: "text-blue-600 dark:text-blue-400",
};

const alertNav: Record<string, string> = {
  warranty: "/assets",
  maintenance: "/maintenance",
  budget: "/budgets",
  license: "/assets",
  ticket: "/tickets",
  cab: "/changes",
  service_contract: "/service-contracts",
  incident_sla: "/incidents/tracker",
  project_risk_review: "/projects",
  change_blackout: "/changes/tracker",
  account_security: "/users",
};

export default function Header({
  title,
  description = "",
  onAddClick,
  addButtonText = "Add Item",
  showAddButton = true,
  showSearch = true,
  compactTitleActions = false,
  utilityBar = false,
  searchPlaceholder = "Search...",
  onSearch,
  children,
}: HeaderProps) {
  const [open, setOpen] = useState(false);
  const [pendingBlackoutReadIds, setPendingBlackoutReadIds] = useState<Set<string>>(new Set());
  const [, navigate] = useLocation();
  const { t } = useLanguage();
  const { user } = useAuth();
  const { toast } = useToast();
  const { isModuleEnabled } = useModules();
  const userId = user?.id ?? null;
  const [dismissalState, setDismissalState] = useState<{
    userId: string | null;
    dismissed: DismissedAlertMap;
  }>(() => ({
    userId,
    dismissed: userId ? readDismissedAlerts(userId) : {},
  }));
  const dismissedAlertKeys = dismissalState.userId === userId
    ? dismissalState.dismissed
    : userId
      ? readDismissedAlerts(userId)
      : dismissalState.dismissed;

  useEffect(() => {
    setDismissalState({
      userId,
      dismissed: userId ? readDismissedAlerts(userId) : {},
    });
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    const key = `assetflow-alert-dismissals:v1:${encodeURIComponent(userId)}`;
    const syncDismissals = (event: StorageEvent) => {
      if (event.key !== key) return;
      setDismissalState({
        userId,
        dismissed: readDismissedAlerts(userId),
      });
    };
    window.addEventListener("storage", syncDismissals);
    return () => window.removeEventListener("storage", syncDismissals);
  }, [userId]);

  const assetEnabled = isModuleEnabled("asset_management");
  const itsmEnabled = isModuleEnabled("itsm");
  const projectsEnabled = isModuleEnabled("project_management");
  const markBlackoutRead = async (notificationId: string) => {
    setPendingBlackoutReadIds(current => new Set(current).add(notificationId));
    try {
      await apiRequest("PATCH", `/api/notifications/${encodeURIComponent(notificationId)}/read`);
      await queryClient.invalidateQueries({ queryKey: ["/api/alerts"] });
    } catch {
      toast({ title: t("Unable to mark alert as read"), variant: "destructive" });
    } finally {
      setPendingBlackoutReadIds(current => {
        const next = new Set(current);
        next.delete(notificationId);
        return next;
      });
    }
  };

  const { data: allAlerts = [] } = useQuery<Alert[]>({
    queryKey: ["/api/alerts"],
    refetchInterval: 60_000,
    // Account-security notices are core and must remain reachable without
    // any optional business module enabled.
    enabled: true,
  });
  const alerts = allAlerts.filter(alert => {
    if (alert.type === "account_security") return true;
    if (alert.type === "project_risk_review" || alert.type === "project_risk_review_unassigned") return projectsEnabled;
    if (["ticket", "cab", "incident_sla", "change_blackout"].includes(alert.type)) return itsmEnabled;
    return assetEnabled;
  }).filter(alert => !dismissedAlertKeys[getAlertDismissalKey(alert)]);

  const criticalCount = alerts.filter((a) => a.severity === "critical" || a.severity === "high").length;
  const badgeCount = alerts.length;
  const dismissAlerts = (alertKeys: string[]) => {
    const nextDismissed = addDismissedAlerts(dismissedAlertKeys, alertKeys);
    if (userId) saveDismissedAlerts(userId, nextDismissed);
    setDismissalState({ userId, dismissed: nextDismissed });
  };

  const grouped: Record<string, Alert[]> = {};
  for (const alert of alerts) {
    const group = alert.type === "project_risk_review_unassigned" ? "project_risk_review" : alert.type;
    if (!grouped[group]) grouped[group] = [];
    grouped[group].push(alert);
  }

  return (
    <header
      className={compactTitleActions ? "bg-background px-3 py-3 sm:px-4" : "bg-card px-4 py-5 md:px-8 md:py-6"}
      data-testid="page-header"
    >
      {/* Row 1: Title + Bell (always visible) */}
      <div className={utilityBar
        ? "flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
        : compactTitleActions
        ? "executive-dashboard-header-panel flex flex-col items-stretch gap-3 rounded-xl border px-4 py-3 shadow-sm lg:flex-row lg:items-center lg:justify-between"
        : "flex flex-col items-stretch gap-3 sm:flex-row sm:items-start sm:justify-between"}
        data-testid={compactTitleActions ? "executive-dashboard-header-panel" : undefined}
      >
        <div className={`min-w-0 flex-1 ${compactTitleActions ? "text-start" : ""}`}>
          <h1 className={`font-bold tracking-tight text-foreground leading-tight ${compactTitleActions ? "text-xl md:text-2xl" : "text-[1.35rem] md:text-2xl"}`} data-testid="page-title">
            {t(title)}
          </h1>
          {description && <p className={`mt-1 text-sm leading-relaxed text-muted-foreground ${compactTitleActions ? "text-start" : ""}`} data-testid="page-description">
            {t(description)}
          </p>}
        </div>

        {/* Bell always stays in the top-right corner on mobile */}
        <div className={utilityBar
          ? "flex min-w-0 items-center gap-2 sm:ms-auto"
          : compactTitleActions
          ? "flex w-full min-w-0 flex-col items-stretch gap-2 lg:w-auto lg:flex-row lg:items-center lg:shrink-0"
          : "grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:flex sm:w-auto sm:shrink-0"}>
          {compactTitleActions && children && <div className="min-w-0 flex-1 lg:max-w-[650px]">{children}</div>}
          {showAddButton && onAddClick && (
              <Button onClick={onAddClick} aria-label={t(addButtonText)} data-testid="add-button" size="sm" className="col-span-2 w-full sm:col-span-1 sm:w-auto sm:shrink-0">
              <Plus className="h-4 w-4" />
                <span>{t(addButtonText)}</span>
            </Button>
          )}
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <button
                className={`relative h-11 w-11 shrink-0 rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground ${compactTitleActions ? "self-end lg:self-auto" : ""}`}
                data-testid="notifications-button"
                aria-label={badgeCount > 0 ? `${t("Notifications")}, ${badgeCount} ${t("alerts")}` : t("Notifications")}
              >
                <Bell className="h-5 w-5" />
                {badgeCount > 0 && (
                  <span className={`absolute -top-1 end-0 min-w-[16px] h-4 text-[9px] font-bold flex items-center justify-center rounded-full px-1 ${criticalCount > 0 ? "bg-destructive text-destructive-foreground" : "bg-yellow-600 text-white"}`}>
                    {badgeCount > 99 ? "99+" : badgeCount}
                  </span>
                )}
                {badgeCount === 0 && (
                  <span className="absolute -top-0.5 end-0 w-2.5 h-2.5 bg-muted rounded-full" />
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-96 p-0">
              <div className="flex items-center justify-between px-4 py-3 border-b">
                <span className="font-semibold text-sm">{t("Notifications")}</span>
                <div className="flex items-center gap-2">
                  {badgeCount > 0 && (
                    <Badge variant="secondary" className="text-xs">
                      {badgeCount} {badgeCount === 1 ? t("alert") : t("alerts")}
                    </Badge>
                  )}
                  {badgeCount > 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs"
                      aria-label={t("Clear all alerts")}
                      onClick={() => dismissAlerts(alerts.map(getAlertDismissalKey))}
                    >
                      {t("Clear all")}
                    </Button>
                  )}
                </div>
              </div>
              {badgeCount === 0 ? (
                <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                  <Bell className="h-8 w-8 mx-auto mb-2 opacity-30" />
                  {t("No alerts at this time")}
                </div>
              ) : (
                <ScrollArea className="max-h-[400px]">
                  {Object.entries(grouped).map(([type, items]) => {
                    const Icon = alertIcons[type] ?? Bell;
                    return (
                      <div key={type} className="border-b last:border-0">
                        <div className="px-4 py-2 bg-muted/50">
                          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                            <Icon className="h-3 w-3" />
                            {t(type === "project_risk_review" ? "Project Risk Reviews" : type === "account_security" ? "Account Security Alerts" : type === "warranty" ? "Warranty Expiring" : type === "maintenance" ? "Overdue Maintenance" : type === "budget" ? "Budget Alerts" : type === "ticket" ? "Ticket SLA Alerts" : type === "incident_sla" ? "Incident SLA Escalations" : type === "cab" ? "CAB Votes" : type === "change_blackout" ? "Change Blackout Alerts" : type === "service_contract" ? "Support Contract Renewals" : "License Alerts")}
                          </span>
                        </div>
                        {items.map((alert, idx) => (
                          <div key={alert.notificationId ?? `${type}-${idx}`} className="flex items-center gap-2 px-4 py-3 hover:bg-accent">
                            <button
                              type="button"
                              className="min-w-0 flex-1 text-start"
                              onClick={() => {
                                navigate(alert.link ?? alertNav[alert.type] ?? "/");
                                setOpen(false);
                              }}
                            >
                              <p className={`text-sm font-medium ${severityColors[alert.severity]}`}>
                                {alert.message}
                              </p>
                            </button>
                            {alert.type === "change_blackout" && alert.notificationId && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="shrink-0 px-2 text-xs"
                                aria-label={t("Mark as read")}
                                disabled={pendingBlackoutReadIds.has(alert.notificationId)}
                                onClick={() => void markBlackoutRead(alert.notificationId!)}
                              >
                                {t("Mark as read")}
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 shrink-0 text-muted-foreground"
                              aria-label={t("Dismiss alert")}
                              onClick={() => dismissAlerts([getAlertDismissalKey(alert)])}
                            >
                              <X className="h-4 w-4" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </ScrollArea>
              )}
            </PopoverContent>
          </Popover>
        </div>
      </div>

      {/* Row 2: Existing search and page controls share one responsive toolbar. */}
      {!compactTitleActions && (showSearch && onSearch || children) && <div className="mt-5 flex flex-col items-stretch gap-3 rounded-xl border border-border bg-background p-3 sm:flex-row sm:flex-wrap sm:items-center">
        {showSearch && onSearch && <div className="relative min-w-0 flex-1 basis-full sm:basis-56">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground h-4 w-4" />
          <Input type="text" placeholder={t(searchPlaceholder)} className="w-full border-transparent bg-card ps-10 pe-4 shadow-none focus-visible:border-ring" onChange={(e) => onSearch(e.target.value)} data-testid="search-input" />
        </div>}

        <div className="flex w-full max-w-full flex-col items-stretch gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
          {children}
        </div>
      </div>}
    </header>
  );
}
