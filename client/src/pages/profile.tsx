import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import Header from "@/components/layout/header";
import { ProfileForm } from "@/components/profile/profile-form";
import type {
  ProfileAccount,
  ProfilePasswordFields,
  ProfilePersonalFields,
} from "@/components/profile/profile-form";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { useLanguage } from "@/hooks/use-language";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { isDemoViewer } from "@shared/demo-viewer";

function apiMessageFromError(error: unknown): { message: string; code?: string } {
  const raw = error instanceof Error ? error.message : "";
  const jsonStart = raw.indexOf("{");
  if (jsonStart >= 0) {
    try {
      const body = JSON.parse(raw.slice(jsonStart)) as { message?: unknown; code?: unknown };
      return {
        message: typeof body.message === "string" ? body.message : raw,
        code: typeof body.code === "string" ? body.code : undefined,
      };
    } catch {
      // Keep the original request error if the response is not JSON.
    }
  }
  return { message: raw || "Request failed." };
}

function localizedEmailDeliveryError(error: unknown, t: (text: string) => string) {
  const parsed = apiMessageFromError(error);
  if (parsed.code === "email_delivery_not_configured") {
    return t("Email verification is unavailable because an administrator has not configured outbound email. Your current email remains active.");
  }
  if (parsed.code === "email_delivery_failed") {
    return t("The verification email could not be sent. Your current email remains active. Try again later or contact an administrator.");
  }
  return parsed.message;
}

export default function ProfilePage() {
  const { toast } = useToast();
  const { t, language } = useLanguage();
  const { user } = useAuth();
  const readOnly = isDemoViewer(user?.roles?.map(role => role.name) ?? []);
  const profileQuery = useQuery<ProfileAccount>({
    queryKey: ["/api/profile"],
  });

  const updateProfileMutation = useMutation({
    mutationFn: async (fields: ProfilePersonalFields) => {
      const { email, ...personalFields } = fields;
      const response = await apiRequest("PATCH", "/api/profile", personalFields);
      const profile = await response.json() as ProfileAccount;
      queryClient.setQueryData(["/api/profile"], profile);
      const current = profileQuery.data;
      if (
        email.trim().toLowerCase() !== (current?.pendingEmail || current?.email || "").trim().toLowerCase()
      ) {
        let emailResponse: Response;
        try {
          emailResponse = await apiRequest("POST", "/api/profile/email-verification", { email });
        } catch (error) {
          throw new Error(localizedEmailDeliveryError(error, t));
        }
        const emailResult = await emailResponse.json() as { pendingEmail: string | null; status: string };
        return { ...profile, pendingEmail: emailResult.pendingEmail };
      }
      return profile;
    },
    onSuccess: async (profile) => {
      queryClient.setQueryData(["/api/profile"], profile);
      await queryClient.invalidateQueries({ queryKey: ["/api/user"] });
      toast({
        title: t("Profile updated"),
        description: profile.pendingEmail
          ? t("Your other details were saved. Verify the new email before it becomes active.")
          : t("Your personal details were saved."),
      });
    },
  });

  const emailActionMutation = useMutation({
    mutationFn: async (action: "resend" | "cancel") => {
      const current = profileQuery.data;
      if (!current) throw new Error(t("Your profile could not be loaded."));
      let response: Response;
      try {
        response = action === "resend"
          ? await apiRequest("POST", "/api/profile/email-verification", { email: current.pendingEmail })
          : await apiRequest("POST", "/api/profile/email-verification/cancel", {});
      } catch (error) {
        throw new Error(localizedEmailDeliveryError(error, t));
      }
      const result = await response.json() as { pendingEmail: string | null; status: string };
      const updated = { ...current, pendingEmail: result.pendingEmail };
      queryClient.setQueryData(["/api/profile"], updated);
      return { action, updated };
    },
    onSuccess: async ({ action, updated }) => {
      queryClient.setQueryData(["/api/profile"], updated);
      await queryClient.invalidateQueries({ queryKey: ["/api/profile"] });
      toast(action === "resend"
        ? { title: t("Verification email sent"), description: t("A new verification link was sent to the pending email address.") }
        : { title: t("Pending email change cancelled"), description: t("Your current email address remains active.") });
    },
    onError: (error: Error) => toast({
      title: t("Email verification failed"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const changePasswordMutation = useMutation({
    mutationFn: async ({ currentPassword, newPassword }: ProfilePasswordFields) => {
      const response = await apiRequest("POST", "/api/profile/password", {
        currentPassword,
        newPassword,
      });
      return response.json() as Promise<{ success: boolean; sessionCleanupFailed?: boolean }>;
    },
    onSuccess: (result) => {
      toast(result.sessionCleanupFailed
        ? {
            title: t("Password changed; old sessions are blocked."),
            description: t("Your new password is active. Older sessions are rejected, but their saved records could not be deleted."),
            variant: "destructive",
          }
        : { title: t("Password updated"), description: t("Your sign-in password was changed.") });
    },
  });

  const error = updateProfileMutation.error?.message ??
    (profileQuery.error ? profileQuery.error.message : null);

  return (
    <div className="min-h-full" dir={language === "ar" ? "rtl" : "ltr"}>
      <Header
        title={t("My Profile")}
        description={t("Manage your personal details and account security.")}
        showAddButton={false}
        showSearch={false}
      />
      <div className="px-4 py-6 md:px-8">
        {profileQuery.isLoading ? (
          <div className="flex min-h-64 items-center justify-center gap-3 text-sm text-muted-foreground" role="status">
            <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
            {t("Loading your profile…")}
          </div>
        ) : profileQuery.data ? (
          <ProfileForm
            account={profileQuery.data}
            readOnly={readOnly}
            isBusy={updateProfileMutation.isPending || changePasswordMutation.isPending || emailActionMutation.isPending}
            error={error}
            onSavePersonalFields={async (fields) => {
              await updateProfileMutation.mutateAsync(fields);
            }}
            onResendEmailVerification={async () => {
              await emailActionMutation.mutateAsync("resend");
            }}
            onCancelEmailChange={async () => {
              await emailActionMutation.mutateAsync("cancel");
            }}
            onChangePassword={async (fields) => {
              await changePasswordMutation.mutateAsync(fields);
            }}
          />
        ) : (
          <div role="alert" className="mx-auto max-w-3xl rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-sm text-destructive">
            {error ?? t("Your profile could not be loaded.")}
          </div>
        )}
      </div>
    </div>
  );
}

export function ProfileEmailVerificationPage() {
  const { t, language } = useLanguage();
  const started = useRef(false);
  const [state, setState] = useState<"loading" | "ready" | "verifying" | "verified" | "failed">("loading");
  const [message, setMessage] = useState("Loading your verification link…");
  const [token, setToken] = useState<string | null>(null);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const url = new URL(window.location.href);
    const token = url.searchParams.get("emailVerificationToken");
    url.searchParams.delete("emailVerificationToken");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);

    if (!token) {
      setState("failed");
      setMessage("This verification link is missing its token. Request a new link from your profile.");
      return;
    }
    setToken(token);
    setState("ready");
    setMessage("Confirm that you want to use this email address for your profile.");
  }, []);

  const confirmEmail = () => {
    if (!token || state !== "ready") return;
    setState("verifying");
    setMessage("Verifying your email address…");
    void (async () => {
      try {
        await apiRequest("POST", "/api/profile/email-verification/confirm", { token });
        setToken(null);
        setState("verified");
        setMessage("Your email address is verified and active.");
      } catch (failure) {
        const detail = apiMessageFromError(failure).message;
        setState("failed");
        setMessage(detail);
      }
    })();
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-10" dir={language === "ar" ? "rtl" : "ltr"}>
      <section className="w-full max-w-lg rounded-xl border border-border bg-card p-6 shadow-sm sm:p-8">
        <h1 className="text-xl font-semibold text-foreground">{t("Email verification")}</h1>
        <p
          className={`mt-3 text-sm leading-6 ${
            state === "failed" ? "text-destructive" : "text-muted-foreground"
          }`}
          role={state === "failed" ? "alert" : "status"}
        >
          {t(message)}
        </p>
        {state === "ready" ? (
          <button
            type="button"
            className="mt-6 inline-flex rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            onClick={confirmEmail}
          >
            {t("Verify email address")}
          </button>
        ) : null}
        {state === "verified" ? (
          <a
            className="mt-6 inline-flex text-sm font-medium text-primary underline-offset-4 hover:underline"
            href="/profile"
          >
            {t("Continue to your profile")}
          </a>
        ) : null}
        {state === "failed" ? (
          <a
            className="mt-6 inline-flex text-sm font-medium text-primary underline-offset-4 hover:underline"
            href="/profile"
          >
            {t("Return to your profile")}
          </a>
        ) : null}
      </section>
    </main>
  );
}
