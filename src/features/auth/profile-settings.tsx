"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Mannequin } from "@/features/outfits/mannequin";
import { announceMannequin } from "@/features/outfits/mannequin-events";
import { usePathname, useRouter } from "@/i18n/navigation";
import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";

type Profile = {
  id: string;
  display_name: string | null;
  locale: "ro" | "en";
  location: string | null;
  mannequin_config: Record<string, unknown>;
};

const fieldClass =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 min-h-11 w-full rounded-lg border px-3 py-2 text-base outline-none focus-visible:ring-3";

function isProfile(value: unknown): value is Profile {
  if (!value || typeof value !== "object") return false;
  const profile = value as Record<string, unknown>;
  return (
    typeof profile.id === "string" &&
    (profile.display_name === null ||
      typeof profile.display_name === "string") &&
    (profile.locale === "ro" || profile.locale === "en") &&
    (profile.location === null || typeof profile.location === "string") &&
    !!profile.mannequin_config &&
    typeof profile.mannequin_config === "object" &&
    !Array.isArray(profile.mannequin_config)
  );
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : "";
}

export function ProfileSettings({
  supabase,
}: {
  supabase: ReturnType<typeof createSupabaseBrowserClient>;
}) {
  const t = useTranslations("Profile");
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [mannequinDraft, setMannequinDraft] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data: identity, error: identityError } =
      await supabase.auth.getClaims();
    const userId = identity?.claims.sub;
    if (identityError || !userId) throw new Error("Identity unavailable.");
    const read = () =>
      supabase
        .from("profile")
        .select("id, display_name, locale, location, mannequin_config")
        .eq("id", userId)
        .maybeSingle();
    let result = await read();
    if (result.error) throw result.error;
    if (!result.data) {
      const inserted = await supabase.from("profile").insert({
        id: userId,
        locale: locale === "en" ? "en" : "ro",
      });
      if (inserted.error && inserted.error.code !== "23505") {
        throw inserted.error;
      }
      result = await read();
    }
    if (result.error || !isProfile(result.data)) {
      throw new Error("Profile could not be loaded.");
    }
    return result.data;
  }, [locale, supabase]);

  useEffect(() => {
    let active = true;
    void load().then(
      (value) => {
        if (active) {
          setProfile(value);
          setError(false);
        }
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [load]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile) return;
    const fields = new FormData(event.currentTarget);
    const displayName = String(fields.get("displayName") ?? "").trim();
    const location = String(fields.get("location") ?? "").trim();
    const preferredLocale = fields.get("locale") === "en" ? "en" : "ro";
    const height = String(fields.get("height") ?? "");
    if (!displayName) {
      setError(true);
      return;
    }
    setBusy(true);
    setError(false);
    setSaved(false);
    try {
      const update = {
        display_name: displayName,
        locale: preferredLocale,
        location: location || null,
        mannequin_config: {
          ...profile.mannequin_config,
          bodyType: String(fields.get("bodyType") ?? ""),
          heightCm: height ? Number(height) : null,
          build: String(fields.get("build") ?? ""),
          skinTone: String(fields.get("skinTone") ?? ""),
        },
      };
      const result = await supabase
        .from("profile")
        .update(update)
        .eq("id", profile.id)
        .select("id, display_name, locale, location, mannequin_config")
        .single();
      if (result.error || !isProfile(result.data)) {
        throw new Error("Profile could not be saved.");
      }
      setProfile(result.data);
      setMannequinDraft(result.data.mannequin_config);
      announceMannequin(result.data.mannequin_config);
      setSaved(true);
      if (preferredLocale !== locale) {
        router.replace(pathname, { locale: preferredLocale });
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  if (error && !profile) {
    return (
      <div className="grid gap-3">
        <p className="text-destructive text-sm" role="alert">
          {t("error")}
        </p>
        <Button
          onClick={() =>
            void load().then(
              (value) => {
                setProfile(value);
                setError(false);
              },
              () => setError(true),
            )
          }
          type="button"
          variant="outline"
        >
          {t("retry")}
        </Button>
      </div>
    );
  }
  if (!profile) return <p role="status">{t("loading")}</p>;

  const savedMannequin = profile.mannequin_config;
  function changeMannequin(key: string, value: string | number | null) {
    setMannequinDraft((draft) => ({
      ...(draft ?? savedMannequin),
      [key]: value,
    }));
  }

  return (
    <details className="border-border border-t pt-4" open>
      <summary className="focus-visible:outline-ring cursor-pointer rounded-sm text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-2">
        {t("title")}
      </summary>
      <form
        className="mt-4 grid gap-4"
        onChange={() => setSaved(false)}
        onSubmit={(event) => void save(event)}
      >
        <p className="text-muted-foreground text-sm leading-relaxed">
          {t("description")}
        </p>
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {t("error")}
          </p>
        )}
        {saved && (
          <p className="text-sm" role="status">
            {t("saved")}
          </p>
        )}
        <label className="grid gap-2 text-sm font-medium">
          {t("name")}
          <input
            autoComplete="name"
            className={fieldClass}
            defaultValue={profile.display_name ?? ""}
            name="displayName"
            required
          />
        </label>
        <label className="grid gap-2 text-sm font-medium">
          {t("language")}
          <select
            className={fieldClass}
            defaultValue={profile.locale}
            name="locale"
          >
            <option value="ro">{t("romanian")}</option>
            <option value="en">{t("english")}</option>
          </select>
        </label>
        <label className="grid gap-2 text-sm font-medium">
          {t("location")}
          <input
            autoComplete="address-level2"
            className={fieldClass}
            defaultValue={profile.location ?? ""}
            name="location"
          />
        </label>
        <fieldset className="grid gap-4">
          <legend className="mb-3 text-base font-semibold">
            {t("mannequin")}
          </legend>
          <div className="grid gap-4 min-[375px]:grid-cols-[minmax(0,1fr)_8.5rem] min-[375px]:items-start sm:grid-cols-[minmax(0,1fr)_10rem]">
            <figure className="border-border bg-muted/40 order-first grid justify-items-center gap-2 rounded-lg border p-3 min-[375px]:order-last">
              <Mannequin
                label={t("mannequinPreview")}
                settings={mannequinDraft ?? savedMannequin}
              />
              <figcaption className="text-muted-foreground text-center text-xs leading-relaxed">
                {t("mannequinPreviewHint")}
              </figcaption>
            </figure>
            <div className="grid gap-4">
              <label className="grid gap-2 text-sm font-medium">
                {t("bodyType")}
                <select
                  className={fieldClass}
                  defaultValue={stringValue(profile.mannequin_config.bodyType)}
                  name="bodyType"
                  onChange={(event) =>
                    changeMannequin("bodyType", event.currentTarget.value)
                  }
                >
                  <option value="">{t("notSet")}</option>
                  <option value="feminine">{t("feminine")}</option>
                  <option value="masculine">{t("masculine")}</option>
                </select>
              </label>
              <label className="grid gap-2 text-sm font-medium">
                {t("height")}
                <input
                  className={fieldClass}
                  defaultValue={
                    typeof profile.mannequin_config.heightCm === "number"
                      ? profile.mannequin_config.heightCm
                      : ""
                  }
                  inputMode="numeric"
                  max="250"
                  min="80"
                  name="height"
                  onChange={(event) =>
                    changeMannequin(
                      "heightCm",
                      event.currentTarget.value
                        ? event.currentTarget.valueAsNumber
                        : null,
                    )
                  }
                  type="number"
                />
              </label>
              <label className="grid gap-2 text-sm font-medium">
                {t("build")}
                <select
                  className={fieldClass}
                  defaultValue={stringValue(profile.mannequin_config.build)}
                  name="build"
                  onChange={(event) =>
                    changeMannequin("build", event.currentTarget.value)
                  }
                >
                  <option value="">{t("notSet")}</option>
                  <option value="slim">{t("slim")}</option>
                  <option value="medium">{t("medium")}</option>
                  <option value="full">{t("full")}</option>
                </select>
              </label>
              <label className="grid gap-2 text-sm font-medium">
                {t("skinTone")}
                <select
                  className={fieldClass}
                  defaultValue={stringValue(profile.mannequin_config.skinTone)}
                  name="skinTone"
                  onChange={(event) =>
                    changeMannequin("skinTone", event.currentTarget.value)
                  }
                >
                  <option value="">{t("notSet")}</option>
                  <option value="light">{t("light")}</option>
                  <option value="medium">{t("mediumTone")}</option>
                  <option value="dark">{t("dark")}</option>
                </select>
              </label>
            </div>
          </div>
        </fieldset>
        <Button disabled={busy} type="submit">
          {t("save")}
        </Button>
      </form>
    </details>
  );
}
