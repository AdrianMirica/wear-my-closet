import { hasLocale } from "next-intl";
import { getRequestConfig } from "next-intl/server";
import en from "@/i18n/messages/en.json";
import ro from "@/i18n/messages/ro.json";
import { routing } from "@/i18n/routing";

const messages = { en, ro };

export default getRequestConfig(async ({ requestLocale }) => {
  const requestedLocale = await requestLocale;
  const locale = hasLocale(routing.locales, requestedLocale)
    ? requestedLocale
    : routing.defaultLocale;

  return {
    locale,
    messages: messages[locale],
  };
});
