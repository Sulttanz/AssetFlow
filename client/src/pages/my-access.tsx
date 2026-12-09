import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Header from "@/components/layout/header";
import { formatDateDisplay } from "@/lib/date-utils";
import { getQueryFn } from "@/lib/queryClient";
import { useLanguage } from "@/hooks/use-language";

type PersonalAccessRight = {
  id: string;
  targetName: string;
  targetType: "application" | "server" | "system";
  entitlement: string;
  status: string;
  grantDate: string | null;
  expiresAt: string | null;
  grantType: string;
  ticketReference: string | null;
};

const statusLabels: Record<string, string> = {
  application: "Application",
  server: "Server",
  system: "System",
  active: "Active",
  expiring: "Expiring soon",
  expired: "Expired",
  revoked: "Revoked",
  pending_approval: "Pending approval",
  pending_provisioning: "Pending provisioning",
  inactive: "Inactive",
  permanent: "Permanent",
  time_bound: "Time bound",
};

function labelFor(value: string | null | undefined, t: (text: string) => string) {
  if (!value) return "—";
  const normalized = value.toLowerCase();
  return t(statusLabels[normalized] ?? value.replaceAll("_", " "));
}

export default function MyAccessPage() {
  const { t } = useLanguage();
  const { data: grants = [], isLoading, isError } = useQuery<PersonalAccessRight[]>({
    queryKey: ["/api/my/access-rights"],
    queryFn: getQueryFn({ on401: "throw" }),
  });

  return (
    <div className="flex-1 overflow-y-auto">
      <Header
        title={t("My Access")}
        description={t("View the access currently granted to your account.")}
        showAddButton={false}
        showSearch={false}
      />
      <main className="p-4 sm:p-6">
        <Card>
          <CardContent className="p-0">
            {isLoading ? (
              <div className="space-y-3 p-5" aria-label={t("Loading access grants")}>
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
              </div>
            ) : isError ? (
              <p className="p-6 text-sm text-destructive">{t("Your access grants could not be loaded.")}</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("Target")}</TableHead>
                      <TableHead>{t("Type")}</TableHead>
                      <TableHead>{t("Entitlement")}</TableHead>
                      <TableHead>{t("Status")}</TableHead>
                      <TableHead>{t("Granted")}</TableHead>
                      <TableHead>{t("Expires")}</TableHead>
                      <TableHead>{t("Grant type")}</TableHead>
                      <TableHead>{t("Ticket reference")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {grants.length ? grants.map(grant => (
                      <TableRow key={grant.id}>
                        <TableCell className="min-w-40 font-medium">{grant.targetName || "—"}</TableCell>
                        <TableCell>{t(labelFor(grant.targetType, t))}</TableCell>
                        <TableCell>{grant.entitlement || "—"}</TableCell>
                        <TableCell>
                          <Badge variant={grant.status === "active" ? "secondary" : "outline"}>
                            {t(labelFor(grant.status, t))}
                          </Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{grant.grantDate ? formatDateDisplay(grant.grantDate) : "—"}</TableCell>
                        <TableCell className="whitespace-nowrap">{grant.expiresAt ? formatDateDisplay(grant.expiresAt) : t("No expiry")}</TableCell>
                        <TableCell>{t(labelFor(grant.grantType, t))}</TableCell>
                        <TableCell className="font-mono text-xs">{grant.ticketReference || "—"}</TableCell>
                      </TableRow>
                    )) : (
                      <TableRow>
                        <TableCell colSpan={8} className="h-24 text-center text-muted-foreground">
                          {t("No access grants were found for your account.")}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
