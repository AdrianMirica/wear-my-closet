"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import {
  isRetryable,
  WardrobeNetworkError,
} from "@/features/wardrobe/wardrobe-store";
import type { WardrobeCache } from "@/features/wardrobe/wardrobe-sync";
import type { OutfitSlot } from "./outfit-builder";
import {
  fetchOutfitRow,
  loadOutfits,
  saveOutfit,
  thumbnailPath,
  uploadOutfitThumbnail,
  type OutfitDetails,
  type SavedOutfit,
} from "./outfit-store";
import {
  discardOutfitSave,
  flushOutfitQueue,
  overlayOutfits,
  parseOutfitSave,
  queueOutfitSave,
  resolveOutfitConflict,
  syncOutfits,
  type OutfitConflict,
  type OutfitSyncState,
} from "./outfit-sync";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;

export type OutfitSaveRequest = {
  outfitId: string;
  details: OutfitDetails;
  slots: OutfitSlot[];
  thumbnail: Blob | null;
  baseVersion: number | null;
};

export type OutfitSaveOutcome = {
  notice: "saved" | "savedWithoutThumbnail" | "savedOffline" | "savedConflict";
  // Server version after the save, when known; later saves start from it.
  version: number | null;
};

export class OutfitRejectedError extends Error {}

// Saved outfits come from the device cache with queued saves layered on top,
// so they can be browsed, composed and saved offline. Without the cache
// (e.g. no IndexedDB) they are loaded and saved directly.
export function useSavedOutfits({
  supabase,
  cache,
  userId,
}: {
  supabase: Supabase;
  cache: WardrobeCache | null;
  userId: string;
}) {
  const [outfits, setOutfits] = useState<SavedOutfit[] | null>(null);
  const [states, setStates] = useState<ReadonlyMap<string, OutfitSyncState>>(
    () => new Map(),
  );
  const [conflicts, setConflicts] = useState<OutfitConflict[]>([]);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  // Flushes run one at a time so a queued save is never sent twice at once.
  const lock = useRef<Promise<unknown>>(Promise.resolve());

  const exclusive = useCallback(<T>(task: () => Promise<T>) => {
    const run = lock.current.then(task);
    lock.current = run.catch(() => undefined);
    return run;
  }, []);

  const show = useCallback(async () => {
    if (!cache) return false;
    const [snapshot, pending] = await Promise.all([
      cache.readOutfits(),
      cache.pending(),
    ]);
    const view = overlayOutfits(userId, snapshot.outfits, pending);
    const synced = snapshot.sync !== null;
    if (mounted.current) {
      if (synced || view.outfits.length) setOutfits(view.outfits);
      setStates(view.states);
      setConflicts(view.conflicts);
    }
    return synced;
  }, [cache, userId]);

  useEffect(() => {
    mounted.current = true;
    void Promise.resolve()
      .then(show)
      .catch(() => undefined);
    return () => {
      mounted.current = false;
    };
  }, [show]);

  // Never throws: network failures keep the cached view, other failures are
  // shown only when nothing could be displayed.
  const sync = useCallback(async () => {
    try {
      if (!cache) {
        const loaded = await loadOutfits(supabase);
        if (mounted.current) {
          setOutfits(loaded);
          setFailed(false);
        }
        return;
      }
      await exclusive(async () => {
        await flushOutfitQueue(supabase, cache, userId);
        await syncOutfits(supabase, cache);
      });
      await show();
      if (mounted.current) setFailed(false);
    } catch (error) {
      const synced = await show().catch(() => false);
      if (mounted.current && !synced && (!cache || !isRetryable(error))) {
        setFailed(true);
      }
    }
  }, [cache, exclusive, show, supabase, userId]);

  const saveDirectly = useCallback(
    async (request: OutfitSaveRequest): Promise<OutfitSaveOutcome> => {
      let versionId: string | null = null;
      if (request.thumbnail) {
        try {
          const id = crypto.randomUUID();
          await uploadOutfitThumbnail(
            supabase,
            userId,
            request.outfitId,
            id,
            request.thumbnail,
          );
          versionId = id;
        } catch (error) {
          console.error("Outfit thumbnail failed", error);
        }
      }
      await saveOutfit(
        supabase,
        request.outfitId,
        request.details,
        request.slots,
        versionId,
      );
      void sync();
      return {
        notice: versionId ? "saved" : "savedWithoutThumbnail",
        version: null,
      };
    },
    [supabase, sync, userId],
  );

  // Every save goes through the device queue, so an interrupted save is kept
  // and retried with the same outfit id and thumbnail version. Online, the
  // queue is sent right away and a refusal is reported to the caller.
  const save = useCallback(
    async (
      request: OutfitSaveRequest,
      online: boolean,
    ): Promise<OutfitSaveOutcome> => {
      if (!cache) {
        if (!online) throw new WardrobeNetworkError();
        return saveDirectly(request);
      }
      const versionId = request.thumbnail ? crypto.randomUUID() : null;
      if (request.thumbnail && versionId) {
        await cache
          .writeImage(
            thumbnailPath(userId, request.outfitId, versionId),
            request.thumbnail,
          )
          .catch(() => undefined);
      }
      await queueOutfitSave(cache, {
        outfitId: request.outfitId,
        details: request.details,
        slots: request.slots,
        thumbnail: request.thumbnail,
        thumbnailVersionId: versionId,
        baseVersion: request.baseVersion,
        savedAt: new Date().toISOString(),
      });
      let version: number | null = null;
      if (online) {
        try {
          const flushed = await exclusive(() =>
            flushOutfitQueue(supabase, cache, userId),
          );
          version = flushed.versions.get(request.outfitId) ?? null;
        } catch {
          // Stays queued and is sent with the next sync.
        }
      }
      const queued = (await cache.pending())
        .map(parseOutfitSave)
        .find((payload) => payload?.outfitId === request.outfitId);
      await show().catch(() => undefined);
      if (!queued) {
        if (version === null) {
          const row = await fetchOutfitRow(supabase, request.outfitId).catch(
            () => null,
          );
          version = typeof row?.version === "number" ? row.version : null;
        }
        return {
          notice: versionId ? "saved" : "savedWithoutThumbnail",
          version,
        };
      }
      if (queued.rejected) {
        // The creator keeps the outfit, so the refused save is not kept twice.
        await discardOutfitSave(cache, request.outfitId);
        await show().catch(() => undefined);
        throw new OutfitRejectedError();
      }
      return {
        notice:
          queued.conflictVersion === undefined
            ? "savedOffline"
            : "savedConflict",
        version: null,
      };
    },
    [cache, exclusive, saveDirectly, show, supabase, userId],
  );

  const resolve = useCallback(
    async (outfitId: string, keep: "local" | "remote", online: boolean) => {
      if (!cache) return;
      await resolveOutfitConflict(cache, outfitId, keep);
      await show();
      if (keep === "local" && online) await sync();
    },
    [cache, show, sync],
  );

  const discard = useCallback(
    async (outfitId: string) => {
      if (!cache) return;
      await discardOutfitSave(cache, outfitId);
      await show();
    },
    [cache, show],
  );

  return {
    outfits,
    states,
    conflicts,
    failed,
    sync,
    save,
    resolve,
    discard,
  };
}
