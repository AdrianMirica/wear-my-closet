import { getTranslations, setRequestLocale } from "next-intl/server";
import type { LocalePageProps } from "@/i18n/types";

export default async function HomePage({ params }: LocalePageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("HomePage");

  return (
    <section className="mx-auto flex w-full max-w-6xl flex-1 items-center px-5 py-24 sm:px-8 sm:py-32">
      <div className="max-w-3xl">
        <h1 className="text-4xl leading-[1.08] font-medium tracking-[-0.04em] text-balance sm:text-5xl md:text-6xl">
          {t("title")}
        </h1>
        <p className="text-muted-foreground mt-7 max-w-[42rem] text-lg leading-relaxed sm:text-xl">
          {t("description")}
        </p>
      </div>
    </section>
  );
}
