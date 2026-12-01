import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Cloud, Database, HardDrive, Loader2, RotateCcw, Save, Server, ShieldCheck, TestTube2 } from "lucide-react";
import { useHasPermission } from "@/hooks/use-auth";
import { useLanguage } from "@/hooks/use-language";
import {
  useDocumentStorageStatus,
  useSaveDocumentStorage,
  useTestDocumentStoragePath,
  type DocumentStorageBackend,
  type DocumentStorageMode,
} from "@/hooks/use-document-storage";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const DEFAULT_UPLOAD_PATH = "/var/lib/assetflow/uploads";

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB", "PB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${units[unit]}`;
}

function backendLabel(backend: DocumentStorageBackend, translate: (english: string, arabic: string) => string) {
  if (backend === "local") return translate("Local / Network Path (Offline Ready)", "مسار محلي / شبكي (جاهز للعمل دون اتصال)");
  if (backend === "cloud") return translate("Cloud Storage", "التخزين السحابي");
  return translate("Unavailable", "غير متاح");
}

export function DocumentStorageCard() {
  const canManageSettings = useHasPermission("system_admin");
  if (!canManageSettings) return null;
  return <DocumentStorageCardContent />;
}

function DocumentStorageCardContent() {
  const { t, language } = useLanguage();
  const translate = (english: string, arabic: string) => {
    const translated = t(english);
    return language === "ar" && translated === english ? arabic : translated;
  };
  const statusQuery = useDocumentStorageStatus();
  const testPathMutation = useTestDocumentStoragePath();
  const saveMutation = useSaveDocumentStorage();
  const [mode, setMode] = useState<DocumentStorageMode>("auto");
  const [localPath, setLocalPath] = useState(DEFAULT_UPLOAD_PATH);
  const [saveMessage, setSaveMessage] = useState<"saved" | null>(null);
  const initialized = useRef(false);
  const isArabic = language === "ar";

  useEffect(() => {
    if (statusQuery.data && !initialized.current) {
      initialized.current = true;
      setMode(statusQuery.data.mode);
      setLocalPath(statusQuery.data.localPath);
    }
  }, [statusQuery.data]);

  const status = statusQuery.data;
  const isBusy = saveMutation.isPending || testPathMutation.isPending;
  const isDirty = !!status && (mode !== status.mode || localPath !== status.localPath);
  const backendState = status?.effectiveBackend ?? "unavailable";
  const statusTone = backendState === "unavailable"
    ? "border-amber-300 bg-amber-50/70 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
    : "border-emerald-300 bg-emerald-50/70 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200";

  const handleModeChange = (value: string) => {
    setMode(value as DocumentStorageMode);
    setSaveMessage(null);
    testPathMutation.reset();
    saveMutation.reset();
  };

  const handlePathChange = (value: string) => {
    setLocalPath(value);
    setSaveMessage(null);
    testPathMutation.reset();
    saveMutation.reset();
  };

  const handleTestPath = () => {
    setSaveMessage(null);
    testPathMutation.reset();
    saveMutation.reset();
    testPathMutation.mutate({ localPath: localPath.trim() });
  };

  const handleSave = () => {
    setSaveMessage(null);
    saveMutation.mutate({ mode, localPath: localPath.trim() }, {
      onSuccess: saved => {
        setMode(saved.mode);
        setLocalPath(saved.localPath);
        setSaveMessage("saved");
      },
    });
  };

  const handleReset = () => {
    setLocalPath(DEFAULT_UPLOAD_PATH);
    setSaveMessage(null);
    testPathMutation.reset();
    saveMutation.reset();
  };

  const mutationError = saveMutation.error ?? testPathMutation.error;

  return (
    <Card dir={isArabic ? "rtl" : "ltr"} className="overflow-hidden border-border/80 shadow-sm" data-testid="card-document-storage">
      <CardHeader className="border-b bg-muted/25 pb-5">
        <div className={`flex items-start gap-3 ${isArabic ? "flex-row-reverse text-right" : ""}`}>
          <div className="mt-0.5 rounded-lg border border-primary/15 bg-primary/10 p-2.5 text-primary">
            <Database className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <div className={`flex flex-wrap items-center gap-2 ${isArabic ? "justify-end" : ""}`}>
              <CardTitle className="text-lg">
                {translate("Document & Backup Evidence Storage", "تخزين المستندات وأدلة النسخ الاحتياطي")}
              </CardTitle>
              <Badge variant="outline" className="gap-1.5 border-border bg-background/70 text-[11px] font-medium">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                {translate("Administrator control", "إعداد للمسؤول")}
              </Badge>
            </div>
            <CardDescription className="mt-1 max-w-3xl leading-relaxed">
              {translate(
                "Choose where uploaded documents and backup evidence are stored. Existing files are preserved when this setting changes.",
                "حدد موقع تخزين المستندات المرفوعة وأدلة النسخ الاحتياطي. تظل الملفات الحالية محفوظة عند تغيير هذا الإعداد.",
              )}
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-6 p-4 sm:p-6">
        {statusQuery.isLoading && (
          <div className="space-y-4" aria-label={translate("Loading storage settings", "جارٍ تحميل إعدادات التخزين")} aria-busy="true">
            <div className="h-4 w-40 animate-pulse rounded bg-muted" />
            <div className="h-10 w-full animate-pulse rounded-lg bg-muted" />
            <div className="h-24 w-full animate-pulse rounded-lg bg-muted" />
          </div>
        )}

        {statusQuery.isError && (
          <Alert variant="destructive" className="items-start">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>{translate("Storage settings could not be loaded", "تعذر تحميل إعدادات التخزين")}</AlertTitle>
            <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{statusQuery.error.message || translate("Check your connection and retry.", "تحقق من الاتصال ثم أعد المحاولة.")}</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void statusQuery.refetch()}>
                {translate("Retry", "إعادة المحاولة")}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {status && (
          <>
            <section
              aria-label={translate("Live storage status", "حالة التخزين المباشرة")}
              className={`rounded-xl border p-4 ${statusTone}`}
              role="status"
              aria-live="polite"
              data-testid="document-storage-live-status"
            >
              <div className={`flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between ${isArabic ? "sm:flex-row-reverse" : ""}`}>
                <div className={`flex min-w-0 items-start gap-3 ${isArabic ? "flex-row-reverse text-right" : ""}`}>
                  <div className="mt-0.5 shrink-0">
                    {backendState === "local" ? <HardDrive className="h-5 w-5" aria-hidden="true" /> : backendState === "cloud" ? <Cloud className="h-5 w-5" aria-hidden="true" /> : <AlertCircle className="h-5 w-5" aria-hidden="true" />}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">{translate("Active storage backend", "مساحة التخزين النشطة")}</p>
                      <Badge variant="outline" className={`mt-1 whitespace-normal border-current/30 ${statusTone}`}>
                        {backendLabel(status.effectiveBackend, translate)}
                      </Badge>
                  </div>
                </div>
                <div className={`grid min-w-0 gap-3 text-sm sm:min-w-[min(100%,22rem)] ${isArabic ? "text-right sm:text-left" : "sm:text-right"}`}>
                  <div className="min-w-0">
                    <p className="text-xs font-medium uppercase tracking-wide opacity-70">{translate("Resolved path", "المسار المعتمد")}</p>
                    <p className="mt-1 break-all font-mono text-xs" dir="ltr">{status.resolvedPath || translate("Not available", "غير متاح")}</p>
                  </div>
                  <div>
                    <p className="text-xs font-medium uppercase tracking-wide opacity-70">{translate("Free space", "المساحة المتاحة")}</p>
                    <p className="mt-1 font-semibold">
                      {status.freeBytes == null ? "—" : formatBytes(status.freeBytes)}
                      {status.totalBytes != null && <span className="font-normal opacity-75"> / {formatBytes(status.totalBytes)}</span>}
                    </p>
                  </div>
                </div>
              </div>
              {status.effectiveBackend === "unavailable" && !status.localPathAvailable && (
                <p className="mt-3 border-t border-current/15 pt-3 text-xs">
                  {translate("The configured local path is not currently available to the server.", "المسار المحلي المحدد غير متاح حالياً للخادم.")}
                </p>
              )}
              {status.mode === "cloud" && !status.cloudAvailable && (
                <p className="mt-3 border-t border-current/15 pt-3 text-xs">
                  {translate("Cloud storage is selected but is not available in the current server configuration.", "التخزين السحابي محدد لكنه غير متاح في إعدادات الخادم الحالية.")}
                </p>
              )}
            </section>

            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,0.8fr)]">
              <div className="space-y-5">
                <div className="space-y-2">
                  <Label htmlFor="document-storage-mode">{translate("Storage mode", "وضع التخزين")}</Label>
                  <Select value={mode} onValueChange={handleModeChange}>
                    <SelectTrigger id="document-storage-mode" aria-label={translate("Storage mode", "وضع التخزين")} dir={isArabic ? "rtl" : "ltr"}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">{translate("Auto", "تلقائي")}</SelectItem>
                      <SelectItem value="local">{translate("Local / Network Mount Path", "مسار محلي / نقطة تحميل شبكة")}</SelectItem>
                      <SelectItem value="cloud">{translate("Cloud Storage", "التخزين السحابي")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {mode === "auto"
                      ? translate("Auto prefers available App Storage and falls back to the local path when cloud storage is unavailable.", "يفضل الوضع التلقائي App Storage عند توفره، ويرجع إلى المسار المحلي عند تعذر التخزين السحابي.")
                      : mode === "local"
                        ? translate("Local mode writes to the configured directory or mounted network share.", "يحفظ الوضع المحلي في المجلد المحدد أو مشاركة الشبكة المحمّلة.")
                        : translate("Cloud remains selectable if unavailable; the server will explain any configuration requirement when you save.", "يمكن تحديد السحابة حتى إن لم تكن متاحة؛ سيعرض الخادم متطلبات الإعداد عند الحفظ.")}
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="document-storage-path">{translate("Local / network mount path", "مسار محلي / نقطة تحميل الشبكة")}</Label>
                  <div className={`flex flex-col gap-2 sm:flex-row ${isArabic ? "sm:flex-row-reverse" : ""}`}>
                    <Input
                      id="document-storage-path"
                      value={localPath}
                      onChange={event => handlePathChange(event.target.value)}
                      placeholder={DEFAULT_UPLOAD_PATH}
                      autoComplete="off"
                      spellCheck={false}
                      dir="ltr"
                      className="min-w-0 font-mono text-sm"
                      data-testid="input-document-storage-path"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleTestPath}
                      disabled={testPathMutation.isPending || !localPath.trim()}
                      className="shrink-0"
                      data-testid="button-test-document-storage-path"
                    >
                      {testPathMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <TestTube2 className="h-4 w-4" aria-hidden="true" />}
                      {testPathMutation.isPending ? translate("Testing…", "جارٍ الاختبار…") : translate("Test Path", "اختبار المسار")}
                    </Button>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {translate(
                      "Use an absolute path on the server. The field remains editable in Auto or Cloud mode for the next local fallback.",
                      "استخدم مساراً مطلقاً على الخادم. يبقى الحقل قابلاً للتحرير في الوضع التلقائي أو السحابي لاستخدامه عند الرجوع إلى التخزين المحلي.",
                    )}
                  </p>
                </div>
              </div>

              <aside className="rounded-xl border bg-muted/25 p-4">
                <div className={`mb-3 flex items-center gap-2 ${isArabic ? "flex-row-reverse" : ""}`}>
                  <Server className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  <h3 className="text-sm font-semibold">{translate("Mount guidance", "إرشادات التحميل")}</h3>
                </div>
                <ul className={`space-y-2.5 text-xs leading-relaxed text-muted-foreground ${isArabic ? "text-right" : ""}`}>
                   <li>{translate("Ubuntu local directories, NAS mounts, and Windows SMB shares mounted under /mnt work 100% offline.", "تعمل مجلدات Ubuntu المحلية ووحدات NAS ومشاركات Windows SMB المحمّلة ضمن ‎/mnt دون اتصال بالإنترنت بنسبة 100٪.")}</li>
                  <li>{translate("UNC paths must be mounted on Ubuntu first; enter the resulting mounted path, such as /mnt/evidence.", "يجب تحميل مسارات UNC على Ubuntu أولاً؛ أدخل مسار التحميل الناتج مثل ‎/mnt/evidence.")}</li>
                  <li>{translate("Ensure the AssetFlow service account can read and write to the directory.", "تأكد من أن حساب خدمة AssetFlow لديه صلاحية القراءة والكتابة في المجلد.")}</li>
                </ul>
              </aside>
            </div>

            {testPathMutation.data && (
              <Alert className="border-emerald-300 bg-emerald-50/70 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-100" role="status" data-testid="document-storage-test-result">
                <Check className="h-4 w-4" />
                <AlertTitle>{translate("Path test passed", "نجح اختبار المسار")}</AlertTitle>
                <AlertDescription>
                  <span dir="ltr" className="break-all font-mono text-xs">{testPathMutation.data.path}</span>
                  <span className="mx-1">·</span>
                  {translate("Free space", "المساحة المتاحة")} <strong>{formatBytes(testPathMutation.data.freeBytes)}</strong>
                  <span className="mx-1">/</span>
                  {formatBytes(testPathMutation.data.totalBytes)} {translate("total", "إجمالي")}
                </AlertDescription>
              </Alert>
            )}

            {mutationError && (
              <Alert variant="destructive" data-testid="document-storage-action-error">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>{translate("Storage change was not applied", "لم يتم تطبيق تغيير التخزين")}</AlertTitle>
                <AlertDescription>{mutationError.message || translate("The server rejected the request. Review the configuration and try again.", "رفض الخادم الطلب. راجع الإعدادات ثم أعد المحاولة.")}</AlertDescription>
              </Alert>
            )}

            {saveMessage === "saved" && !mutationError && (
              <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400" role="status" aria-live="polite">
                <Check className="h-4 w-4" aria-hidden="true" />
                {translate("Storage settings saved.", "تم حفظ إعدادات التخزين.")}
              </p>
            )}

            <div className={`flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-between ${isArabic ? "sm:flex-row-reverse" : ""}`}>
              <p className="text-xs text-muted-foreground">
                {isDirty
                  ? translate("Unsaved changes", "تغييرات غير محفوظة")
                  : translate("Settings are up to date", "الإعدادات محدثة")}
              </p>
              <div className={`flex flex-col gap-2 sm:flex-row ${isArabic ? "sm:flex-row-reverse" : ""}`}>
                <Button type="button" variant="outline" onClick={handleReset} disabled={isBusy} data-testid="button-reset-document-storage">
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  {translate("Reset to Default (/var/lib/assetflow/uploads)", "إعادة إلى الافتراضي (/var/lib/assetflow/uploads)")}
                </Button>
                <Button
                  type="button"
                  onClick={handleSave}
                  disabled={!isDirty || isBusy || !localPath.trim()}
                  data-testid="button-save-document-storage"
                >
                  {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
                  {saveMutation.isPending ? translate("Saving…", "جارٍ الحفظ…") : translate("Save", "حفظ")}
                </Button>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default DocumentStorageCard;
