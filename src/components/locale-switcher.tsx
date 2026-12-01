"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link, usePathname } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";

export function LocaleSwitcher() {
  const locale = useLocale();
  const pathname = usePathname();
  const t = useTranslations("Navigation");

  return (
    <nav aria-label={t("languageLabel")} className="flex items-center gap-1">
      {routing.locales.map((targetLocale) => {
        const label = t(targetLocale);
        const isCurrentLocale = targetLocale === locale;

        return (
          <Link
            key={targetLocale}
            aria-current={isCurrentLocale ? "page" : undefined}
            aria-label={
              isCurrentLocale
                ? t("currentLanguage", { language: label })
                : t("switchTo", { language: label })
            }
            className={`focus-visible:outline-ring inline-flex min-h-10 min-w-10 items-center justify-center rounded-md px-2 text-xs font-semibold tracking-[0.08em] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${
              isCurrentLocale
                ? "bg-secondary text-secondary-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
            href={pathname}
            locale={targetLocale}
          >
            {targetLocale.toUpperCase()}
          </Link>
        );
      })}
    </nav>
  );
}
