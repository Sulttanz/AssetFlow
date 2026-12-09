import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Activity, AlertCircle, Check, Mail, Send, ShieldCheck } from "lucide-react";
import {
  DEFAULT_OUTBOUND_EMAIL_OFFBOARDING_RECIPIENTS,
  OUTBOUND_EMAIL_OFFBOARDING_GROUP_KEYS,
  type OutboundEmailOffboardingGroup,
  type OutboundEmailOffboardingRecipients,
} from "@shared/schema";
import { useHasPermission } from "@/hooks/use-auth";
import { useLanguage } from "@/hooks/use-language";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

type SecurityMode = "starttls" | "ssl" | "none";
type EmailSettings = {
  enabled: boolean;
  host: string;
  port: number;
  securityMode: SecurityMode;
  username: string;
  fromName: string;
  fromEmail: string;
  replyToEmail: string;
  applicationBaseUrl: string;
  hasPassword: boolean;
  status: "configured" | "not_configured" | "last_test_failed";
  lastTestAt: string | null;
  lastTestStatus: "never" | "success" | "failed";
  lastTestMessage: string | null;
  alertCategories: {
    incidentSla: boolean;
    serviceRequests: boolean;
    criticalOverdue: boolean;
    offboarding: boolean;
  };
  offboardingRecipients: OutboundEmailOffboardingRecipients;
};

type SettingsDraft = Omit<EmailSettings, "hasPassword" | "status" | "lastTestAt" | "lastTestStatus" | "lastTestMessage">;
type SavePayload = SettingsDraft & { password?: string; clearPassword?: boolean };

const QUERY_KEY = ["/api/system-settings/email"];

const EMPTY_SETTINGS: SettingsDraft = {
  enabled: false,
  host: "",
  port: 587,
  securityMode: "starttls",
  username: "",
  fromName: "",
  fromEmail: "",
  replyToEmail: "",
  applicationBaseUrl: "",
  alertCategories: {
    incidentSla: false,
    serviceRequests: false,
    criticalOverdue: false,
    offboarding: false,
  },
  offboardingRecipients: DEFAULT_OUTBOUND_EMAIL_OFFBOARDING_RECIPIENTS,
};

const OFFBOARDING_GROUP_LABELS: Record<OutboundEmailOffboardingGroup, string> = {
  employee: "Departing employee",
  hr: "Human Resources",
  manager: "Employee's direct manager",
  itManagement: "IT management & System Administrators",
  department: "Department manager",
};
const OFFBOARDING_GROUP_HELP: Record<OutboundEmailOffboardingGroup, string> = {
  employee: "Uses the departing employee's email address from their employee profile.",
  hr: "Add the HR email addresses that should receive offboarding notices.",
  manager: "Uses the direct manager email recorded on the employee profile.",
  itManagement: "Automatically includes active IT Managers and System Administrators.",
  department: "Uses the manager email configured for the employee's department.",
};

function uniqueEmailAddresses(values: unknown[]): string[] {
  const addresses = new Map<string, string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const email = value.trim();
    if (!email) continue;
    const normalized = email.toLowerCase();
    if (!addresses.has(normalized)) addresses.set(normalized, email);
  }
  return Array.from(addresses.values());
}

function parseAddressList(value: string): string[] {
  return uniqueEmailAddresses(value.split(/[\n,;]+/));
}

function isValidEmailAddress(value: string): boolean {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function editableSettings(settings: EmailSettings): SettingsDraft {
  const savedRecipients = settings.offboardingRecipients ?? DEFAULT_OUTBOUND_EMAIL_OFFBOARDING_RECIPIENTS;
  const legacyCustomEmails = OUTBOUND_EMAIL_OFFBOARDING_GROUP_KEYS
    .filter(group => group !== "hr")
    .flatMap(group => savedRecipients[group]?.emails ?? []);
  return {
    enabled: settings.enabled,
    host: settings.host,
    port: settings.port,
    securityMode: settings.securityMode,
    username: settings.username,
    fromName: settings.fromName,
    fromEmail: settings.fromEmail,
    replyToEmail: settings.replyToEmail,
    applicationBaseUrl: settings.applicationBaseUrl,
    alertCategories: { ...settings.alertCategories },
    offboardingRecipients: {
      ...Object.fromEntries(OUTBOUND_EMAIL_OFFBOARDING_GROUP_KEYS.map(group => [
        group,
        {
          enabled: savedRecipients[group]?.enabled ??
            DEFAULT_OUTBOUND_EMAIL_OFFBOARDING_RECIPIENTS[group].enabled,
          emails: group === "hr" ? uniqueEmailAddresses(savedRecipients[group]?.emails ?? []) : [],
        },
      ])),
      ccEmails: uniqueEmailAddresses([
        ...(savedRecipients.ccEmails ?? []),
        ...legacyCustomEmails,
      ]),
    } as OutboundEmailOffboardingRecipients,
  };
}

export function OutboundEmailSettingsCard() {
  const canManageSettings = useHasPermission("system_admin");
  if (!canManageSettings) return null;
  return <OutboundEmailSettingsContent />;
}

function OutboundEmailSettingsContent() {
  const { t, language } = useLanguage();
  const { toast } = useToast();
  const isArabic = language === "ar";
  const translate = (english: string) => t(english);
  const settingsQuery = useQuery<EmailSettings>({ queryKey: QUERY_KEY });
  const [draft, setDraft] = useState<SettingsDraft>(EMPTY_SETTINGS);
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [testRecipient, setTestRecipient] = useState("");
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    if (settingsQuery.data && !initialized) {
      setDraft(editableSettings(settingsQuery.data));
      setInitialized(true);
    }
  }, [settingsQuery.data, initialized]);

  const updateField = <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => {
    setDraft(current => ({ ...current, [key]: value }));
  };
  const updateCategory = (key: keyof SettingsDraft["alertCategories"], checked: boolean) => {
    setDraft(current => ({
      ...current,
      alertCategories: { ...current.alertCategories, [key]: checked },
    }));
  };
  const updateOffboardingGroup = (
    key: OutboundEmailOffboardingGroup,
    update: Partial<OutboundEmailOffboardingRecipients[OutboundEmailOffboardingGroup]>,
  ) => {
    setDraft(current => ({
      ...current,
      offboardingRecipients: {
        ...current.offboardingRecipients,
        [key]: { ...current.offboardingRecipients[key], ...update },
      },
    }));
  };
  const updateCcEmails = (emails: string[]) => {
    setDraft(current => ({
      ...current,
      offboardingRecipients: {
        ...current.offboardingRecipients,
        ccEmails: emails,
      },
    }));
  };

  const saveMutation = useMutation({
    mutationFn: async (payload: SavePayload) => {
      const response = await apiRequest("PUT", "/api/system-settings/email", payload);
      return response.json() as Promise<EmailSettings>;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      setPassword("");
      setClearPassword(false);
      toast({ title: translate("Email settings saved"), description: translate("Outbound email configuration has been updated.") });
    },
    onError: (error: Error) => {
      toast({ title: translate("Could not save email settings"), description: error.message || translate("Review the configuration and try again."), variant: "destructive" });
    },
  });

  const testMutation = useMutation({
    mutationFn: async (recipient: string) => {
      const response = await apiRequest("POST", "/api/system-settings/email/test", { recipient });
      return response.json() as Promise<{ success: boolean; message: string; testedAt: string }>;
    },
    onSuccess: result => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast({
        title: result.success ? translate("Test email sent") : translate("Test email failed"),
        description: result.message,
        variant: result.success ? "default" : "destructive",
      });
    },
    onError: (error: Error) => toast({
      title: translate("Test email failed"),
      description: error.message || translate("The test message could not be sent."),
      variant: "destructive",
    }),
  });

  const status = settingsQuery.data;
  const isDirty = useMemo(() => {
    if (!status) return false;
    return JSON.stringify(draft) !== JSON.stringify(editableSettings(status)) || !!password || clearPassword;
  }, [draft, status, password, clearPassword]);
  const isBusy = saveMutation.isPending || testMutation.isPending;
  const ccEmails = draft.offboardingRecipients.ccEmails ?? [];
  const hasInvalidRecipientEmail =
    draft.offboardingRecipients.hr.emails.some(email => !isValidEmailAddress(email)) ||
    ccEmails.some(email => !isValidEmailAddress(email));
  const hasTooManyRecipientEmails =
    draft.offboardingRecipients.hr.emails.length + ccEmails.length > 100;
  const statusTone = status?.status === "configured"
    ? "border-teal-300 bg-teal-50/70 text-teal-950 dark:border-teal-800 dark:bg-teal-950/30 dark:text-teal-100"
    : status?.status === "last_test_failed"
      ? "border-rose-300 bg-rose-50/70 text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
      : "border-amber-300 bg-amber-50/70 text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100";
  const statusLabel = status?.status === "configured"
    ? translate("Configured")
    : status?.status === "last_test_failed"
      ? translate("Last test failed")
      : translate("Not configured");

  const handleSave = () => {
    const payload: SavePayload = {
      ...draft,
      alertCategories: { ...draft.alertCategories },
      offboardingRecipients: {
        ...Object.fromEntries(OUTBOUND_EMAIL_OFFBOARDING_GROUP_KEYS.map(group => [
          group,
          {
            ...draft.offboardingRecipients[group],
            emails: group === "hr"
              ? draft.offboardingRecipients[group].emails.map(email => email.trim())
              : [],
          },
        ])),
        ccEmails: ccEmails.map(email => email.trim()),
      } as OutboundEmailOffboardingRecipients,
    };
    if (password) payload.password = password;
    if (clearPassword) payload.clearPassword = true;
    saveMutation.mutate(payload);
  };

  if (settingsQuery.isLoading) {
    return (
      <Card className="overflow-hidden border-border/80" aria-busy="true" aria-label={translate("Loading email settings")}>
        <CardHeader className="border-b bg-muted/25"><div className="h-5 w-48 animate-pulse rounded bg-muted" /><div className="h-4 w-80 max-w-full animate-pulse rounded bg-muted" /></CardHeader>
        <CardContent className="space-y-4 p-5"><div className="h-16 animate-pulse rounded-xl bg-muted" /><div className="h-36 animate-pulse rounded-xl bg-muted" /></CardContent>
      </Card>
    );
  }

  return (
    <Card dir={isArabic ? "rtl" : "ltr"} className="overflow-hidden border-border/80 shadow-sm" data-testid="card-outbound-email">
      <CardHeader className="border-b bg-muted/25 pb-5">
        <div className={`flex items-start gap-3 ${isArabic ? "flex-row-reverse text-right" : ""}`}>
          <div className="mt-0.5 rounded-lg border border-teal-700/15 bg-teal-700/10 p-2.5 text-teal-800 dark:text-teal-300">
            <Mail className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <div className={`flex flex-wrap items-center gap-2 ${isArabic ? "justify-end" : ""}`}>
              <CardTitle className="text-lg">{translate("Outbound email")}</CardTitle>
              <Badge variant="outline" className="gap-1.5 border-border bg-background/70 text-[11px] font-medium">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                {translate("Administrator control")}
              </Badge>
            </div>
            <CardDescription className="mt-1 max-w-3xl leading-relaxed">
              {translate("Configure the mail relay used for operational alerts. Credentials are write-only and never shown here.")}
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-6 p-4 sm:p-6">
        {settingsQuery.isError && (
          <Alert variant="destructive" className="items-start">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>{translate("Email settings could not be loaded")}</AlertTitle>
            <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{settingsQuery.error.message || translate("Check your connection and retry.")}</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void settingsQuery.refetch()}>{translate("Retry")}</Button>
            </AlertDescription>
          </Alert>
        )}

        {status && (
          <>
            <section className={`rounded-xl border p-4 ${statusTone}`} role="status" aria-live="polite">
              <div className={`flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between ${isArabic ? "sm:flex-row-reverse" : ""}`}>
                <div className={`flex items-center gap-3 ${isArabic ? "flex-row-reverse" : ""}`}>
                  <Activity className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-semibold">{translate("Delivery status")}</p>
                    <p className="mt-0.5 text-xs opacity-80">{status.enabled ? translate("Email delivery is enabled") : translate("Email delivery is disabled")}</p>
                  </div>
                </div>
                <Badge variant="outline" className={`w-fit border-current/30 bg-background/50 ${statusTone}`}>{statusLabel}</Badge>
              </div>
              <div className={`mt-3 grid gap-3 border-t border-current/15 pt-3 text-xs sm:grid-cols-2 ${isArabic ? "text-right" : ""}`}>
                <p><span className="font-semibold">{translate("Last test")}:</span> {status.lastTestAt ? new Date(status.lastTestAt).toLocaleString(language === "ar" ? "ar" : undefined) : translate("Never tested")}</p>
                {status.lastTestMessage && <p className="break-words"><span className="font-semibold">{translate("Result")}:</span> {status.lastTestMessage}</p>}
              </div>
            </section>

            <div className={`flex items-center justify-between gap-4 rounded-xl border bg-background/70 p-4 ${isArabic ? "flex-row-reverse" : ""}`}>
              <div className={isArabic ? "text-right" : ""}>
                <Label htmlFor="outbound-email-enabled" className="text-sm font-semibold">{translate("Enable outbound email")}</Label>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{translate("When off, no operational email alerts are sent.")}</p>
              </div>
              <Switch id="outbound-email-enabled" checked={draft.enabled} onCheckedChange={value => updateField("enabled", value)} aria-label={translate("Enable outbound email")} />
            </div>

            <section className="space-y-4" aria-labelledby="email-server-heading">
              <div className={`flex items-center justify-between border-b pb-2 ${isArabic ? "flex-row-reverse" : ""}`}>
                <h3 id="email-server-heading" className="text-sm font-semibold">{translate("Mail server")}</h3>
                <span className="text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{translate("Connection")}</span>
              </div>
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
                <div className="space-y-2">
                  <Label htmlFor="email-host">{translate("SMTP host")}</Label>
                  <Input id="email-host" value={draft.host} onChange={event => updateField("host", event.target.value)} placeholder="smtp.example.com" dir="ltr" autoComplete="off" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="email-port">{translate("Port")}</Label>
                  <Input id="email-port" type="number" min="1" max="65535" value={draft.port} onChange={event => updateField("port", Number(event.target.value))} dir="ltr" inputMode="numeric" />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="email-security">{translate("Transport security")}</Label>
                  <Select value={draft.securityMode} onValueChange={value => updateField("securityMode", value as SecurityMode)}>
                    <SelectTrigger id="email-security"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="starttls">{translate("STARTTLS")}</SelectItem>
                      <SelectItem value="ssl">{translate("SSL / TLS")}</SelectItem>
                      <SelectItem value="none">{translate("None")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="email-username">{translate("Username")}</Label>
                  <Input id="email-username" value={draft.username} onChange={event => updateField("username", event.target.value)} autoComplete="username" dir="ltr" />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="email-password">{translate("Password")}</Label>
                <Input id="email-password" type="password" value={password} onChange={event => { setPassword(event.target.value); setClearPassword(false); }} placeholder={status.hasPassword ? translate("Saved password · leave blank to keep") : translate("Enter relay password")} autoComplete="new-password" dir="ltr" />
                <p className="text-xs leading-relaxed text-muted-foreground">{translate("For security, the saved password is never returned. Enter a new value only to replace it.")}</p>
                {status.hasPassword && (
                  <label className={`flex w-fit cursor-pointer items-center gap-2 text-xs text-muted-foreground ${isArabic ? "flex-row-reverse" : ""}`}>
                    <input type="checkbox" checked={clearPassword} onChange={event => { setClearPassword(event.target.checked); if (event.target.checked) setPassword(""); }} className="h-4 w-4 accent-teal-700" />
                    {translate("Remove saved password")}
                  </label>
                )}
              </div>
            </section>

            <section className="space-y-4" aria-labelledby="sender-heading">
              <div className={`flex items-center justify-between border-b pb-2 ${isArabic ? "flex-row-reverse" : ""}`}>
                <h3 id="sender-heading" className="text-sm font-semibold">{translate("Sender identity")}</h3>
                <span className="text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{translate("Message details")}</span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="email-from-name">{translate("From name")}</Label>
                  <Input id="email-from-name" value={draft.fromName} onChange={event => updateField("fromName", event.target.value)} autoComplete="organization" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="email-from-address">{translate("From email")}</Label>
                  <Input id="email-from-address" type="email" value={draft.fromEmail} onChange={event => updateField("fromEmail", event.target.value)} placeholder="alerts@example.com" dir="ltr" autoComplete="email" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="email-reply-to">{translate("Reply-to email")}</Label>
                  <Input id="email-reply-to" type="email" value={draft.replyToEmail} onChange={event => updateField("replyToEmail", event.target.value)} placeholder="support@example.com" dir="ltr" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="email-base-url">{translate("Application base URL")}</Label>
                  <Input id="email-base-url" type="url" value={draft.applicationBaseUrl} onChange={event => updateField("applicationBaseUrl", event.target.value)} placeholder="https://assets.example.com" dir="ltr" />
                </div>
              </div>
            </section>

            <section className="space-y-3" aria-labelledby="alert-categories-heading">
              <div className={`border-b pb-2 ${isArabic ? "text-right" : ""}`}>
                <h3 id="alert-categories-heading" className="text-sm font-semibold">{translate("Alert categories")}</h3>
                <p className="mt-1 text-xs text-muted-foreground">{translate("Choose which operational events may send email notifications.")}</p>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {([
                  ["incidentSla", "Incident SLA alerts"],
                  ["serviceRequests", "Service request updates"],
                  ["criticalOverdue", "Critical overdue alerts"],
                  ["offboarding", "Offboarding notifications"],
                ] as const).map(([key, label]) => (
                  <label key={key} className={`flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2.5 transition-colors hover:bg-muted/40 ${isArabic ? "flex-row-reverse" : ""}`}>
                    <span className={`text-sm ${isArabic ? "text-right" : ""}`}>{translate(label)}</span>
                    <Switch checked={draft.alertCategories[key]} onCheckedChange={value => updateCategory(key, value)} aria-label={translate(label)} />
                  </label>
                ))}
              </div>
            </section>

            <section className="space-y-4" aria-labelledby="offboarding-recipients-heading">
              <div className={`border-b pb-2 ${isArabic ? "text-right" : ""}`}>
                <h3 id="offboarding-recipients-heading" className="text-sm font-semibold">{translate("Offboarding recipient groups")}</h3>
                <p className="mt-1 text-xs text-muted-foreground">{translate("Choose who receives offboarding notices. The offboarding alert category must also be enabled.")}</p>
              </div>
              <div className="grid gap-3 lg:grid-cols-2">
                {OUTBOUND_EMAIL_OFFBOARDING_GROUP_KEYS.map(group => {
                  const groupSettings = draft.offboardingRecipients[group];
                  const isHrGroup = group === "hr";
                  const hasInvalidEmail = isHrGroup && groupSettings.emails.some(email => !isValidEmailAddress(email));
                  const label = translate(OFFBOARDING_GROUP_LABELS[group]);
                  const emailFieldId = `offboarding-recipients-${group}`;
                  return (
                    <div key={group} className="space-y-3 rounded-lg border bg-background/70 p-4">
                      <div className={`flex items-start justify-between gap-3 ${isArabic ? "flex-row-reverse" : ""}`}>
                        <div className={isArabic ? "text-right" : ""}>
                          <p className="text-sm font-semibold">{label}</p>
                          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{translate(OFFBOARDING_GROUP_HELP[group])}</p>
                        </div>
                        <Switch
                          checked={groupSettings.enabled}
                          onCheckedChange={enabled => updateOffboardingGroup(group, { enabled })}
                          aria-label={`${translate("Enable recipient group")}: ${label}`}
                        />
                      </div>
                      {isHrGroup && <div className="space-y-2">
                        <Label htmlFor={emailFieldId} className="text-xs">{translate("HR email addresses")}</Label>
                        <Textarea
                          id={emailFieldId}
                          value={groupSettings.emails.join("\n")}
                          onChange={event => updateOffboardingGroup(group, { emails: parseAddressList(event.target.value) })}
                          placeholder={translate("Enter addresses one per line or separated by commas")}
                          dir="ltr"
                          rows={3}
                          aria-invalid={hasInvalidEmail}
                          aria-describedby={hasInvalidEmail ? `${emailFieldId}-error` : undefined}
                        />
                        {hasInvalidEmail && <p id={`${emailFieldId}-error`} role="alert" className="text-xs text-destructive">{translate("Enter valid email addresses.")}</p>}
                      </div>}
                    </div>
                  );
                })}
              </div>
              <div className="space-y-2 rounded-lg border bg-background/70 p-4">
                <Label htmlFor="offboarding-cc-emails" className="text-sm font-semibold">{translate("Additional / CC recipients")}</Label>
                <p className="text-xs leading-relaxed text-muted-foreground">{translate("Optional. These addresses receive offboarding notices regardless of recipient group switches.")}</p>
                <Textarea
                  id="offboarding-cc-emails"
                  value={ccEmails.join("\n")}
                  onChange={event => updateCcEmails(parseAddressList(event.target.value))}
                  placeholder={translate("Enter addresses one per line or separated by commas")}
                  dir="ltr"
                  rows={3}
                  aria-invalid={ccEmails.some(email => !isValidEmailAddress(email))}
                  aria-describedby={ccEmails.some(email => !isValidEmailAddress(email)) ? "offboarding-cc-emails-error" : undefined}
                />
                {ccEmails.some(email => !isValidEmailAddress(email)) && <p id="offboarding-cc-emails-error" role="alert" className="text-xs text-destructive">{translate("Enter valid email addresses.")}</p>}
                {hasTooManyRecipientEmails && <p role="alert" className="text-xs text-destructive">{translate("Use no more than 100 offboarding recipient addresses.")}</p>}
              </div>
            </section>

            <section className="rounded-xl border border-dashed bg-muted/20 p-4">
              <div className={`grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end ${isArabic ? "sm:[direction:rtl]" : ""}`}>
                <div className="space-y-2">
                  <Label htmlFor="email-test-recipient">{translate("Send a test message")}</Label>
                  <p className="text-xs leading-relaxed text-muted-foreground">{translate("Testing is manual and sends one message to the address you enter.")}</p>
                  <Input id="email-test-recipient" type="email" value={testRecipient} onChange={event => setTestRecipient(event.target.value)} placeholder={translate("recipient@company.com")} dir="ltr" autoComplete="email" />
                </div>
                <Button type="button" variant="outline" onClick={() => testMutation.mutate(testRecipient.trim())} disabled={!testRecipient.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testRecipient.trim()) || testMutation.isPending || !status.enabled || isDirty} data-testid="button-test-outbound-email">
                  <Send className="h-4 w-4" aria-hidden="true" />
                  {testMutation.isPending ? translate("Sending…") : translate("Send test")}
                </Button>
              </div>
              {!status.enabled && <p className={`mt-2 text-xs text-amber-800 dark:text-amber-300 ${isArabic ? "text-right" : ""}`}>{translate("Enable outbound email before sending a test.")}</p>}
              {status.enabled && isDirty && <p className={`mt-2 text-xs text-amber-800 dark:text-amber-300 ${isArabic ? "text-right" : ""}`}>{translate("Email test must use saved settings. Save your changes before testing.")}</p>}
            </section>

            <div className={`flex flex-col-reverse gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between ${isArabic ? "sm:flex-row-reverse" : ""}`}>
              <p className="text-xs text-muted-foreground">{isDirty ? translate("Unsaved changes") : translate("Settings are up to date")}</p>
              <Button type="button" onClick={handleSave} disabled={!isDirty || isBusy || hasInvalidRecipientEmail || hasTooManyRecipientEmails} data-testid="button-save-outbound-email">
                {saveMutation.isPending ? translate("Saving…") : translate("Save email settings")}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default OutboundEmailSettingsCard;
