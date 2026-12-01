import { Button } from "@/components/ui/button";
import type { LocalePageProps } from "@/i18n/types";
import { getTranslations, setRequestLocale } from "next-intl/server";

export default async function OfflinePage({ params }: LocalePageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("OfflinePage");

  return (
    <section className="mx-auto flex w-full max-w-6xl flex-1 items-center px-5 py-24 sm:px-8 sm:py-32">
      <div className="max-w-2xl">
        <h1 className="text-4xl leading-[1.08] font-medium tracking-[-0.04em] text-balance sm:text-5xl">
          {t("title")}
        </h1>
        <p className="text-muted-foreground mt-6 max-w-prose text-lg leading-relaxed">
          {t("description")}
        </p>
        <Button asChild className="mt-9 min-h-11">
          <a href={`/${locale}`}>{t("homeButton")}</a>
        </Button>
      </div>
    </section>
  );
}
