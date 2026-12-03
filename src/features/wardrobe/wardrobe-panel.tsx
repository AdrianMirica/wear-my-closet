"use client";

import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Camera,
  ImagePlus,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Search,
  Shirt,
  Trash2,
  TriangleAlert,
  WifiOff,
  X,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ChangeEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { isUserCacheBlocked, openUserCache } from "@/lib/cache/user-cache";
import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { cn } from "@/lib/utils";
import { OutfitCreator } from "@/features/outfits/outfit-creator";
import type { SavedOutfit } from "@/features/outfits/outfit-store";
import { SavedOutfits } from "@/features/outfits/saved-outfits";
import { useSavedOutfits } from "@/features/outfits/use-saved-outfits";
import {
  groupCodes,
  materials,
  occasions,
  seasons,
  statuses,
  type Category,
} from "./attributes";
import { wardrobeColorPalette } from "./color-palette";
import {
  ImagePreparationError,
  prepareImage,
  retryableImageErrors,
} from "./image-preparation";
import {
  BackgroundProcessingError,
  processImageOnServer,
} from "./image-processing-client";
import { acceptedImageTypes } from "./image-preparation-contract";
import type {
  ImagePreparationErrorCode,
  PreparedImage,
} from "./image-preparation-contract";
import {
  draftFromItem,
  draftToColumns,
  emptyDraft,
  parseItemRow,
  type ItemDraft,
  type WardrobeItem,
} from "./item-draft";
import { fieldClass, ItemForm, useCategoryLabel } from "./item-form";
import {
  defaultFilters,
  filterItems,
  recentCategoryIds,
  type WardrobeFilters,
} from "./wardrobe-filters";
import { WardrobeImage, WardrobeImageProvider } from "./wardrobe-image";
import {
  archiveChanges,
  createCustomCategory,
  createItem,
  deleteItem,
  findDuplicates,
  imagePaths,
  isRetryable,
  loadCategories,
  loadItems,
  parseCategoryRow,
  removeOrphanImages,
  updateItemRow,
  WardrobeConflictError,
  WardrobeNetworkError,
} from "./wardrobe-store";
import {
  flushQueue,
  overlayPending,
  prefetchThumbnails,
  queueItemUpdate,
  resolveConflict,
  syncWardrobe,
  type WardrobeCache,
  type WardrobeConflict,
} from "./wardrobe-sync";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;
type Row = Record<string, unknown>;

type QueueEntry = {
  key: string;
  file: File;
  status:
    "pending" | "preparing" | "processing" | "ready" | "saving" | "failed";
  errorCode?: ImagePreparationErrorCode;
  processingError?:
    "rate-limited" | "output-too-large" | "no-subject" | "unavailable";
  saveFailed?: boolean;
  prepared?: PreparedImage;
  previewUrl?: string;
  draft: ItemDraft;
  keepOriginal: boolean;
  useUncut: boolean;
  imageIsCutout: boolean;
  duplicate: boolean;
  itemId: string;
  versionId: string;
};

type Screen =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "detail"; id: string }
  | { kind: "edit"; id: string }
  | { kind: "outfit"; outfit?: SavedOutfit; key: number }
  | { kind: "outfits" };

export function WardrobePanel({
  supabase,
  userId,
  onCountChange,
}: {
  supabase: Supabase;
  userId: string;
  onCountChange?: (count: number) => void;
}) {
  const opened = useWardrobeCache(userId);
  const online = useOnline();
  const [reconnects, setReconnects] = useState(0);
  useEffect(() => {
    const reconnected = () => setReconnects((count) => count + 1);
    window.addEventListener("online", reconnected);
    return () => window.removeEventListener("online", reconnected);
  }, []);
  if (!opened) return null;
  return (
    <WardrobeImageProvider
      retryKey={reconnects}
      store={opened.cache}
      supabase={supabase}
    >
      <Wardrobe
        cache={opened.cache}
        onCountChange={onCountChange}
        online={online}
        reconnects={reconnects}
        supabase={supabase}
        userId={userId}
      />
    </WardrobeImageProvider>
  );
}

// The wardrobe works without the device cache (e.g. private browsing without
// IndexedDB); it is then simply unavailable offline.
function useWardrobeCache(userId: string) {
  const [state, setState] = useState<{
    userId: string;
    cache: WardrobeCache | null;
  } | null>(null);
  useEffect(() => {
    let active = true;
    let opened: WardrobeCache | null = null;
    void (async () => {
      try {
        if (typeof indexedDB === "undefined") throw new Error("No IndexedDB.");
        if (await isUserCacheBlocked(userId)) throw new Error("Blocked.");
        opened = await openUserCache(userId, () => {
          console.error("Wardrobe cache persistence failed.");
        });
        if (!active) {
          await opened.close().catch(() => undefined);
          return;
        }
        void navigator.storage?.persist?.().catch(() => undefined);
        setState({ userId, cache: opened });
      } catch {
        if (active) setState({ userId, cache: null });
      }
    })();
    return () => {
      active = false;
      void opened?.close().catch(() => undefined);
    };
  }, [userId]);
  return state?.userId === userId ? state : null;
}

function subscribeOnline(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

function useOnline() {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

const cleanupIntervalMs = 24 * 60 * 60 * 1000;

function claimDailyCleanup(userId: string) {
  const key = `wear-my-closet:orphan-cleanup:${userId}`;
  try {
    if (Date.now() - Number(localStorage.getItem(key) ?? 0) < cleanupIntervalMs)
      return null;
    localStorage.setItem(key, String(Date.now()));
    return () => localStorage.removeItem(key);
  } catch {
    return null;
  }
}

function Wardrobe({
  supabase,
  userId,
  cache,
  online,
  reconnects,
  onCountChange,
}: {
  supabase: Supabase;
  userId: string;
  cache: WardrobeCache | null;
  online: boolean;
  reconnects: number;
  onCountChange?: (count: number) => void;
}) {
  const t = useTranslations("Wardrobe");
  const outfitText = useTranslations("Outfits");
  const [load, setLoad] = useState<"loading" | "error" | "ready">("loading");
  const [categories, setCategories] = useState<Category[]>([]);
  const [items, setItems] = useState<WardrobeItem[]>([]);
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const [filters, setFilters] = useState<WardrobeFilters>(defaultFilters);
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const queueRef = useRef<QueueEntry[]>([]);
  const controllers = useRef(new Map<string, AbortController>());
  const running = useRef(false);
  const mounted = useRef(true);
  const syncing = useRef<Promise<void> | null>(null);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [conflicts, setConflicts] = useState<WardrobeConflict[]>([]);
  const [rejected, setRejected] = useState(false);
  const [missingImages, setMissingImages] = useState(0);
  const savedOutfits = useSavedOutfits({ cache, supabase, userId });
  const syncOutfits = savedOutfits.sync;
  const outfitIssues = [...savedOutfits.states.values()].filter(
    (state) => state !== "pending",
  ).length;
  const outfitsPending = savedOutfits.states.size - outfitIssues;

  const categoryMap = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  );
  const recentIds = useMemo(() => recentCategoryIds(items), [items]);

  const showCached = useCallback(async () => {
    if (!cache) return null;
    const [snapshot, pending] = await Promise.all([
      cache.readWardrobe(),
      cache.pending(),
    ]);
    const view = overlayPending(snapshot.items, pending);
    if (mounted.current) {
      setCategories(
        snapshot.categories.flatMap((row) => {
          const category = parseCategoryRow(row);
          return category ? [category] : [];
        }),
      );
      setItems(view.items);
      setPendingIds(view.pendingIds);
      setConflicts(view.conflicts);
      cache
        .hasImages(
          view.items.filter((item) => !item.deletedAt).map((i) => i.imageThumb),
        )
        .then(
          (found) => {
            if (mounted.current) {
              setMissingImages(found.filter((stored) => !stored).length);
            }
          },
          () => undefined,
        );
    }
    return { synced: snapshot.sync !== null, items: view.items };
  }, [cache]);

  const afterSync = useCallback(() => {
    const release = claimDailyCleanup(userId);
    if (!release) return;
    const queued = new Set(
      queueRef.current.flatMap((entry) =>
        Object.values(imagePaths(userId, entry.itemId, entry.versionId)),
      ),
    );
    void removeOrphanImages(supabase, queued).catch(release);
  }, [supabase, userId]);

  const refresh = useCallback(
    async (background = false) => {
      if (!cache) {
        if (!background) setLoad("loading");
        try {
          const [loadedCategories, loadedItems] = await Promise.all([
            loadCategories(supabase),
            loadItems(supabase),
          ]);
          if (!mounted.current) return;
          setCategories(loadedCategories);
          setItems(loadedItems);
          setLoad("ready");
          afterSync();
          await syncOutfits();
        } catch (error) {
          if (background) throw error;
          if (mounted.current) setLoad("error");
        }
        return;
      }
      if (syncing.current) return syncing.current;
      const run = (async () => {
        let synced = false;
        try {
          synced = (await showCached())?.synced ?? false;
        } catch {
          synced = false;
        }
        if (mounted.current) {
          if (synced) setLoad("ready");
          else if (!background) setLoad("loading");
        }
        try {
          await syncWardrobe(supabase, cache);
          const flushed = await flushQueue(supabase, cache);
          if (flushed.rejected && mounted.current) setRejected(true);
          // Items first: queued outfits may refer to item edits.
          await syncOutfits();
          const view = await showCached();
          if (mounted.current) setLoad("ready");
          afterSync();
          if (view) {
            void prefetchThumbnails(
              supabase,
              cache,
              view.items
                .filter((item) => !item.deletedAt)
                .map((item) => item.imageThumb),
            )
              .then(() => showCached())
              .catch(() => undefined);
          }
        } catch (error) {
          if (synced && isRetryable(error)) return;
          if (background) throw error;
          if (mounted.current && !synced) setLoad("error");
        }
      })();
      syncing.current = run;
      try {
        await run;
      } finally {
        syncing.current = null;
      }
    },
    [afterSync, cache, showCached, supabase, syncOutfits],
  );

  useEffect(() => {
    if (!reconnects) return;
    void Promise.resolve()
      .then(() => refresh(true))
      .catch(() => undefined);
  }, [reconnects, refresh]);

  // Outfits saved on another device show up when the list is opened.
  const showingOutfits = screen.kind === "outfits";
  useEffect(() => {
    if (!showingOutfits || !online) return;
    void Promise.resolve()
      .then(syncOutfits)
      .catch(() => undefined);
  }, [online, showingOutfits, syncOutfits]);

  const activeCount = items.filter(
    (item) => !item.deletedAt && !item.archivedAt,
  ).length;
  useEffect(() => {
    if (load === "ready") onCountChange?.(activeCount);
  }, [activeCount, load, onCountChange]);

  useEffect(() => {
    mounted.current = true;
    const pending = controllers.current;
    const entries = queueRef;
    void Promise.resolve().then(() => refresh());
    return () => {
      mounted.current = false;
      for (const controller of pending.values()) controller.abort();
      for (const entry of entries.current) {
        if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
      }
    };
  }, [refresh]);

  async function retryBackgroundRemoval(key: string) {
    const entry = queueRef.current.find((candidate) => candidate.key === key);
    if (!entry?.prepared || entry.imageIsCutout || entry.status === "saving")
      return;
    const controller = new AbortController();
    controllers.current.set(key, controller);
    patchEntry(key, {
      status: "processing",
      processingError: undefined,
      useUncut: false,
    });
    try {
      const { data: sessionData, error: sessionError } =
        await supabase.auth.getSession();
      if (sessionError || !sessionData.session?.access_token) {
        throw new BackgroundProcessingError("unavailable");
      }
      const processed = await processImageOnServer(
        entry.prepared.image,
        sessionData.session.access_token,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const previewUrl = URL.createObjectURL(processed.display.image);
      if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
      patchEntry(key, {
        status: "ready",
        prepared: {
          ...entry.prepared,
          display: processed.display,
          thumbnail: processed.thumbnail,
          colors: processed.colors,
        },
        previewUrl,
        imageIsCutout: true,
        processingError: undefined,
        useUncut: false,
        versionId: crypto.randomUUID(),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      patchEntry(key, {
        status: "ready",
        processingError:
          error instanceof BackgroundProcessingError
            ? error.code
            : "unavailable",
        imageIsCutout: false,
        useUncut: false,
      });
    } finally {
      controllers.current.delete(key);
    }
  }

  function updateQueue(change: (entries: QueueEntry[]) => QueueEntry[]) {
    queueRef.current = change(queueRef.current);
    if (mounted.current) setQueue(queueRef.current);
  }

  function patchEntry(key: string, patch: Partial<QueueEntry>) {
    updateQueue((entries) =>
      entries.map((entry) =>
        entry.key === key ? { ...entry, ...patch } : entry,
      ),
    );
  }

  // Photos are prepared one at a time so a large batch doesn't exhaust memory
  // on a phone; the first ready photo can be tagged while the rest continue.
  async function runQueue() {
    if (running.current) return;
    running.current = true;
    try {
      for (;;) {
        const next = queueRef.current.find(
          (entry) => entry.status === "pending",
        );
        if (!next || !mounted.current) break;
        const controller = new AbortController();
        controllers.current.set(next.key, controller);
        patchEntry(next.key, { status: "preparing" });
        try {
          const prepared = await prepareImage(next.file, {
            signal: controller.signal,
          });
          if (controller.signal.aborted) continue;
          const previewUrl = URL.createObjectURL(prepared.display.image);
          patchEntry(next.key, {
            status: "processing",
            prepared,
            previewUrl,
            draft: emptyDraft(prepared.colors ?? []),
          });
          try {
            const { data: sessionData, error: sessionError } =
              await supabase.auth.getSession();
            if (sessionError || !sessionData.session?.access_token) {
              throw new BackgroundProcessingError("unavailable");
            }
            const processed = await processImageOnServer(
              prepared.image,
              sessionData.session.access_token,
              controller.signal,
            );
            if (controller.signal.aborted) continue;
            URL.revokeObjectURL(previewUrl);
            const processedPreviewUrl = URL.createObjectURL(
              processed.display.image,
            );
            patchEntry(next.key, {
              status: "ready",
              prepared: {
                ...prepared,
                display: processed.display,
                thumbnail: processed.thumbnail,
                colors: processed.colors,
              },
              previewUrl: processedPreviewUrl,
              draft: emptyDraft(processed.colors ?? []),
              imageIsCutout: true,
              processingError: undefined,
              useUncut: false,
            });
          } catch (error) {
            if (controller.signal.aborted) continue;
            patchEntry(next.key, {
              status: "ready",
              processingError:
                error instanceof BackgroundProcessingError
                  ? error.code
                  : "unavailable",
              imageIsCutout: false,
              useUncut: false,
            });
          }
          findDuplicates(supabase, prepared.sha256).then(
            (found) => {
              if (found.length) patchEntry(next.key, { duplicate: true });
            },
            () => undefined,
          );
        } catch (error) {
          if (controller.signal.aborted) continue;
          patchEntry(next.key, {
            status: "failed",
            errorCode:
              error instanceof ImagePreparationError
                ? error.code
                : "processing-failed",
          });
        } finally {
          controllers.current.delete(next.key);
        }
      }
    } finally {
      running.current = false;
    }
  }

  function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length) return;
    const added = files.map<QueueEntry>((file) => ({
      key: crypto.randomUUID(),
      file,
      status: "pending",
      draft: emptyDraft(),
      keepOriginal: false,
      useUncut: false,
      imageIsCutout: false,
      duplicate: false,
      itemId: crypto.randomUUID(),
      versionId: crypto.randomUUID(),
    }));
    updateQueue((entries) => [...entries, ...added]);
    setActiveKey((current) => current ?? added[0].key);
    setScreen({ kind: "add" });
    void runQueue();
  }

  function removeEntry(key: string) {
    controllers.current.get(key)?.abort();
    const entry = queueRef.current.find((candidate) => candidate.key === key);
    if (entry?.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    updateQueue((entries) =>
      entries.filter((candidate) => candidate.key !== key),
    );
    const remaining = queueRef.current;
    setActiveKey(remaining[0]?.key ?? null);
    if (!remaining.length) setScreen({ kind: "list" });
  }

  async function saveEntry(entry: QueueEntry) {
    if (!entry.prepared || (!entry.imageIsCutout && !entry.useUncut)) {
      return;
    }
    patchEntry(entry.key, { status: "saving", saveFailed: false });
    try {
      const { item: saved, row } = await createItem(supabase, {
        userId,
        itemId: entry.itemId,
        versionId: entry.versionId,
        hash: entry.prepared.sha256,
        imageIsCutout: entry.imageIsCutout,
        thumbnail: entry.prepared.thumbnail.image,
        display: entry.prepared.display.image,
        original: entry.keepOriginal ? entry.prepared.image : null,
        columns: draftToColumns(entry.draft, categoryMap),
      });
      await cache?.writeWardrobe({ items: [row] }).catch(() => undefined);
      if (!mounted.current) return;
      setItems((current) => [
        saved,
        ...current.filter((item) => item.id !== saved.id),
      ]);
      removeEntry(entry.key);
    } catch {
      patchEntry(entry.key, { status: "ready", saveFailed: true });
    }
  }

  async function addCustomCategory(base: Category, name: string) {
    const created = await createCustomCategory(supabase, base.id, name);
    setCategories((current) => [...current, created]);
    return created;
  }

  function replaceItem(item: WardrobeItem) {
    setItems((current) =>
      current.map((candidate) => (candidate.id === item.id ? item : candidate)),
    );
  }

  // Online edits go straight to the server so conflicts surface immediately.
  // Offline, or when the request cannot reach the server, the edit is queued
  // on the device and sent once the connection returns.
  async function changeItem(item: WardrobeItem, changes: Row) {
    if (online && !pendingIds.has(item.id)) {
      try {
        const row = await updateItemRow(
          supabase,
          item.id,
          item.version,
          changes,
        );
        const updated = parseItemRow(row);
        if (!updated) throw new Error("The saved item could not be read.");
        await cache?.writeWardrobe({ items: [row] }).catch(() => undefined);
        replaceItem(updated);
        return updated;
      } catch (error) {
        if (!cache || !isRetryable(error)) throw error;
      }
    }
    if (!cache) throw new WardrobeNetworkError();
    await queueItemUpdate(cache, item, changes);
    const view = await showCached();
    if (online) void refresh(true).catch(() => undefined);
    const updated = view?.items.find((candidate) => candidate.id === item.id);
    if (!updated) throw new Error("The queued item could not be read.");
    return updated;
  }

  async function removeItem(item: WardrobeItem) {
    const { item: deleted, row } = await deleteItem(supabase, item);
    if (cache) {
      try {
        if (row) await cache.writeWardrobe({ items: [row] });
        if (pendingIds.has(item.id)) await cache.acknowledge(item.id);
        await showCached();
        return;
      } catch {
        // The next sync brings the cache up to date.
      }
    }
    replaceItem(deleted);
  }

  async function resolve(conflict: WardrobeConflict, keep: "local" | "remote") {
    if (!cache) return;
    try {
      await resolveConflict(cache, conflict, keep);
      await showCached();
      if (keep === "local" && online) await refresh(true);
    } catch {
      // Left queued; the banner stays until the choice succeeds.
    }
  }

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h2 className="text-3xl font-medium tracking-[-0.03em]">
          {t("title")}
        </h2>
        {load === "ready" && (
          <p className="text-muted-foreground mt-1 text-sm">
            {t("count", { count: activeCount })}
          </p>
        )}
      </div>
      {load === "ready" && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            className="min-h-11"
            onClick={() => setScreen({ kind: "outfit", key: Date.now() })}
            type="button"
            variant="outline"
          >
            <Shirt aria-hidden />
            {outfitText("newOutfit")}
          </Button>
          <Button
            className="min-h-11"
            onClick={() => setScreen({ kind: "outfits" })}
            type="button"
            variant="outline"
          >
            {outfitText("savedOutfits")}
          </Button>
          <AddButtons disabled={!online} onFiles={addFiles} />
        </div>
      )}
    </div>
  );

  const banner = load === "ready" && (
    <SyncStatus
      categoryMap={categoryMap}
      conflicts={conflicts}
      missingImages={missingImages}
      onDismissRejected={() => setRejected(false)}
      onResolve={(conflict, keep) => void resolve(conflict, keep)}
      onReviewOutfits={() => setScreen({ kind: "outfits" })}
      online={online}
      outfitIssues={screen.kind === "outfits" ? 0 : outfitIssues}
      pending={pendingIds.size - conflicts.length + outfitsPending}
      rejected={rejected}
    />
  );

  let body: ReactNode;
  if (load === "loading") {
    body = (
      <p
        className="text-muted-foreground flex items-center gap-2 text-sm"
        role="status"
      >
        <LoaderCircle aria-hidden className="size-4 animate-spin" />
        {t("loading")}
      </p>
    );
  } else if (load === "error") {
    body = (
      <div className="grid justify-items-start gap-3">
        <p className="text-destructive text-sm" role="alert">
          {t("loadError")}
        </p>
        <Button onClick={() => void refresh()} type="button" variant="outline">
          {t("retry")}
        </Button>
      </div>
    );
  } else if (screen.kind === "add" && queue.length) {
    const active = queue.find((entry) => entry.key === activeKey) ?? queue[0];
    body = (
      <AddFlow
        active={active}
        categories={categories}
        categoryMap={categoryMap}
        onCancel={() => removeEntry(active.key)}
        onRetryBackgroundRemoval={() => void retryBackgroundRemoval(active.key)}
        onRetry={() => {
          patchEntry(active.key, { status: "pending", errorCode: undefined });
          void runQueue();
        }}
        onChange={(patch) => patchEntry(active.key, patch)}
        onCreateCustomCategory={addCustomCategory}
        onSave={() => void saveEntry(active)}
        onSelect={setActiveKey}
        onUseUncut={() => patchEntry(active.key, { useUncut: true })}
        queue={queue}
        recentIds={recentIds}
      />
    );
  } else if (screen.kind === "outfit") {
    body = (
      <OutfitCreator
        cache={cache}
        categories={categories}
        initial={screen.outfit}
        items={items}
        key={screen.outfit?.id ?? screen.key}
        onAdjustItem={(item, adjust) =>
          changeItem(item, { anchor_adjust: adjust })
        }
        onClose={() =>
          setScreen(screen.outfit ? { kind: "outfits" } : { kind: "list" })
        }
        onSaveOutfit={
          cache || online
            ? (request) => savedOutfits.save(request, online)
            : null
        }
        online={online}
        supabase={supabase}
        userId={userId}
      />
    );
  } else if (screen.kind === "outfits") {
    body = (
      <div className="grid gap-4">
        <div className="flex items-center gap-2">
          <Button
            onClick={() => setScreen({ kind: "list" })}
            type="button"
            variant="ghost"
          >
            <ArrowLeft aria-hidden />
            {t("back")}
          </Button>
          <h3 className="text-xl font-medium">{outfitText("savedOutfits")}</h3>
        </div>
        <SavedOutfits
          conflicts={savedOutfits.conflicts}
          failed={savedOutfits.failed}
          items={items}
          onDiscard={(id) =>
            void savedOutfits.discard(id).catch(() => undefined)
          }
          onOpen={(outfit) =>
            setScreen({ kind: "outfit", outfit, key: Date.now() })
          }
          onResolve={(id, keep) =>
            void savedOutfits.resolve(id, keep, online).catch(() => undefined)
          }
          onRetry={() => void syncOutfits()}
          online={online}
          outfits={savedOutfits.outfits}
          states={savedOutfits.states}
        />
      </div>
    );
  } else if (screen.kind === "detail" || screen.kind === "edit") {
    const item = items.find(
      (candidate) => candidate.id === screen.id && !candidate.deletedAt,
    );
    body = item ? (
      <ItemDetail
        categories={categories}
        categoryMap={categoryMap}
        editing={screen.kind === "edit"}
        item={item}
        onBack={() => setScreen({ kind: "list" })}
        onCreateCustomCategory={addCustomCategory}
        onChangeItem={changeItem}
        onDelete={async (target) => {
          await removeItem(target);
          setScreen({ kind: "list" });
        }}
        onEdit={(editing) =>
          setScreen({ kind: editing ? "edit" : "detail", id: item.id })
        }
        online={online}
        onReload={() => refresh(true)}
        recentIds={recentIds}
      />
    ) : null;
  }
  if (!body) {
    body = (
      <ItemList
        categoryMap={categoryMap}
        filters={filters}
        items={items}
        onFilters={setFilters}
        onOpen={(id) => setScreen({ kind: "detail", id })}
        onResume={queue.length ? () => setScreen({ kind: "add" }) : undefined}
      />
    );
  }

  return (
    <section
      aria-labelledby="wardrobe-title"
      className="mx-auto mb-12 grid w-full max-w-6xl gap-6 px-5 sm:mb-16 sm:px-8"
      id="wardrobe"
    >
      <span className="sr-only" id="wardrobe-title">
        {t("title")}
      </span>
      {header}
      {banner}
      {body}
    </section>
  );
}

function AddButtons({
  disabled,
  onFiles,
}: {
  disabled: boolean;
  onFiles: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const t = useTranslations("Wardrobe");
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const accept = acceptedImageTypes.join(",");
  return (
    <div className="flex flex-wrap items-center gap-2">
      {disabled && (
        <p className="text-muted-foreground basis-full text-xs sm:basis-auto">
          {t("addOnlineOnly")}
        </p>
      )}
      <Button
        className="min-h-11"
        disabled={disabled}
        onClick={() => camera.current?.click()}
        type="button"
      >
        <Camera aria-hidden />
        {t("addPhoto")}
      </Button>
      <Button
        className="min-h-11"
        disabled={disabled}
        onClick={() => gallery.current?.click()}
        type="button"
        variant="outline"
      >
        <ImagePlus aria-hidden />
        {t("addGallery")}
      </Button>
      <input
        accept={accept}
        aria-label={t("addPhoto")}
        capture="environment"
        className="sr-only"
        onChange={onFiles}
        ref={camera}
        tabIndex={-1}
        type="file"
      />
      <input
        accept={accept}
        aria-label={t("addGallery")}
        className="sr-only"
        data-testid="wardrobe-gallery-input"
        multiple
        onChange={onFiles}
        ref={gallery}
        tabIndex={-1}
        type="file"
      />
    </div>
  );
}

function SyncStatus({
  online,
  pending,
  conflicts,
  rejected,
  missingImages,
  outfitIssues,
  categoryMap,
  onResolve,
  onDismissRejected,
  onReviewOutfits,
}: {
  online: boolean;
  pending: number;
  conflicts: WardrobeConflict[];
  rejected: boolean;
  missingImages: number;
  outfitIssues: number;
  categoryMap: ReadonlyMap<string, Category>;
  onResolve: (conflict: WardrobeConflict, keep: "local" | "remote") => void;
  onDismissRejected: () => void;
  onReviewOutfits: () => void;
}) {
  const t = useTranslations("Wardrobe");
  const outfitText = useTranslations("Outfits");
  const itemText = useItemText();
  if (online && !pending && !conflicts.length && !rejected && !outfitIssues) {
    return null;
  }
  return (
    <div className="grid gap-3" data-testid="wardrobe-sync-status">
      {(!online || pending > 0) && (
        <div
          className="border-border bg-muted/40 flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
          role="status"
        >
          {online ? (
            <RefreshCw aria-hidden className="mt-0.5 size-4 shrink-0" />
          ) : (
            <WifiOff aria-hidden className="mt-0.5 size-4 shrink-0" />
          )}
          <div className="grid gap-1">
            {!online && <p className="font-medium">{t("offlineTitle")}</p>}
            {!online && (
              <p className="text-muted-foreground">{t("offlineDescription")}</p>
            )}
            {pending > 0 && <p>{t("pendingChanges", { count: pending })}</p>}
            {!online && missingImages > 0 && (
              <p className="text-muted-foreground">
                {t("missingImages", { count: missingImages })}
              </p>
            )}
          </div>
        </div>
      )}
      {conflicts.map((conflict) => (
        <div
          className="border-destructive/40 grid gap-3 rounded-lg border px-4 py-3 text-sm"
          key={conflict.itemId}
          role="alert"
        >
          <p>
            {t("syncConflict", {
              item: itemText(conflict.remote, categoryMap).type,
            })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => onResolve(conflict, "local")}
              type="button"
              variant="outline"
            >
              {t("keepMine")}
            </Button>
            <Button
              onClick={() => onResolve(conflict, "remote")}
              type="button"
              variant="outline"
            >
              {t("keepServer")}
            </Button>
          </div>
        </div>
      ))}
      {outfitIssues > 0 && (
        <div
          className="border-destructive/40 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm"
          role="alert"
        >
          <p>{outfitText("syncIssues", { count: outfitIssues })}</p>
          <Button onClick={onReviewOutfits} type="button" variant="outline">
            {outfitText("reviewOutfits")}
          </Button>
        </div>
      )}
      {rejected && (
        <div
          className="border-destructive/40 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm"
          role="alert"
        >
          <p>{t("syncRejected")}</p>
          <Button onClick={onDismissRejected} type="button" variant="ghost">
            {t("dismiss")}
          </Button>
        </div>
      )}
    </div>
  );
}

function QueueStatus({ entry }: { entry: QueueEntry }) {
  const t = useTranslations("Wardrobe");
  if (
    entry.status === "pending" ||
    entry.status === "preparing" ||
    entry.status === "processing"
  ) {
    return (
      <span className="flex items-center gap-1.5">
        <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
        {t(
          entry.status === "processing" ? "queueProcessing" : "queuePreparing",
        )}
      </span>
    );
  }
  if (entry.status === "saving") return <span>{t("queueSaving")}</span>;
  if (entry.status === "failed") {
    return <span className="text-destructive">{t("queueFailed")}</span>;
  }
  if (entry.saveFailed) {
    return <span className="text-destructive">{t("queueSaveFailed")}</span>;
  }
  return <span>{t("queueReady")}</span>;
}

function AddFlow({
  queue,
  active,
  categories,
  categoryMap,
  recentIds,
  onSelect,
  onChange,
  onSave,
  onCancel,
  onRetry,
  onRetryBackgroundRemoval,
  onUseUncut,
  onCreateCustomCategory,
}: {
  queue: QueueEntry[];
  active: QueueEntry;
  categories: Category[];
  categoryMap: ReadonlyMap<string, Category>;
  recentIds: string[];
  onSelect: (key: string) => void;
  onChange: (patch: Partial<QueueEntry>) => void;
  onSave: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onRetryBackgroundRemoval: () => void;
  onUseUncut: () => void;
  onCreateCustomCategory: (base: Category, name: string) => Promise<Category>;
}) {
  const t = useTranslations("Wardrobe");
  const position = queue.indexOf(active) + 1;
  return (
    <div className="grid gap-6">
      {queue.length > 1 && (
        <nav aria-label={t("queueTitle")} className="grid gap-2">
          <p className="text-sm font-semibold">{t("queueTitle")}</p>
          <ol className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {queue.map((entry, index) => (
              <li key={entry.key}>
                <button
                  aria-current={entry.key === active.key ? "step" : undefined}
                  className={cn(
                    "focus-visible:ring-ring/50 grid min-h-11 min-w-36 gap-0.5 rounded-lg border px-3 py-2 text-left text-xs outline-none focus-visible:ring-3",
                    entry.key === active.key
                      ? "border-primary"
                      : "border-border hover:bg-muted",
                  )}
                  onClick={() => onSelect(entry.key)}
                  type="button"
                >
                  <span className="font-medium">
                    {t("queuePosition", {
                      current: index + 1,
                      total: queue.length,
                    })}
                  </span>
                  <span className="text-muted-foreground">
                    <QueueStatus entry={entry} />
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="grid max-w-2xl gap-6">
        {queue.length === 1 && (
          <p className="text-muted-foreground text-sm">
            {t("queuePosition", { current: position, total: queue.length })}
            {" · "}
            <QueueStatus entry={active} />
          </p>
        )}
        {active.status === "failed" ? (
          <div className="grid justify-items-start gap-3">
            <p className="text-destructive flex gap-2 text-sm" role="alert">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              {t(`imageErrors.${active.errorCode ?? "processing-failed"}`)}
            </p>
            <div className="flex flex-wrap gap-2">
              {retryableImageErrors.includes(
                active.errorCode ?? "processing-failed",
              ) && (
                <Button onClick={onRetry} type="button" variant="outline">
                  <RefreshCw aria-hidden />
                  {t("retry")}
                </Button>
              )}
              <Button onClick={onCancel} type="button" variant="outline">
                <X aria-hidden />
                {t("discard")}
              </Button>
            </div>
          </div>
        ) : active.status === "pending" || active.status === "preparing" ? (
          <div className="grid justify-items-start gap-3">
            <div
              aria-hidden
              className="bg-muted aspect-[3/4] w-full max-w-xs animate-pulse rounded-lg"
            />
            <Button onClick={onCancel} type="button" variant="outline">
              <X aria-hidden />
              {t("discard")}
            </Button>
          </div>
        ) : active.status === "processing" ? (
          <div className="grid justify-items-start gap-3">
            {active.previewUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- local blob preview
              <img
                alt=""
                className="bg-muted aspect-[3/4] w-full max-w-xs rounded-lg object-cover"
                src={active.previewUrl}
              />
            )}
            <p
              className="text-muted-foreground flex items-center gap-2 text-sm"
              role="status"
            >
              <LoaderCircle aria-hidden className="size-4 animate-spin" />
              {t("queueProcessing")}
            </p>
            <Button onClick={onCancel} type="button" variant="outline">
              <X aria-hidden />
              {t("discard")}
            </Button>
          </div>
        ) : (
          <ItemForm
            busy={active.status === "saving"}
            canSubmit={active.imageIsCutout || active.useUncut}
            categories={categories}
            categoryMap={categoryMap}
            colorsDetected={Boolean(active.prepared?.colors)}
            draft={active.draft}
            error={active.saveFailed ? t("saveError") : null}
            extra={
              <label className="flex items-start gap-3 text-sm">
                <input
                  checked={active.keepOriginal}
                  className="accent-primary mt-0.5 size-4"
                  onChange={(event) =>
                    onChange({ keepOriginal: event.target.checked })
                  }
                  type="checkbox"
                />
                {t("keepOriginal")}
              </label>
            }
            key={active.key}
            notices={
              <>
                {active.duplicate && (
                  <p className="bg-muted flex gap-2 rounded-lg px-3 py-2.5 text-sm">
                    <TriangleAlert
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0"
                    />
                    {t("duplicateWarning")}
                  </p>
                )}
                {active.processingError && (
                  <div
                    className="border-destructive/40 grid gap-3 rounded-lg border px-4 py-3 text-sm"
                    role="alert"
                  >
                    <p>
                      {t(`backgroundRemovalErrors.${active.processingError}`)}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={active.status === "saving"}
                        onClick={onRetryBackgroundRemoval}
                        type="button"
                        variant="outline"
                      >
                        <RefreshCw aria-hidden />
                        {t("retryBackgroundRemoval")}
                      </Button>
                      <Button
                        aria-pressed={active.useUncut}
                        disabled={active.useUncut || active.status === "saving"}
                        onClick={onUseUncut}
                        type="button"
                        variant={active.useUncut ? "secondary" : "outline"}
                      >
                        {active.useUncut
                          ? t("uncutAccepted")
                          : t("saveWithoutBackgroundRemoval")}
                      </Button>
                    </div>
                  </div>
                )}
              </>
            }
            onCancel={onCancel}
            onChange={(draft) => onChange({ draft })}
            onCreateCustomCategory={onCreateCustomCategory}
            onSubmit={onSave}
            preview={
              active.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- local blob preview
                <img
                  alt=""
                  className="bg-muted aspect-[3/4] w-full max-w-xs rounded-lg object-cover"
                  src={active.previewUrl}
                />
              ) : undefined
            }
            recentIds={recentIds}
            submitLabel={t("save")}
          />
        )}
      </div>
    </div>
  );
}

function useItemText() {
  const t = useTranslations("Wardrobe");
  const colorNames = useTranslations("WardrobeColors");
  const categoryLabel = useCategoryLabel();
  return useCallback(
    (item: WardrobeItem, categoryMap: ReadonlyMap<string, Category>) => {
      const category = categoryMap.get(item.categoryId);
      const type = category ? categoryLabel(category) : "";
      const colors = item.colors.map((color) => colorNames(color.paletteKey));
      return {
        type,
        label: t("itemLabel", { type, colors: colors.join(", ") }),
        terms: [
          type,
          ...colors,
          ...item.materials.map((material) => t(`materialValues.${material}`)),
          ...item.occasions.map((occasion) => t(`occasionValues.${occasion}`)),
          t(`statusValues.${item.status}`),
          item.brand ?? "",
          item.notes ?? "",
        ],
      };
    },
    [categoryLabel, colorNames, t],
  );
}

function FilterSelect<T extends string>({
  label,
  value,
  values,
  display,
  onChange,
}: {
  label: string;
  value: T | null;
  values: readonly T[];
  display: (value: T) => string;
  onChange: (value: T | null) => void;
}) {
  const t = useTranslations("Wardrobe");
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      {label}
      <select
        className={fieldClass}
        onChange={(event) =>
          onChange(event.target.value ? (event.target.value as T) : null)
        }
        value={value ?? ""}
      >
        <option value="">{t("any")}</option>
        {values.map((entry) => (
          <option key={entry} value={entry}>
            {display(entry)}
          </option>
        ))}
      </select>
    </label>
  );
}

function ItemList({
  items,
  categoryMap,
  filters,
  onFilters,
  onOpen,
  onResume,
}: {
  items: WardrobeItem[];
  categoryMap: ReadonlyMap<string, Category>;
  filters: WardrobeFilters;
  onFilters: (filters: WardrobeFilters) => void;
  onOpen: (id: string) => void;
  onResume?: () => void;
}) {
  const t = useTranslations("Wardrobe");
  const taxonomy = useTranslations("WardrobeTaxonomy");
  const colorNames = useTranslations("WardrobeColors");
  const itemText = useItemText();
  const visible = useMemo(
    () =>
      filterItems(
        items,
        categoryMap,
        filters,
        (item) => itemText(item, categoryMap).terms,
      ),
    [categoryMap, filters, itemText, items],
  );
  const hasItems = items.some((item) => !item.deletedAt);
  const activeFilters =
    filters.group ||
    filters.color ||
    filters.season ||
    filters.occasion ||
    filters.status ||
    filters.material ||
    filters.archived;
  const set = (change: Partial<WardrobeFilters>) =>
    onFilters({ ...filters, ...change });

  return (
    <div className="grid gap-5">
      <p className="text-muted-foreground max-w-2xl text-sm leading-relaxed">
        {t("addHint")}
      </p>
      {onResume && (
        <Button
          className="justify-self-start"
          onClick={onResume}
          type="button"
          variant="outline"
        >
          {t("queueTitle")}
        </Button>
      )}
      {hasItems && (
        <div className="grid gap-3">
          <label className="relative block max-w-xl">
            <span className="sr-only">{t("search")}</span>
            <Search
              aria-hidden
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            />
            <input
              className={cn(fieldClass, "pl-9")}
              onChange={(event) => set({ query: event.target.value })}
              placeholder={t("search")}
              type="search"
              value={filters.query}
            />
          </label>
          <details
            className="border-border rounded-lg border px-4 py-3"
            open={Boolean(activeFilters) || undefined}
          >
            <summary className="focus-visible:outline-ring cursor-pointer rounded-sm text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2">
              {t("filters")}
            </summary>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <FilterSelect
                display={(code) => taxonomy(`groups.${code}`)}
                label={t("group")}
                onChange={(group) => set({ group })}
                value={filters.group}
                values={groupCodes}
              />
              <FilterSelect
                display={(key) => colorNames(key)}
                label={t("color")}
                onChange={(color) => set({ color })}
                value={filters.color}
                values={wardrobeColorPalette.map(({ key }) => key)}
              />
              <FilterSelect
                display={(season) => t(`seasonValues.${season}`)}
                label={t("season")}
                onChange={(season) => set({ season })}
                value={filters.season}
                values={seasons}
              />
              <FilterSelect
                display={(occasion) => t(`occasionValues.${occasion}`)}
                label={t("occasion")}
                onChange={(occasion) => set({ occasion })}
                value={filters.occasion}
                values={occasions}
              />
              <FilterSelect
                display={(status) => t(`statusValues.${status}`)}
                label={t("status")}
                onChange={(status) => set({ status })}
                value={filters.status}
                values={statuses}
              />
              <FilterSelect
                display={(material) => t(`materialValues.${material}`)}
                label={t("material")}
                onChange={(material) => set({ material })}
                value={filters.material}
                values={materials}
              />
              <label className="grid gap-1.5 text-sm font-medium">
                {t("sort")}
                <select
                  className={fieldClass}
                  onChange={(event) =>
                    set({
                      sort:
                        event.target.value === "oldest" ? "oldest" : "newest",
                    })
                  }
                  value={filters.sort}
                >
                  <option value="newest">{t("sortNewest")}</option>
                  <option value="oldest">{t("sortOldest")}</option>
                </select>
              </label>
              <label className="flex min-h-11 items-center gap-3 self-end text-sm">
                <input
                  checked={filters.archived}
                  className="accent-primary size-4"
                  onChange={(event) => set({ archived: event.target.checked })}
                  type="checkbox"
                />
                {t("showArchived")}
              </label>
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-muted-foreground text-xs">
                {t("wearSortLater")}
              </p>
              <Button
                disabled={!activeFilters && !filters.query}
                onClick={() => onFilters(defaultFilters)}
                type="button"
                variant="ghost"
              >
                {t("clearFilters")}
              </Button>
            </div>
          </details>
        </div>
      )}
      {!hasItems ? (
        <div className="border-border grid justify-items-start gap-2 rounded-lg border border-dashed px-5 py-10">
          <p className="text-base">{t("empty")}</p>
        </div>
      ) : !visible.length ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("noResults")}
        </p>
      ) : (
        <VirtualItemGrid
          categoryMap={categoryMap}
          items={visible}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}

const gridBreakpoints = [
  [1024, 5],
  [768, 4],
  [640, 3],
] as const;

function columnsFor(width: number) {
  return gridBreakpoints.find(([min]) => width >= min)?.[1] ?? 2;
}

function useGridColumns() {
  const [columns, setColumns] = useState(() =>
    typeof window === "undefined" ? 2 : columnsFor(window.innerWidth),
  );
  useEffect(() => {
    const update = () => setColumns(columnsFor(window.innerWidth));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return columns;
}

function VirtualItemGrid({
  items,
  categoryMap,
  onOpen,
}: {
  items: WardrobeItem[];
  categoryMap: ReadonlyMap<string, Category>;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations("Wardrobe");
  const itemText = useItemText();
  const columns = useGridColumns();
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const rowCount = Math.ceil(items.length / columns);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () =>
      setScrollMargin(list.getBoundingClientRect().top + window.scrollY);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, []);

  const virtualizer = useWindowVirtualizer({
    count: rowCount,
    estimateSize: () => 320,
    overscan: 3,
    scrollMargin,
  });
  const rows = virtualizer.getVirtualItems();

  return (
    <div
      aria-label={t("count", { count: items.length })}
      className="relative"
      data-testid="wardrobe-grid"
      ref={listRef}
      role="list"
      style={{ height: virtualizer.getTotalSize() }}
    >
      {rows.map((row) => (
        <div
          className="absolute inset-x-0 top-0 grid gap-3 pb-3"
          data-index={row.index}
          key={row.key}
          ref={virtualizer.measureElement}
          role="presentation"
          style={{
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            transform: `translateY(${row.start - virtualizer.options.scrollMargin}px)`,
          }}
        >
          {items
            .slice(row.index * columns, row.index * columns + columns)
            .map((item, offset) => {
              const text = itemText(item, categoryMap);
              return (
                <div
                  aria-posinset={row.index * columns + offset + 1}
                  aria-setsize={items.length}
                  key={item.id}
                  role="listitem"
                >
                  <button
                    aria-label={text.label}
                    className="focus-visible:ring-ring/50 group grid w-full gap-2 rounded-lg text-left outline-none focus-visible:ring-3"
                    onClick={() => onOpen(item.id)}
                    type="button"
                  >
                    <WardrobeImage
                      alt=""
                      className="aspect-[3/4] rounded-lg transition-opacity group-hover:opacity-90"
                      errorLabel={t("imageError")}
                      path={item.imageThumb}
                    />
                    <span className="flex items-center gap-2 text-sm">
                      <span className="flex -space-x-1">
                        {item.colors.map((color) => (
                          <span
                            aria-hidden
                            className="border-background size-3.5 rounded-full border-2"
                            key={color.paletteKey}
                            style={{ backgroundColor: color.hex }}
                          />
                        ))}
                      </span>
                      <span className="truncate">{text.type}</span>
                    </span>
                  </button>
                </div>
              );
            })}
        </div>
      ))}
    </div>
  );
}

function ItemDetail({
  item,
  editing,
  online,
  categories,
  categoryMap,
  recentIds,
  onBack,
  onEdit,
  onChangeItem,
  onDelete,
  onReload,
  onCreateCustomCategory,
}: {
  item: WardrobeItem;
  editing: boolean;
  online: boolean;
  categories: Category[];
  categoryMap: ReadonlyMap<string, Category>;
  recentIds: string[];
  onBack: () => void;
  onEdit: (editing: boolean) => void;
  onChangeItem: (item: WardrobeItem, changes: Row) => Promise<WardrobeItem>;
  onDelete: (item: WardrobeItem) => Promise<void>;
  onReload: () => Promise<void>;
  onCreateCustomCategory: (base: Category, name: string) => Promise<Category>;
}) {
  const t = useTranslations("Wardrobe");
  const colorNames = useTranslations("WardrobeColors");
  const format = useFormatter();
  const itemText = useItemText();
  const [draft, setDraft] = useState(() => draftFromItem(item));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const text = itemText(item, categoryMap);

  async function run(action: () => Promise<void>, failure: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      if (caught instanceof WardrobeConflictError) {
        setError(t("conflict"));
        await onReload().catch(() => setError(failure));
      } else {
        setError(failure);
      }
    } finally {
      setBusy(false);
    }
  }

  const backButton = (
    <Button
      className="justify-self-start"
      onClick={editing ? () => onEdit(false) : onBack}
      type="button"
      variant="ghost"
    >
      <ArrowLeft aria-hidden />
      {editing ? t("cancel") : t("back")}
    </Button>
  );

  if (editing) {
    return (
      <div className="grid max-w-2xl gap-4">
        {backButton}
        <ItemForm
          busy={busy}
          categories={categories}
          categoryMap={categoryMap}
          draft={draft}
          error={error}
          onCancel={() => {
            setDraft(draftFromItem(item));
            setError(null);
            onEdit(false);
          }}
          onChange={setDraft}
          onCreateCustomCategory={onCreateCustomCategory}
          onSubmit={() =>
            void run(async () => {
              const updated = await onChangeItem(
                item,
                draftToColumns(draft, categoryMap),
              );
              setDraft(draftFromItem(updated));
              onEdit(false);
            }, t("updateError"))
          }
          recentIds={recentIds}
          submitLabel={t("saveChanges")}
        />
      </div>
    );
  }

  const rows: [string, string][] = [
    [
      t("colors"),
      item.colors.map((color) => colorNames(color.paletteKey)).join(", "),
    ],
    [
      t("seasons"),
      item.seasons.map((season) => t(`seasonValues.${season}`)).join(", "),
    ],
    [t("warmth"), t("warmthValue", { value: item.warmth })],
    [t("status"), t(`statusValues.${item.status}`)],
  ];
  if (item.materials.length) {
    rows.push([
      t("materials"),
      item.materials
        .map((material) => t(`materialValues.${material}`))
        .join(", "),
    ]);
  }
  if (item.pattern)
    rows.push([t("pattern"), t(`patternValues.${item.pattern}`)]);
  if (item.sleeveLength) {
    rows.push([t("sleeve"), t(`sleeveValues.${item.sleeveLength}`)]);
  }
  if (item.occasions.length) {
    rows.push([
      t("occasions"),
      item.occasions
        .map((occasion) => t(`occasionValues.${occasion}`))
        .join(", "),
    ]);
  }
  if (item.brand) rows.push([t("brand"), item.brand]);
  if (item.size) rows.push([t("size"), item.size]);
  if (item.price !== null) {
    rows.push([
      t("price"),
      format.number(item.price, { maximumFractionDigits: 2 }),
    ]);
  }
  if (item.purchasedAt) {
    rows.push([
      t("purchasedAt"),
      format.dateTime(new Date(`${item.purchasedAt}T00:00:00`), {
        dateStyle: "medium",
      }),
    ]);
  }
  if (item.notes) rows.push([t("notes"), item.notes]);

  return (
    <div className="grid gap-4">
      {backButton}
      <div className="grid gap-8 md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="grid content-start gap-2">
          <WardrobeImage
            alt={text.label}
            className="aspect-[3/4] w-full rounded-lg"
            eager
            errorLabel={t("imageError")}
            path={item.imageCutout}
          />
          {!item.imageIsCutout && (
            <p className="text-muted-foreground text-xs">{t("notCutout")}</p>
          )}
        </div>
        <div className="grid content-start gap-6">
          <div>
            <h3 className="text-2xl font-semibold tracking-tight">
              {text.type}
            </h3>
            <p className="text-muted-foreground mt-1 text-sm">
              {t("added", {
                date: format.dateTime(new Date(item.createdAt), {
                  dateStyle: "medium",
                }),
              })}
              {item.archivedAt && ` · ${t("archivedLabel")}`}
            </p>
          </div>
          <dl className="divide-border border-border grid divide-y border-y text-sm">
            {rows.map(([label, value]) => (
              <div
                className="grid grid-cols-[8rem_1fr] gap-3 py-2.5"
                key={label}
              >
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-muted-foreground text-sm">{t("historyLater")}</p>
          {error && (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          )}
          {confirmDelete ? (
            <div
              className="border-destructive/40 grid gap-3 rounded-lg border p-4"
              role="group"
            >
              <p className="text-sm font-medium">{t("deleteConfirm")}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={busy || !online}
                  onClick={() =>
                    void run(() => onDelete(item), t("deleteError"))
                  }
                  className="bg-destructive hover:bg-destructive/85 text-white"
                  type="button"
                >
                  <Trash2 aria-hidden />
                  {t("deleteConfirmAction")}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => setConfirmDelete(false)}
                  type="button"
                  variant="outline"
                >
                  {t("cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={busy}
                onClick={() => {
                  setDraft(draftFromItem(item));
                  setError(null);
                  onEdit(true);
                }}
                type="button"
              >
                <Pencil aria-hidden />
                {t("edit")}
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await onChangeItem(item, archiveChanges(!item.archivedAt));
                  }, t("updateError"))
                }
                type="button"
                variant="outline"
              >
                {item.archivedAt ? (
                  <ArchiveRestore aria-hidden />
                ) : (
                  <Archive aria-hidden />
                )}
                {item.archivedAt ? t("unarchive") : t("archive")}
              </Button>
              <Button
                disabled={busy || !online}
                onClick={() => setConfirmDelete(true)}
                type="button"
                variant="ghost"
              >
                <Trash2 aria-hidden />
                {t("delete")}
              </Button>
              {!online && (
                <p className="text-muted-foreground basis-full text-xs">
                  {t("deleteOnlineOnly")}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
