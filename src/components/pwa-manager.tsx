"use client";

import { Download, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

type PwaIssue =
  | "secureContextRequired"
  | "serviceWorkerUnsupported"
  | "serviceWorkerRegistrationFailed"
  | "indexedDbUnsupported"
  | "installPromptFailed"
  | "updateActivationFailed";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
};

function isInstallPromptEvent(event: Event): event is InstallPromptEvent {
  return (
    "prompt" in event &&
    typeof event.prompt === "function" &&
    "userChoice" in event &&
    event.userChoice instanceof Promise
  );
}

function checkIndexedDbSupport(): Promise<boolean> {
  const database = window.indexedDB;
  if (!database) {
    return Promise.resolve(false);
  }

  const name = `wmc-capability-check-${Date.now()}-${Math.random()}`;

  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;

    try {
      request = database.open(name, 1);
    } catch {
      resolve(false);
      return;
    }

    request.onerror = () => resolve(false);
    request.onsuccess = () => {
      request.result.close();
      const deletion = database.deleteDatabase(name);
      deletion.onerror = () => {
        console.error(
          "Could not remove the temporary IndexedDB capability check.",
          deletion.error,
        );
      };
      resolve(true);
    };
  });
}

export function PwaManager() {
  const t = useTranslations("Pwa");
  const [issues, setIssues] = useState<PwaIssue[]>([]);
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(
    null,
  );
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const reloadAfterUpdateRef = useRef(false);

  useEffect(() => {
    let mounted = true;
    let installingWorker: ServiceWorker | null = null;
    let onInstallingStateChange: (() => void) | null = null;
    const serviceWorker =
      "serviceWorker" in navigator ? navigator.serviceWorker : null;

    const addIssue = (issue: PwaIssue) => {
      setIssues((current) =>
        current.includes(issue) ? current : [...current, issue],
      );
    };

    const onBeforeInstallPrompt = (event: Event) => {
      if (!isInstallPromptEvent(event)) {
        return;
      }

      event.preventDefault();
      setInstallPrompt(event);
    };

    const onAppInstalled = () => setInstallPrompt(null);
    const onControllerChange = () => {
      if (reloadAfterUpdateRef.current) {
        window.location.reload();
      }
    };

    const watchInstallingWorker = (worker: ServiceWorker | null) => {
      if (!worker || worker === installingWorker) {
        return;
      }

      if (installingWorker && onInstallingStateChange) {
        installingWorker.removeEventListener(
          "statechange",
          onInstallingStateChange,
        );
      }

      installingWorker = worker;
      onInstallingStateChange = () => {
        if (
          mounted &&
          worker.state === "installed" &&
          serviceWorker?.controller
        ) {
          setUpdateAvailable(true);
        }
      };
      worker.addEventListener("statechange", onInstallingStateChange);
    };

    const onUpdateFound = () => {
      watchInstallingWorker(registrationRef.current?.installing ?? null);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);
    serviceWorker?.addEventListener("controllerchange", onControllerChange);

    if (!window.isSecureContext) {
      addIssue("secureContextRequired");
    } else if (!serviceWorker) {
      addIssue("serviceWorkerUnsupported");
    } else if (process.env.NODE_ENV !== "development") {
      void serviceWorker
        .register("/sw.js", { scope: "/", type: "module" })
        .then((registration) => {
          if (!mounted) {
            return;
          }

          registrationRef.current = registration;
          registration.addEventListener("updatefound", onUpdateFound);
          watchInstallingWorker(registration.installing);

          if (registration.waiting && serviceWorker.controller) {
            setUpdateAvailable(true);
          }
        })
        .catch((error: unknown) => {
          console.error("Service worker registration failed.", error);
          addIssue("serviceWorkerRegistrationFailed");
        });
    }

    void checkIndexedDbSupport().then((supported) => {
      if (mounted && !supported) {
        addIssue("indexedDbUnsupported");
      }
    });

    return () => {
      mounted = false;
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
      serviceWorker?.removeEventListener(
        "controllerchange",
        onControllerChange,
      );
      registrationRef.current?.removeEventListener(
        "updatefound",
        onUpdateFound,
      );
      if (installingWorker && onInstallingStateChange) {
        installingWorker.removeEventListener(
          "statechange",
          onInstallingStateChange,
        );
      }
      registrationRef.current = null;
    };
  }, []);

  const handleInstall = async () => {
    if (!installPrompt) {
      return;
    }

    try {
      await installPrompt.prompt();
      await installPrompt.userChoice;
      setInstallPrompt(null);
    } catch (error: unknown) {
      console.error("The browser install prompt failed.", error);
      setIssues((current) =>
        current.includes("installPromptFailed")
          ? current
          : [...current, "installPromptFailed"],
      );
    }
  };

  const handleUpdate = () => {
    const waitingWorker = registrationRef.current?.waiting;
    if (!waitingWorker) {
      setUpdateAvailable(false);
      return;
    }

    try {
      reloadAfterUpdateRef.current = true;
      waitingWorker.postMessage({ type: "ACTIVATE_UPDATE" });
    } catch (error: unknown) {
      reloadAfterUpdateRef.current = false;
      console.error("Could not activate the waiting service worker.", error);
      setIssues((current) =>
        current.includes("updateActivationFailed")
          ? current
          : [...current, "updateActivationFailed"],
      );
    }
  };

  if (!issues.length && !installPrompt && !updateAvailable) {
    return null;
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-3 px-5 pb-5 sm:px-8">
      {issues.length > 0 && (
        <div
          className="rounded-xl border border-amber-900/20 bg-amber-50 px-4 py-3 text-sm text-amber-950"
          role="alert"
        >
          <p className="font-semibold">{t("supportTitle")}</p>
          <ul className="mt-1 list-inside list-disc space-y-1">
            {issues.map((issue) => (
              <li key={issue}>{t(issue)}</li>
            ))}
          </ul>
        </div>
      )}
      {installPrompt && (
        <div className="border-border bg-card flex flex-col gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-card-foreground text-sm">
            {t("installDescription")}
          </p>
          <Button className="min-h-11" onClick={handleInstall} type="button">
            <Download aria-hidden="true" />
            {t("installButton")}
          </Button>
        </div>
      )}
      {updateAvailable && (
        <div
          aria-live="polite"
          className="border-border bg-card flex flex-col gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
          role="status"
        >
          <p className="text-card-foreground text-sm">{t("updateAvailable")}</p>
          <Button className="min-h-11" onClick={handleUpdate} type="button">
            <RefreshCw aria-hidden="true" />
            {t("updateButton")}
          </Button>
        </div>
      )}
    </div>
  );
}
