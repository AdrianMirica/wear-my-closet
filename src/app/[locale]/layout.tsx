import { Shirt } from "lucide-react";
import type { Metadata, Viewport } from "next";
import { hasLocale } from "next-intl";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import {
  getMessages,
  getTranslations,
  setRequestLocale,
} from "next-intl/server";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { PwaManager } from "@/components/pwa-manager";
import { routing } from "@/i18n/routing";
import { Link } from "@/i18n/navigation";
import "../globals.css";

type Locale = (typeof routing.locales)[number];

type LocaleLayoutProps = {
  children: ReactNode;
  params: Promise<{ locale: string }>;
};

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: LocaleLayoutProps): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }

  const messages = await getTranslations({ locale, namespace: "Metadata" });

  return {
    applicationName: messages("title"),
    title: messages("title"),
    description: messages("description"),
    appleWebApp: {
      capable: true,
      statusBarStyle: "default",
      title: messages("title"),
    },
    icons: {
      icon: "/icons/icon-512.png",
      apple: "/icons/icon-192.png",
    },
  };
}

export const viewport: Viewport = {
  themeColor: "#f5f1e8",
  colorScheme: "light",
};

function ApplicationHeader({ locale }: { locale: Locale }) {
  const t = useTranslations("Navigation");

  return (
    <>
      <a
        className="bg-primary text-primary-foreground sr-only fixed top-3 left-3 z-50 rounded-md px-4 py-3 text-sm font-medium focus:not-sr-only"
        href="#main-content"
      >
        {t("skipToContent")}
      </a>
      <header className="border-border/80 border-b">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-5 sm:px-8">
          <Link
            aria-label="Wear My Closet"
            className="inline-flex items-center gap-3 rounded-sm"
            href="/"
            locale={locale}
          >
            <span className="bg-primary text-primary-foreground flex size-8 items-center justify-center rounded-full">
              <Shirt aria-hidden="true" size={16} strokeWidth={1.7} />
            </span>
            <span className="text-sm font-semibold tracking-tight">
              Wear My Closet
            </span>
          </Link>
          <LocaleSwitcher />
        </div>
      </header>
    </>
  );
}

export default async function LocaleLayout({
  children,
  params,
}: LocaleLayoutProps) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }

  setRequestLocale(locale);
  const messages = await getMessages();

  return (
    <html className="h-full antialiased" lang={locale}>
      <body className="bg-background text-foreground flex min-h-full flex-col font-sans">
        <NextIntlClientProvider locale={locale} messages={messages}>
          <ApplicationHeader locale={locale} />
          <main className="flex flex-1 flex-col" id="main-content">
            {children}
          </main>
          <PwaManager />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
