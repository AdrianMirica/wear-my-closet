"use client";

import { ImageOff } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { downloadImage } from "./wardrobe-store";
import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;

type ImageCache = {
  retryKey: number;
  blob(path: string): Promise<Blob>;
  load(path: string): Promise<string>;
};

const ImageCacheContext = createContext<ImageCache | null>(null);

export type ImageStore = {
  readImage(path: string): Promise<Blob | null>;
  writeImage(path: string, blob: Blob): Promise<void>;
};

async function readStored(store: ImageStore | null, path: string) {
  try {
    return (await store?.readImage(path)) ?? null;
  } catch {
    return null;
  }
}

// Object URLs live only while the signed-in wardrobe is mounted; blobs are
// also kept in the per-user device cache for offline use. Paths contain the
// owner and an immutable image version, so entries never go stale. Changing
// `retryKey` retries images that failed, e.g. after reconnecting.
export function WardrobeImageProvider({
  supabase,
  store = null,
  retryKey = 0,
  children,
}: {
  supabase: Supabase;
  store?: ImageStore | null;
  retryKey?: number;
  children: ReactNode;
}) {
  const blobs = useRef(new Map<string, Promise<Blob>>());
  const urls = useRef(new Map<string, Promise<string>>());
  const cache = useMemo<ImageCache>(() => {
    const blob = (path: string) => {
      let pending = blobs.current.get(path);
      if (!pending) {
        pending = (async () => {
          const stored = await readStored(store, path);
          if (stored) return stored;
          const downloaded = await downloadImage(supabase, path);
          void store?.writeImage(path, downloaded).catch(() => undefined);
          return downloaded;
        })();
        pending.catch(() => blobs.current.delete(path));
        blobs.current.set(path, pending);
      }
      return pending;
    };
    return {
      retryKey,
      blob,
      load(path) {
        let pending = urls.current.get(path);
        if (!pending) {
          pending = blob(path).then((loaded) => URL.createObjectURL(loaded));
          pending.catch(() => urls.current.delete(path));
          urls.current.set(path, pending);
        }
        return pending;
      },
    };
  }, [retryKey, store, supabase]);
  useEffect(() => {
    const entries = urls.current;
    const loaded = blobs.current;
    return () => {
      for (const pending of entries.values()) {
        void pending.then(URL.revokeObjectURL, () => undefined);
      }
      entries.clear();
      loaded.clear();
    };
  }, []);
  return (
    <ImageCacheContext.Provider value={cache}>
      {children}
    </ImageCacheContext.Provider>
  );
}

// Blobs come from the authenticated download or the device cache, so canvas
// exports are never tainted by cross-origin images.
export function useWardrobeImageBlob() {
  const cache = useContext(ImageCacheContext);
  return useCallback(
    (path: string) =>
      cache
        ? cache.blob(path)
        : Promise.reject(new Error("Wardrobe images are unavailable.")),
    [cache],
  );
}

export function WardrobeImage({
  path,
  alt,
  className,
  errorLabel,
  eager = false,
  fit = "cover",
}: {
  path: string;
  alt: string;
  className?: string;
  errorLabel: string;
  eager?: boolean;
  fit?: "cover" | "contain";
}) {
  const cache = useContext(ImageCacheContext);
  const frame = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(eager);
  const [state, setState] = useState<{
    path: string;
    url: string | null;
    failed: boolean;
  }>({ path, url: null, failed: false });

  useEffect(() => {
    if (visible || !frame.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "300px" },
    );
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible || !cache) return;
    let active = true;
    cache.load(path).then(
      (url) => {
        if (active) setState({ path, url, failed: false });
      },
      () => {
        if (active) setState({ path, url: null, failed: true });
      },
    );
    return () => {
      active = false;
    };
  }, [cache, path, visible]);

  const current = state.path === path ? state : null;
  return (
    <div
      className={cn(
        "relative overflow-hidden",
        fit === "cover" && "bg-muted",
        className,
      )}
      ref={frame}
    >
      {current?.url ? (
        // eslint-disable-next-line @next/next/no-img-element -- private blob URLs cannot use the image optimizer
        <img
          alt={alt}
          className={cn(
            "size-full",
            fit === "cover" ? "object-cover" : "object-contain",
          )}
          decoding="async"
          src={current.url}
        />
      ) : current?.failed ? (
        <div className="text-muted-foreground flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-xs">
          <ImageOff aria-hidden className="size-5" />
          {errorLabel}
        </div>
      ) : (
        <div aria-hidden className="size-full animate-pulse" />
      )}
    </div>
  );
}
