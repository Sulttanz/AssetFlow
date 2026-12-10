import { ChangeCatalogSection } from "@/components/service-catalog/change-catalog-section";
import { useAuth } from "@/hooks/use-auth";
import { canManageServiceCatalog } from "@shared/service-catalog";

export default function ChangeCatalogPage() {
  const { user } = useAuth();
  const canManage = canManageServiceCatalog(user) ||
    Boolean(user?.permissions?.some(permission => ["change_manage", "system_admin"].includes(permission)));

  return (
    <main className="min-h-[100dvh] bg-background p-4 text-foreground sm:p-7" data-testid="changes-catalog-page">
      <div className="mx-auto max-w-7xl">
        <ChangeCatalogSection canManage={canManage} standalone />
      </div>
    </main>
  );
}
