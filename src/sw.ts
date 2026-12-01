/// <reference lib="esnext" />
/// <reference lib="webworker" />

import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { NetworkOnly, Serwist, setCacheNameDetails } from "serwist";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

setCacheNameDetails({
  prefix: "wear-my-closet",
  precache: "shell-v1",
  runtime: "runtime-v1",
});

const isEnglishPath = (request: Request) => {
  const pathname = new URL(request.url).pathname;
  return pathname === "/en" || pathname.startsWith("/en/");
};

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: false,
  clientsClaim: true,
  runtimeCaching: [
    {
      matcher({ request }) {
        return request.destination === "document";
      },
      handler: new NetworkOnly(),
    },
  ],
  fallbacks: {
    entries: [
      {
        url: "/ro/offline",
        matcher({ request }) {
          return request.destination === "document" && !isEnglishPath(request);
        },
      },
      {
        url: "/en/offline",
        matcher({ request }) {
          return request.destination === "document" && isEnglishPath(request);
        },
      },
    ],
  },
});

self.addEventListener("message", (event) => {
  const message: unknown = event.data;
  if (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "ACTIVATE_UPDATE"
  ) {
    event.waitUntil(self.skipWaiting());
  }
});

serwist.addEventListeners();
