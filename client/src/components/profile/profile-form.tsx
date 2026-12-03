import { useEffect, useState, type FormEvent } from "react";
import { LockKeyhole, Mail, ShieldCheck, UserRound, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/hooks/use-language";

export type ProfilePersonalFields = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  jobTitle: string;
};

export type ProfilePasswordFields = {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
};

export type ProfileAccount = {
  username: string;
  email: string;
  pendingEmail?: string | null;
  firstName: string;
  lastName: string;
  roleLabels: string[];
  department: string;
  status: string;
  phone?: string | null;
  jobTitle?: string | null;
};

export type ProfileFormProps = {
  account: ProfileAccount;
  readOnly?: boolean;
  isBusy?: boolean;
  error?: string | null;
  onSavePersonalFields: (
    fields: ProfilePersonalFields,
  ) => void | Promise<void>;
  onResendEmailVerification: () => void | Promise<void>;
  onCancelEmailChange: () => void | Promise<void>;
  onChangePassword: (
    fields: ProfilePasswordFields,
  ) => void | Promise<void>;
};

function initials(firstName: string, lastName: string) {
  const value = `${firstName.trim().charAt(0)}${lastName.trim().charAt(0)}`;
  return value.toUpperCase() || "U";
}

function Field({
  id,
  label,
  value,
  onChange,
  disabled,
  placeholder,
  type = "text",
  readOnly = false,
  note,
  autoComplete,
}: {
  id: string;
  label: string;
  value: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  type?: string;
  readOnly?: boolean;
  note?: string;
  autoComplete?: string;
}) {
  const { t } = useLanguage();
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-sm font-medium text-foreground">
        {t(label)}
      </Label>
      <Input
        id={id}
        name={id}
        type={type}
        value={value}
        onChange={onChange ? (event) => onChange(event.target.value) : undefined}
        disabled={disabled || readOnly}
        readOnly={readOnly}
        placeholder={placeholder ? t(placeholder) : undefined}
        autoComplete={autoComplete}
        aria-describedby={note ? `${id}-note` : undefined}
        className={
          readOnly
            ? "border-dashed bg-muted/60 text-muted-foreground"
            : undefined
        }
      />
      {note ? (
        <p id={`${id}-note`} className="text-xs leading-5 text-muted-foreground">
          {t(note)}
        </p>
      ) : null}
    </div>
  );
}

export function ProfileForm({
  account,
  readOnly = false,
  isBusy = false,
  error,
  onSavePersonalFields,
  onResendEmailVerification,
  onCancelEmailChange,
  onChangePassword,
}: ProfileFormProps) {
  const { t, language } = useLanguage();
  const [personal, setPersonal] = useState<ProfilePersonalFields>({
    firstName: account.firstName,
    lastName: account.lastName,
    email: account.pendingEmail || account.email,
    phone: account.phone ?? "",
    jobTitle: account.jobTitle ?? "",
  });
  const [passwords, setPasswords] = useState<ProfilePasswordFields>({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [personalError, setPersonalError] = useState<string | null>(null);
  const [passwordSaved, setPasswordSaved] = useState(false);

  useEffect(() => {
    setPersonal(current => ({
      ...current,
      email: account.pendingEmail || account.email,
    }));
  }, [account.email, account.pendingEmail]);

  const setPersonalField = (key: keyof ProfilePersonalFields, value: string) => {
    setPersonal((current) => ({ ...current, [key]: value }));
  };
  const setPasswordField = (key: keyof ProfilePasswordFields, value: string) => {
    setPasswords((current) => ({ ...current, [key]: value }));
    setPasswordError(null);
    setPasswordSaved(false);
  };

  const handlePersonalSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPersonalError(null);
    try {
      await onSavePersonalFields(personal);
    } catch (failure) {
      setPersonalError(failure instanceof Error ? failure.message : t("Your personal details could not be saved. Try again."));
    }
  };

  const handlePasswordSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPasswordError(null);
    setPasswordSaved(false);

    if (
      !passwords.currentPassword ||
      !passwords.newPassword ||
      !passwords.confirmPassword
    ) {
      setPasswordError(t("Complete all three password fields to continue."));
      return;
    }
    if (passwords.newPassword !== passwords.confirmPassword) {
      setPasswordError(t("The new password entries do not match."));
      return;
    }

    try {
      await onChangePassword(passwords);
      setPasswords({
        currentPassword: "",
        newPassword: "",
        confirmPassword: "",
      });
      setPasswordSaved(true);
    } catch (failure) {
      setPasswordError(failure instanceof Error ? failure.message : t("Password could not be changed. Check your current password and try again."));
    }
  };

  const displayName =
    [account.firstName, account.lastName].filter(Boolean).join(" ") ||
    account.username;
  const accountStatus = account.status.trim();

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 pb-8" dir={language === "ar" ? "rtl" : "ltr"}>
      {readOnly ? (
        <div className="rounded-lg border border-primary/20 bg-primary/5 px-4 py-3 text-sm text-foreground">
          {t("This demonstration account is view-only. Profile changes and password updates are disabled.")}
        </div>
      ) : null}
      {error || personalError ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          {error || personalError}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.65fr)_minmax(17rem,0.8fr)]">
        <div className="space-y-6">
          <Card className="overflow-hidden">
            <CardHeader className="border-b border-border/70 bg-muted/30 px-5 py-5 sm:px-6">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/10 text-primary">
                  <UserRound aria-hidden="true" className="size-5" />
                </span>
                <div>
                  <CardTitle className="text-base">{t("Personal details")}</CardTitle>
                  <CardDescription className="mt-1">
                    {t("These details appear in your workspace profile.")}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-5 sm:p-6">
              <form onSubmit={handlePersonalSubmit} className="space-y-6">
                <div className="grid gap-5 sm:grid-cols-2">
                  <Field
                    id="profile-first-name"
                    label="First name"
                    value={personal.firstName}
                    onChange={(value) => setPersonalField("firstName", value)}
                    disabled={isBusy || readOnly}
                    autoComplete="given-name"
                  />
                  <Field
                    id="profile-last-name"
                    label="Last name"
                    value={personal.lastName}
                    onChange={(value) => setPersonalField("lastName", value)}
                    disabled={isBusy || readOnly}
                    autoComplete="family-name"
                  />
                  <Field
                    id="profile-email"
                    label="Email"
                    value={personal.email}
                    onChange={(value) => setPersonalField("email", value)}
                    disabled={isBusy || readOnly}
                    placeholder="name@organization.com"
                    type="email"
                    autoComplete="email"
                    note={account.pendingEmail
                      ? t("Your current email remains active until the new address is verified.")
                      : t("A new email address becomes active only after you verify it.")}
                  />
                  <Field
                    id="profile-phone"
                    label="Phone"
                    value={personal.phone}
                    onChange={(value) => setPersonalField("phone", value)}
                    disabled={isBusy || readOnly}
                    placeholder="Add a contact number"
                    type="tel"
                    autoComplete="tel"
                  />
                  <Field
                    id="profile-job-title"
                    label="Job title"
                    value={personal.jobTitle}
                    onChange={(value) => setPersonalField("jobTitle", value)}
                    disabled={isBusy || readOnly}
                    placeholder="Add your job title"
                    autoComplete="organization-title"
                  />
                </div>
                {account.pendingEmail ? (
                  <section className="rounded-xl border border-amber-300/70 bg-amber-50/70 p-4 dark:border-amber-800 dark:bg-amber-950/25" aria-label={t("Email verification pending")}>
                    <div className="flex items-start gap-3">
                      <Mail className="mt-0.5 size-4 shrink-0 text-amber-800 dark:text-amber-300" aria-hidden="true" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <h3 className="text-sm font-semibold text-amber-950 dark:text-amber-100">{t("Email verification pending")}</h3>
                        <p className="break-all text-sm text-amber-900 dark:text-amber-200">{account.pendingEmail}</p>
                        <p className="text-xs text-amber-900 dark:text-amber-200">
                          <span>{t("Current active email")}: </span>
                          <strong>{account.email}</strong>
                        </p>
                        <p className="text-xs leading-5 text-amber-900/80 dark:text-amber-200/80">
                          {t("Your current email remains active until the new address is verified.")}
                        </p>
                      </div>
                    </div>
                    <div className={`mt-4 flex flex-wrap gap-2 ${language === "ar" ? "justify-start" : ""}`}>
                      <Button type="button" size="sm" variant="outline" disabled={isBusy || readOnly} onClick={() => void onResendEmailVerification()}>
                        <Mail className="size-4" aria-hidden="true" />
                        {t("Resend verification email")}
                      </Button>
                      <Button type="button" size="sm" variant="ghost" disabled={isBusy || readOnly} onClick={() => void onCancelEmailChange()}>
                        <X className="size-4" aria-hidden="true" />
                        {t("Cancel email change")}
                      </Button>
                    </div>
                  </section>
                ) : null}
                <div className="flex flex-col-reverse gap-3 border-t border-border/70 pt-5 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs leading-5 text-muted-foreground">
                    {readOnly ? t("This account cannot change personal details.") : t("Only the fields in this section can be changed here.")}
                  </p>
                  <Button type="submit" disabled={isBusy || readOnly}>
                    {isBusy ? t("Saving…") : t("Save personal details")}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader className="border-b border-border/70 bg-muted/30 px-5 py-5 sm:px-6">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/10 text-primary">
                  <LockKeyhole aria-hidden="true" className="size-5" />
                </span>
                <div>
                  <CardTitle className="text-base">{t("Change password")}</CardTitle>
                  <CardDescription className="mt-1">
                    {t("Confirm your current password before choosing a new one.")}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-5 sm:p-6">
              <form onSubmit={handlePasswordSubmit} className="space-y-5">
                <div className="grid gap-5 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <Field
                      id="profile-current-password"
                      label="Current password"
                      value={passwords.currentPassword}
                      onChange={(value) =>
                        setPasswordField("currentPassword", value)
                      }
                      disabled={isBusy || readOnly}
                      type="password"
                      autoComplete="current-password"
                    />
                  </div>
                  <Field
                    id="profile-new-password"
                    label="New password"
                    value={passwords.newPassword}
                    onChange={(value) => setPasswordField("newPassword", value)}
                    disabled={isBusy || readOnly}
                    type="password"
                    autoComplete="new-password"
                  />
                  <Field
                    id="profile-confirm-password"
                    label="Confirm new password"
                    value={passwords.confirmPassword}
                    onChange={(value) =>
                      setPasswordField("confirmPassword", value)
                    }
                    disabled={isBusy || readOnly}
                    type="password"
                    autoComplete="new-password"
                  />
                </div>
                {passwordError ? (
                  <p role="alert" className="text-sm text-destructive">
                    {passwordError}
                  </p>
                ) : null}
                {passwordSaved ? (
                  <p role="status" className="text-sm text-emerald-700">
                    {t("Password change submitted.")}
                  </p>
                ) : null}
                <div className="flex justify-end border-t border-border/70 pt-5">
                  <Button type="submit" variant="outline" disabled={isBusy || readOnly}>
                    {isBusy ? t("Updating…") : t("Update password")}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-6">
          <Card className="overflow-hidden">
            <div className="h-1.5 bg-primary" aria-hidden="true" />
            <CardContent className="p-5 sm:p-6">
              <div className="flex items-center gap-4">
                <div
                  aria-hidden="true"
                  className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-lg font-semibold tracking-wide text-primary ring-1 ring-inset ring-primary/15"
                >
                  {initials(account.firstName, account.lastName)}
                </div>
                <div className="min-w-0">
                  <h2 className="truncate text-base font-semibold text-foreground">
                    {displayName}
                  </h2>
                  <p className="truncate text-sm text-muted-foreground">
                    @{account.username}
                  </p>
                </div>
              </div>

              <div className="mt-5 flex items-center justify-between gap-3 border-t border-border/70 pt-4">
                <span className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                   {t("Account status")}
                </span>
                <span className="inline-flex items-center gap-2 rounded-full border border-border bg-muted/60 px-2.5 py-1 text-xs font-medium text-foreground">
                  <span
                    aria-hidden="true"
                    className={`size-1.5 rounded-full ${
                      accountStatus.toLowerCase() === "active"
                        ? "bg-emerald-600"
                        : "bg-muted-foreground"
                    }`}
                  />
                  {t(accountStatus || "Not specified")}
                </span>
              </div>
              {account.roleLabels.length > 0 ? (
                <div className="mt-4 flex flex-wrap gap-2" aria-label={t("Roles")}>
                  {account.roleLabels.map((role) => (
                    <span
                      key={role}
                      className="rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground"
                    >
                        {t(role)}
                    </span>
                  ))}
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="px-5 pb-3 pt-5 sm:px-6">
              <div className="flex items-center gap-2">
                <ShieldCheck
                  aria-hidden="true"
                  className="size-4 text-primary"
                />
                  <CardTitle className="text-sm">{t("Protected account details")}</CardTitle>
              </div>
              <CardDescription className="pt-1">
                {t("Identity and access are set by your organization.")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 px-5 pb-5 sm:px-6">
              <Field
                id="profile-username"
                label="Username"
                value={account.username}
                readOnly
                note="Contact an administrator to update this."
              />
              <Field
                id="profile-department"
                label="Department"
                value={t(account.department || "Not assigned")}
                readOnly
              />
              <div className="space-y-2">
                <Label className="text-sm font-medium text-foreground">
                  {t("Access roles")}
                </Label>
                <div className="min-h-10 rounded-lg border border-dashed border-input bg-muted/60 px-3 py-2 text-sm text-muted-foreground">
                  {account.roleLabels.length
                    ? account.roleLabels.join(", ")
                    : t("No roles assigned")}
                </div>
              </div>
              <p className="border-t border-border/70 pt-4 text-xs leading-5 text-muted-foreground">
                {t("Role and department changes require an authorized workspace administrator.")}
              </p>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

export default ProfileForm;
