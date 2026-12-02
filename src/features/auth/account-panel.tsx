"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ProfileSettings } from "@/features/auth/profile-settings";
import {
  isUserCacheBlocked,
  openUserCache,
  resumeUserCache,
} from "@/lib/cache/user-cache";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { WardrobePanel } from "@/features/wardrobe/wardrobe-panel";

type View =
  | "loading"
  | "login"
  | "signup"
  | "recover"
  | "recovered"
  | "setup"
  | "change"
  | "settingsChange"
  | "settingsCode"
  | "delete"
  | "deletePending"
  | "deleteResume"
  | "deleted"
  | "changed"
  | "pending"
  | "ready"
  | "error";
type Message =
  | "genericError"
  | "authenticationError"
  | "reauthError"
  | "recoveryError"
  | "rateLimited"
  | "pendingError"
  | "passwordError"
  | "copyError"
  | "copied"
  | "logoutError";
const deletionStorageKey = "wear-my-closet-pending-deletion";
// The last account that reached the ready state on this device. Offline, it
// lets the saved wardrobe open without reaching the server.
const lastReadyStorageKey = "wear-my-closet-last-ready-account";

function readLastReady() {
  try {
    return localStorage.getItem(lastReadyStorageKey);
  } catch {
    return null;
  }
}

function writeLastReady(userId: string | null) {
  try {
    if (userId) localStorage.setItem(lastReadyStorageKey, userId);
    else localStorage.removeItem(lastReadyStorageKey);
  } catch {
    console.error("The offline account marker could not be updated.");
  }
}

function signedOutView(current: View): View {
  return current === "signup" ||
    current === "recover" ||
    current === "recovered"
    ? current
    : "login";
}

const fieldClass =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 min-h-11 w-full rounded-lg border px-3 py-2 text-base outline-none focus-visible:ring-3";

function Field({
  label,
  name,
  type = "text",
  autoComplete,
  defaultValue,
  minLength,
}: {
  label: string;
  name: string;
  type?: string;
  autoComplete: string;
  defaultValue?: string;
  minLength?: number;
}) {
  return (
    <label className="grid gap-2 text-sm font-medium">
      {label}
      <input
        autoComplete={autoComplete}
        className={fieldClass}
        defaultValue={defaultValue}
        minLength={minLength}
        name={name}
        required
        type={type}
      />
    </label>
  );
}

function Panel({ children }: { children: ReactNode }) {
  return (
    <section className="border-border bg-card mx-auto mb-16 w-[calc(100%-2.5rem)] max-w-xl rounded-xl border p-6 sm:mb-24 sm:p-8">
      {children}
    </section>
  );
}

export function AccountPanel() {
  const t = useTranslations("Account");
  if (process.env.NEXT_PUBLIC_ENABLE_ACCOUNTS === "false") return null;
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  ) {
    return (
      <Panel>
        <p role="alert">{t("configurationError")}</p>
      </Panel>
    );
  }
  return <AccountFlow />;
}

function AccountFlow() {
  const t = useTranslations("Account");
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [view, setView] = useState<View>("loading");
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [userId, setUserId] = useState<string | null>(null);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [temporaryPassword, setTemporaryPassword] = useState<string | null>(
    null,
  );
  const [saved, setSaved] = useState(false);
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const [deletionToken, setDeletionToken] = useState<string | null>(null);
  const [deletionExpired, setDeletionExpired] = useState(false);
  const [offline, setOffline] = useState(false);
  const [itemCount, setItemCount] = useState<number | null>(null);
  const sessionUser = useRef<string | null>(null);
  const revision = useRef(0);
  const showingChangedCode = useRef(false);
  const showingDeleted = useRef(false);

  const openOffline = useCallback(() => {
    const lastReady = readLastReady();
    if (
      typeof navigator === "undefined" ||
      navigator.onLine ||
      !lastReady ||
      (sessionUser.current && sessionUser.current !== lastReady)
    ) {
      return false;
    }
    setUserId(lastReady);
    setMessage(null);
    setOffline(true);
    setView("ready");
    return true;
  }, []);

  const refreshState = useCallback(async () => {
    const current = ++revision.current;
    let response;
    try {
      response = await supabase.rpc("get_account_access_state");
    } catch {
      if (current === revision.current && !openOffline()) {
        setMessage("genericError");
        setView("error");
      }
      return;
    }
    const { data, error } = response;
    if (current !== revision.current) return;
    if (error) {
      if (!openOffline()) {
        setMessage("genericError");
        setView("error");
      }
      return;
    }
    setOffline(false);
    setMessage(null);
    switch (data) {
      case "setup_required":
      case "rotation_required":
        setView("setup");
        break;
      case "change_required":
        setView("change");
        break;
      case "pending":
        setView("pending");
        break;
      case "deletion_pending":
        setView("deletePending");
        break;
      case "ready":
        writeLastReady(sessionUser.current);
        setRecoveryCode(null);
        setView((current) =>
          current === "settingsChange" || current === "settingsCode"
            ? current
            : "ready",
        );
        break;
      default:
        setMessage("genericError");
        setView("error");
    }
  }, [openOffline, supabase]);

  useEffect(() => {
    let active = true;
    const stateRevision = revision;
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setTimeout(() => {
        if (!active || showingChangedCode.current || showingDeleted.current)
          return;
        try {
          const pendingDeletion = sessionStorage.getItem(deletionStorageKey);
          if (pendingDeletion) {
            stateRevision.current++;
            setDeletionToken(pendingDeletion);
            setView("deleteResume");
            return;
          }
        } catch {
          console.error("Pending account deletion could not be read.");
        }
        if (session) {
          sessionUser.current = session.user.id;
          setEmail(session.user.email ?? "");
          setUserId(session.user.id);
          void refreshState();
        } else {
          stateRevision.current++;
          sessionUser.current = null;
          // An expired session cannot be refreshed offline; the saved
          // wardrobe stays available until the connection returns.
          if (openOffline()) return;
          setRecoveryCode(null);
          setView(signedOutView);
        }
      }, 0);
    });
    return () => {
      active = false;
      stateRevision.current++;
      data.subscription.unsubscribe();
    };
  }, [openOffline, refreshState, supabase]);

  useEffect(() => {
    if (!offline) return;
    const reconnect = async () => {
      const { data } = await supabase.auth.getSession();
      if (data.session) {
        sessionUser.current = data.session.user.id;
        setEmail(data.session.user.email ?? "");
        await refreshState();
      } else if (navigator.onLine) {
        revision.current++;
        setOffline(false);
        setView(signedOutView);
      }
    };
    const listener = () => void reconnect();
    window.addEventListener("online", listener);
    return () => window.removeEventListener("online", listener);
  }, [offline, refreshState, supabase]);

  function navigate(next: View) {
    setMessage(null);
    setView(next);
  }

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const address = String(fields.get("email") ?? "").trim();
    const password = String(fields.get("password") ?? "");
    setBusy(true);
    setMessage(null);
    try {
      const result =
        view === "signup"
          ? await supabase.auth.signUp({ email: address, password })
          : await supabase.auth.signInWithPassword({
              email: address,
              password,
            });
      form.reset();
      if (result.error || !result.data.session) {
        setMessage("authenticationError");
        return;
      }
      const { data: identity, error: identityError } =
        await supabase.auth.getClaims();
      if (identityError || !identity?.claims.sub) {
        throw new Error("Identity unavailable.");
      }
      await resumeUserCache(identity.claims.sub);
      setEmail(address);
      await refreshState();
    } catch {
      setMessage("genericError");
    } finally {
      setBusy(false);
    }
  }

  async function recover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const address = String(fields.get("email") ?? "").trim();
    const code = String(fields.get("code") ?? "");
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/auth/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ email: address, code }),
      });
      const result: unknown = await response.json();
      form.reset();
      if (
        response.ok &&
        result &&
        typeof result === "object" &&
        "temporaryPassword" in result &&
        typeof result.temporaryPassword === "string" &&
        /^[0-9a-f]{48}$/.test(result.temporaryPassword)
      ) {
        setEmail(address);
        setTemporaryPassword(result.temporaryPassword);
        setView("recovered");
      } else if (response.status === 429) {
        setMessage("rateLimited");
      } else if (
        response.status === 503 &&
        result &&
        typeof result === "object" &&
        "status" in result &&
        result.status === "pending"
      ) {
        setMessage("pendingError");
      } else {
        setMessage("recoveryError");
      }
    } catch {
      setMessage("genericError");
    } finally {
      setBusy(false);
    }
  }

  async function generateCode() {
    setBusy(true);
    setMessage(null);
    try {
      const { data, error } = await supabase.rpc("create_recovery_setup_code");
      if (error || typeof data !== "string" || !/^[0-9a-f]{32}$/.test(data)) {
        setMessage("genericError");
        return;
      }
      setRecoveryCode(data);
      setSaved(false);
    } catch {
      setMessage("genericError");
    } finally {
      setBusy(false);
    }
  }

  async function confirmCode() {
    if (!recoveryCode || !saved) return;
    setBusy(true);
    setMessage(null);
    try {
      const { error } = await supabase.rpc("confirm_recovery_setup_code", {
        code: recoveryCode,
      });
      if (error) {
        setMessage("genericError");
        return;
      }
      setRecoveryCode(null);
      await refreshState();
    } catch {
      setMessage("genericError");
    } finally {
      setBusy(false);
    }
  }

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const currentPassword = String(fields.get("currentPassword") ?? "");
    const newPassword = String(fields.get("newPassword") ?? "");
    const confirmPassword = String(fields.get("confirmPassword") ?? "");
    if (newPassword !== confirmPassword) {
      setMessage("passwordError");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session) {
        setMessage("genericError");
        return;
      }
      const response = await fetch("/api/auth/change-required-password", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${data.session.access_token}`,
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword,
          mode: view === "settingsChange" ? "settings" : "required",
        }),
      });
      const result: unknown = await response.json();
      form.reset();
      if (
        response.ok &&
        result &&
        typeof result === "object" &&
        "recoveryCode" in result &&
        typeof result.recoveryCode === "string" &&
        /^[0-9a-f]{32}$/.test(result.recoveryCode)
      ) {
        showingChangedCode.current = true;
        revision.current++;
        setRecoveryCode(result.recoveryCode);
        setSaved(false);
        const signedOut = await supabase.auth.signOut({ scope: "local" });
        if (signedOut.error) {
          setMessage("logoutError");
        }
        setView("changed");
      } else if (
        response.status === 503 &&
        result &&
        typeof result === "object" &&
        "status" in result &&
        result.status === "pending"
      ) {
        setView("pending");
      } else {
        setMessage(response.status === 400 ? "passwordError" : "genericError");
      }
    } catch {
      setMessage("genericError");
    } finally {
      setBusy(false);
    }
  }

  async function rotateCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    setBusy(true);
    setMessage(null);
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session) throw new Error("Session unavailable.");
      const response = await fetch("/api/auth/rotate-recovery-code", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${data.session.access_token}`,
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ password }),
      });
      const result: unknown = await response.json();
      form.reset();
      if (
        response.ok &&
        result &&
        typeof result === "object" &&
        "recoveryCode" in result &&
        typeof result.recoveryCode === "string" &&
        /^[0-9a-f]{32}$/.test(result.recoveryCode)
      ) {
        revision.current++;
        setRecoveryCode(result.recoveryCode);
        setSaved(false);
        setView("setup");
      } else {
        setMessage(response.status === 400 ? "reauthError" : "genericError");
      }
    } catch {
      setMessage("genericError");
    } finally {
      setBusy(false);
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("copied");
    } catch {
      setMessage("copyError");
    }
  }

  function download(value: string) {
    const url = URL.createObjectURL(new Blob([value], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "recovery-code.txt";
    link.click();
    URL.revokeObjectURL(url);
  }

  async function logout() {
    setBusy(true);
    setMessage(null);
    try {
      const { data, error } = await supabase.auth
        .getClaims()
        .catch(() => ({ data: null, error: true }));
      const accountId =
        !error && data?.claims.sub ? data.claims.sub : offline ? userId : null;
      if (!accountId) throw new Error("Identity unavailable.");
      if (!(await isUserCacheBlocked(accountId))) {
        const cache = await openUserCache(accountId, () => {
          console.error("User cache persistence failed.");
        });
        try {
          const pending = await cache.pending();
          const discardPending =
            pending.length > 0 && window.confirm(t("discardPending"));
          if (pending.length > 0 && !discardPending) {
            await cache.close();
            return;
          }
          await cache.clear({ discardPending, blockNewAccess: true });
        } catch (error) {
          try {
            await cache.close();
          } catch {
            console.error("User cache could not be closed.");
          }
          throw error;
        }
      }
      setRecoveryCode(null);
      setTemporaryPassword(null);
      setEmail("");
      writeLastReady(null);
      const result = await supabase.auth.signOut({ scope: "local" });
      if (result.error && !offline) throw result.error;
      revision.current++;
      sessionUser.current = null;
      setOffline(false);
      setItemCount(null);
      setView(signedOutView);
    } catch {
      setMessage("logoutError");
    } finally {
      setBusy(false);
    }
  }

  async function executeDeletion(token: string) {
    try {
      const response = await fetch("/api/auth/delete-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ action: "execute", token }),
      });
      const result: unknown = await response.json();
      if (response.status === 410) {
        setDeletionExpired(true);
        setView("deleteResume");
        return;
      }
      if (
        !response.ok ||
        !result ||
        typeof result !== "object" ||
        !("status" in result) ||
        result.status !== "completed"
      ) {
        setMessage("genericError");
        setView("deleteResume");
        return;
      }
      sessionStorage.removeItem(deletionStorageKey);
      writeLastReady(null);
      setDeletionToken(null);
      setDeletionExpired(false);
      showingDeleted.current = true;
      revision.current++;
      const signedOut = await supabase.auth.signOut({ scope: "local" });
      if (signedOut.error) setMessage("logoutError");
      setEmail("");
      setView("deleted");
    } catch {
      setMessage("genericError");
      setView("deleteResume");
    }
  }

  async function deleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deleteConfirmed) return;
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    setBusy(true);
    setMessage(null);
    let cache: Awaited<ReturnType<typeof openUserCache>> | undefined;
    try {
      const { data: identity, error: identityError } =
        await supabase.auth.getClaims();
      const { data: session, error: sessionError } =
        await supabase.auth.getSession();
      if (
        identityError ||
        !identity?.claims.sub ||
        sessionError ||
        !session.session
      ) {
        throw new Error("Identity unavailable.");
      }
      let discardPending = false;
      if (!(await isUserCacheBlocked(identity.claims.sub))) {
        cache = await openUserCache(identity.claims.sub, () => {
          console.error("User cache persistence failed.");
        });
        const pending = await cache.pending();
        if (pending.length > 0) {
          discardPending = window.confirm(t("discardPending"));
          if (!discardPending) {
            await cache.close();
            cache = undefined;
            return;
          }
        }
      }
      const response = await fetch("/api/auth/delete-account", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.session.access_token}`,
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ action: "prepare", password }),
      });
      const result: unknown = await response.json();
      form.reset();
      setDeleteConfirmed(false);
      if (
        !response.ok ||
        !result ||
        typeof result !== "object" ||
        !("token" in result) ||
        typeof result.token !== "string"
      ) {
        setMessage(response.status === 400 ? "reauthError" : "genericError");
        return;
      }
      revision.current++;
      setView("deletePending");
      if (cache) {
        await cache.clear({ discardPending, blockNewAccess: true });
        cache = undefined;
      }
      sessionStorage.setItem(deletionStorageKey, result.token);
      setDeletionToken(result.token);
      setView("deleteResume");
      await executeDeletion(result.token);
    } catch {
      setMessage("genericError");
    } finally {
      if (cache) {
        try {
          await cache.close();
        } catch {
          console.error("User cache could not be closed.");
        }
      }
      setBusy(false);
    }
  }

  const codeDisplay = recoveryCode && (
    <div className="grid gap-4">
      <p className="text-muted-foreground text-sm leading-relaxed">
        {t("saveWarning")}
      </p>
      <output className="bg-muted overflow-wrap-anywhere block rounded-lg p-4 font-mono text-sm break-all">
        {recoveryCode}
      </output>
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => void copy(recoveryCode)}
          type="button"
          variant="outline"
        >
          {t("copy")}
        </Button>
        <Button
          onClick={() => download(recoveryCode)}
          type="button"
          variant="outline"
        >
          {t("download")}
        </Button>
      </div>
      <label className="flex items-start gap-3 text-sm leading-relaxed">
        <input
          checked={saved}
          className="accent-primary mt-1 size-4"
          onChange={(event) => setSaved(event.target.checked)}
          type="checkbox"
        />
        {t("savedConfirmation")}
      </label>
    </div>
  );

  return (
    <>
      {view === "ready" && userId && (
        <WardrobePanel
          key={userId}
          onCountChange={setItemCount}
          supabase={supabase}
          userId={userId}
        />
      )}
      <Panel>
        <div aria-busy={busy} className="grid gap-5">
          <h2 className="text-2xl font-semibold tracking-tight">
            {t(
              view === "signup"
                ? "signupTitle"
                : view === "recover"
                  ? "recoverTitle"
                  : view === "recovered"
                    ? "recoveredTitle"
                    : view === "setup"
                      ? "setupTitle"
                      : view === "change" || view === "settingsChange"
                        ? "changeTitle"
                        : view === "settingsCode"
                          ? "settingsCodeTitle"
                          : view === "delete" || view === "deletePending"
                            ? "deleteTitle"
                            : view === "deleteResume"
                              ? "deleteResumeTitle"
                              : view === "deleted"
                                ? "deletedTitle"
                                : view === "changed"
                                  ? "changedTitle"
                                  : view === "ready"
                                    ? "readyTitle"
                                    : view === "pending"
                                      ? "pendingTitle"
                                      : "loginTitle",
            )}
          </h2>
          {message && (
            <p
              className={
                message === "copied"
                  ? "text-sm"
                  : "text-destructive text-sm leading-relaxed"
              }
              role={message === "copied" ? "status" : "alert"}
            >
              {t(message)}
            </p>
          )}
          {view === "loading" && (
            <p className="text-muted-foreground text-sm" role="status">
              {t("loading")}
            </p>
          )}
          {(view === "login" || view === "signup") && (
            <>
              <form
                className="grid gap-4"
                onSubmit={(event) => void authenticate(event)}
              >
                <Field
                  autoComplete="email"
                  defaultValue={email}
                  label={t("email")}
                  name="email"
                  type="email"
                />
                <Field
                  autoComplete={
                    view === "login" ? "current-password" : "new-password"
                  }
                  label={t("password")}
                  minLength={8}
                  name="password"
                  type="password"
                />
                <Button
                  className="min-h-11 w-full"
                  disabled={busy}
                  type="submit"
                >
                  {view === "login" ? t("login") : t("signup")}
                </Button>
              </form>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                <Button
                  className="h-auto p-0"
                  onClick={() =>
                    navigate(view === "login" ? "signup" : "login")
                  }
                  type="button"
                  variant="link"
                >
                  {view === "login" ? t("showSignup") : t("showLogin")}
                </Button>
                <Button
                  className="h-auto p-0"
                  onClick={() => navigate("recover")}
                  type="button"
                  variant="link"
                >
                  {t("forgotPassword")}
                </Button>
              </div>
            </>
          )}
          {view === "recover" && (
            <form
              className="grid gap-4"
              onSubmit={(event) => void recover(event)}
            >
              <p className="text-muted-foreground text-sm leading-relaxed">
                {t("recoverDescription")}
              </p>
              <Field
                autoComplete="email"
                defaultValue={email}
                label={t("email")}
                name="email"
                type="email"
              />
              <Field autoComplete="off" label={t("recoveryCode")} name="code" />
              <Button className="min-h-11 w-full" disabled={busy} type="submit">
                {t("recoverAction")}
              </Button>
              <Button
                onClick={() => navigate("login")}
                type="button"
                variant="link"
              >
                {t("backToLogin")}
              </Button>
            </form>
          )}
          {view === "recovered" && temporaryPassword && (
            <div className="grid gap-4">
              <p className="text-muted-foreground text-sm leading-relaxed">
                {t("temporaryDescription")}
              </p>
              <output className="bg-muted block rounded-lg p-4 font-mono text-sm break-all">
                {temporaryPassword}
              </output>
              <Button
                onClick={() => void copy(temporaryPassword)}
                type="button"
                variant="outline"
              >
                {t("copy")}
              </Button>
              <Button
                onClick={() => {
                  setTemporaryPassword(null);
                  navigate("login");
                }}
                type="button"
              >
                {t("continueToLogin")}
              </Button>
            </div>
          )}
          {view === "setup" && (
            <div className="grid gap-4">
              <p className="text-muted-foreground text-sm leading-relaxed">
                {t("setupDescription")}
              </p>
              {codeDisplay}
              {!recoveryCode ? (
                <Button
                  disabled={busy}
                  onClick={() => void generateCode()}
                  type="button"
                >
                  {t("generateCode")}
                </Button>
              ) : (
                <Button
                  disabled={busy || !saved}
                  onClick={() => void confirmCode()}
                  type="button"
                >
                  {t("confirmCode")}
                </Button>
              )}
            </div>
          )}
          {(view === "change" || view === "settingsChange") && (
            <form
              className="grid gap-4"
              onSubmit={(event) => void changePassword(event)}
            >
              <p className="text-muted-foreground text-sm leading-relaxed">
                {t(
                  view === "change"
                    ? "changeDescription"
                    : "settingsChangeDescription",
                )}
              </p>
              <Field
                autoComplete="current-password"
                label={t("currentPassword")}
                name="currentPassword"
                type="password"
              />
              <Field
                autoComplete="new-password"
                label={t("newPassword")}
                minLength={8}
                name="newPassword"
                type="password"
              />
              <Field
                autoComplete="new-password"
                label={t("confirmPassword")}
                minLength={8}
                name="confirmPassword"
                type="password"
              />
              <Button className="min-h-11 w-full" disabled={busy} type="submit">
                {t("changeAction")}
              </Button>
              {view === "settingsChange" && (
                <Button
                  onClick={() => navigate("ready")}
                  type="button"
                  variant="link"
                >
                  {t("backToAccount")}
                </Button>
              )}
            </form>
          )}
          {view === "settingsCode" && (
            <form
              className="grid gap-4"
              onSubmit={(event) => void rotateCode(event)}
            >
              <p className="text-muted-foreground text-sm leading-relaxed">
                {t("settingsCodeDescription")}
              </p>
              <Field
                autoComplete="current-password"
                label={t("currentPassword")}
                name="password"
                type="password"
              />
              <Button className="min-h-11 w-full" disabled={busy} type="submit">
                {t("regenerateCode")}
              </Button>
              <Button
                onClick={() => navigate("ready")}
                type="button"
                variant="link"
              >
                {t("backToAccount")}
              </Button>
            </form>
          )}
          {(view === "delete" || view === "deletePending") && (
            <form
              className="grid gap-4"
              onSubmit={(event) => void deleteAccount(event)}
            >
              <p className="text-muted-foreground text-sm leading-relaxed">
                {t(
                  view === "delete"
                    ? "deleteDescription"
                    : "deletePendingDescription",
                )}
              </p>
              <Field
                autoComplete="current-password"
                label={t("currentPassword")}
                name="password"
                type="password"
              />
              <label className="flex items-start gap-3 text-sm leading-relaxed">
                <input
                  checked={deleteConfirmed}
                  className="accent-primary mt-1 size-4"
                  onChange={(event) => setDeleteConfirmed(event.target.checked)}
                  type="checkbox"
                />
                {t("deleteConfirmation")}
              </label>
              <Button
                className="min-h-11 w-full"
                disabled={busy || !deleteConfirmed}
                type="submit"
              >
                {t("deleteAction")}
              </Button>
              {view === "delete" && (
                <Button
                  onClick={() => navigate("ready")}
                  type="button"
                  variant="link"
                >
                  {t("backToAccount")}
                </Button>
              )}
            </form>
          )}
          {view === "deleteResume" && (
            <div className="grid gap-4">
              <p className="text-muted-foreground text-sm leading-relaxed">
                {t(
                  deletionExpired
                    ? "deleteExpiredDescription"
                    : "deleteResumeDescription",
                )}
              </p>
              {deletionExpired ? (
                <Button
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setMessage(null);
                    try {
                      const signedOut = await supabase.auth.signOut({
                        scope: "local",
                      });
                      if (signedOut.error) throw signedOut.error;
                      sessionStorage.removeItem(deletionStorageKey);
                      setDeletionToken(null);
                      setDeletionExpired(false);
                      setView("login");
                    } catch {
                      setMessage("logoutError");
                    } finally {
                      setBusy(false);
                    }
                  }}
                  type="button"
                >
                  {t("backToLogin")}
                </Button>
              ) : (
                <Button
                  disabled={busy || !deletionToken}
                  onClick={async () => {
                    if (!deletionToken) return;
                    setBusy(true);
                    setMessage(null);
                    await executeDeletion(deletionToken);
                    setBusy(false);
                  }}
                  type="button"
                >
                  {t("retry")}
                </Button>
              )}
            </div>
          )}
          {view === "deleted" && (
            <div className="grid gap-4">
              <p className="text-muted-foreground text-sm leading-relaxed">
                {t("deletedDescription")}
              </p>
              <Button
                onClick={() => {
                  showingDeleted.current = false;
                  navigate("login");
                }}
                type="button"
                variant="outline"
              >
                {t("backToLogin")}
              </Button>
            </div>
          )}
          {view === "changed" && (
            <div className="grid gap-4">
              <p className="text-muted-foreground text-sm leading-relaxed">
                {t("changedDescription")}
              </p>
              {codeDisplay}
              <Button
                disabled={!saved}
                onClick={() => {
                  showingChangedCode.current = false;
                  navigate("login");
                }}
                type="button"
              >
                {t("continueToLogin")}
              </Button>
            </div>
          )}
          {view === "pending" && (
            <p className="text-muted-foreground text-sm leading-relaxed">
              {t("pendingDescription")}
            </p>
          )}
          {view === "ready" && (
            <div className="grid gap-4">
              {email && (
                <p className="text-muted-foreground text-sm">
                  {t("signedIn", { email })}
                </p>
              )}
              {itemCount !== null && (
                <p className="text-sm" data-testid="account-item-count">
                  {t("itemCount", { count: itemCount })}
                </p>
              )}
              {offline ? (
                <p className="text-muted-foreground text-sm" role="status">
                  {t("offlineNotice")}
                </p>
              ) : (
                <ProfileSettings supabase={supabase} />
              )}
              <details className="border-border border-t pt-4" hidden={offline}>
                <summary className="focus-visible:outline-ring cursor-pointer rounded-sm text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-2">
                  {t("securityTitle")}
                </summary>
                <div className="mt-4 grid gap-2">
                  <Button
                    onClick={() => navigate("settingsChange")}
                    type="button"
                    variant="outline"
                  >
                    {t("securityPassword")}
                  </Button>
                  <Button
                    onClick={() => navigate("settingsCode")}
                    type="button"
                    variant="outline"
                  >
                    {t("regenerateCode")}
                  </Button>
                  <Button
                    onClick={() => {
                      setDeleteConfirmed(false);
                      navigate("delete");
                    }}
                    type="button"
                    variant="outline"
                  >
                    {t("deleteAction")}
                  </Button>
                </div>
              </details>
              <Button
                disabled={busy}
                onClick={() => void logout()}
                type="button"
                variant="outline"
              >
                {t("logout")}
              </Button>
            </div>
          )}
          {view === "error" && (
            <Button
              disabled={busy}
              onClick={() => void refreshState()}
              type="button"
              variant="outline"
            >
              {t("retry")}
            </Button>
          )}
          {(view === "setup" ||
            view === "change" ||
            view === "pending" ||
            view === "deletePending") && (
            <Button
              disabled={busy}
              onClick={() => void logout()}
              type="button"
              variant="link"
            >
              {t("logout")}
            </Button>
          )}
        </div>
      </Panel>
    </>
  );
}
