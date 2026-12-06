import type { ReactNode } from "react";
import { useUrlFilter } from "@/hooks/use-url-filter";
import { useLanguage } from "@/hooks/use-language";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** Resolve only against records returned by the destination's authorized query. */
export function DeepLinkedRecord<T extends { id: string }>({
  records, loading, error, title, children,
}: {
  records: T[];
  loading: boolean;
  error?: boolean;
  title: string;
  children: (record: T) => ReactNode;
}) {
  const [recordId, setRecordId] = useUrlFilter<string>("recordId", "");
  const { t, language } = useLanguage();
  const record = records.find(item => item.id === recordId);
  return <Dialog open={!!recordId} onOpenChange={open => { if (!open) setRecordId(""); }}>
    <DialogContent dir={language === "ar" ? "rtl" : "ltr"}>
      <DialogHeader>
        <DialogTitle>{t(title)}</DialogTitle>
        <DialogDescription>{t("Source record opened from a dashboard link.")}</DialogDescription>
      </DialogHeader>
      {loading ? <p role="status">{t("Loading source record…")}</p>
        : error || !record ? <p role="alert">{t("This record is unavailable. It may have been removed or you may not have access.")}</p>
        : <section className="space-y-3 break-words" aria-label={t("Source record details")}>
            <p className="text-xs text-muted-foreground">{t("Record ID")}: {record.id}</p>
            {children(record)}
          </section>}
    </DialogContent>
  </Dialog>;
}
