import type { QueuedMutation } from "@/lib/cache/user-cache";
import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { incrementalSince, needsReconciliation } from "@/lib/sync/contract";
import { isRetryable } from "@/features/wardrobe/wardrobe-store";
import type {
  FlushResult,
  WardrobeCache,
} from "@/features/wardrobe/wardrobe-sync";
import type { OutfitSlot } from "./outfit-builder";
import {
  byRecent,
  fetchOutfitRow,
  fetchOutfitRows,
  fetchOutfitRowsSince,
  parseOutfit,
  saveOutfit,
  thumbnailPath,
  uploadOutfitThumbnail,
  type OutfitDetails,
  type SavedOutfit,
} from "./outfit-store";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;
type Row = Record<string, unknown>;

export const outfitSaveKind = "outfits.save";

export type OutfitSavePayload = {
  outfitId: string;
  details: OutfitDetails;
  slots: OutfitSlot[];
  // The thumbnail travels with the save so it survives the image cache
  // evicting it; it is uploaded before the outfit that refers to it.
  thumbnailVersionId: string | null;
  thumbnail: Blob | null;
  // Server version the edit started from; null for a new outfit.
  baseVersion: number | null;
  savedAt: string;
  // Set when the server changed the outfit after the save was queued.
  conflictVersion?: number;
  // Set when the server refused the save; it waits for a fix or discard.
  rejected?: true;
};

export type OutfitSyncState = "pending" | "conflict" | "rejected";

export type OutfitConflict = {
  outfitId: string;
  local: SavedOutfit;
  remote: SavedOutfit;
};

function mutationId(outfitId: string) {
  return `outfit:${outfitId}`;
}

export function parseOutfitSave(mutation: QueuedMutation) {
  if (mutation.kind !== outfitSaveKind) return null;
  const value = mutation.payload as Partial<OutfitSavePayload> | null;
  return value &&
    typeof value.outfitId === "string" &&
    value.details &&
    Array.isArray(value.slots) &&
    (value.baseVersion === null || typeof value.baseVersion === "number")
    ? (value as OutfitSavePayload)
    : null;
}

function pendingOutfit(
  userId: string,
  payload: OutfitSavePayload,
  remote: SavedOutfit | null,
): SavedOutfit {
  return {
    id: payload.outfitId,
    name: payload.details.name.trim() || null,
    occasions: payload.details.occasions,
    seasons: payload.details.seasons,
    isFavorite: payload.details.isFavorite,
    updatedAt: payload.savedAt,
    version: payload.baseVersion,
    thumbnail: payload.thumbnailVersionId
      ? thumbnailPath(userId, payload.outfitId, payload.thumbnailVersionId)
      : (remote?.thumbnail ?? null),
    slots: payload.slots,
  };
}

// The cache keeps server rows only; queued saves are layered on top so the
// server version stays available for conflict checks.
export function overlayOutfits(
  userId: string,
  rows: readonly Row[],
  mutations: readonly QueuedMutation[],
) {
  const remote = new Map<string, SavedOutfit>();
  for (const row of rows) {
    const outfit = row.deleted_at ? null : parseOutfit(row);
    if (outfit) remote.set(outfit.id, outfit);
  }
  const states = new Map<string, OutfitSyncState>();
  const conflicts: OutfitConflict[] = [];
  const outfits = new Map(remote);
  for (const mutation of mutations) {
    const payload = parseOutfitSave(mutation);
    if (!payload) continue;
    const server = remote.get(payload.outfitId) ?? null;
    const local = pendingOutfit(userId, payload, server);
    outfits.set(local.id, local);
    if (payload.rejected) {
      states.set(local.id, "rejected");
    } else if (payload.conflictVersion !== undefined && server) {
      states.set(local.id, "conflict");
      conflicts.push({ outfitId: local.id, local, remote: server });
    } else {
      states.set(local.id, "pending");
    }
  }
  return {
    outfits: [...outfits.values()].sort(byRecent),
    states,
    conflicts,
  };
}

function slotKey(slot: {
  itemId: string | null;
  zone: string;
  layerIndex: number;
  position?: number;
  transform?: Record<string, number>;
}) {
  const transform = Object.entries(slot.transform ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return JSON.stringify([
    slot.itemId,
    slot.zone,
    slot.layerIndex,
    slot.position ?? 0,
    transform,
  ]);
}

function sameSet(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((value) => b.includes(value));
}

// Detects a save whose request reached the server but whose response was lost.
export function saveApplied(row: Row, payload: OutfitSavePayload) {
  const remote = parseOutfit(row);
  if (!remote || row.deleted_at) return false;
  return (
    remote.name === (payload.details.name.trim() || null) &&
    remote.isFavorite === payload.details.isFavorite &&
    sameSet(remote.occasions, payload.details.occasions) &&
    sameSet(remote.seasons, payload.details.seasons) &&
    sameSet(remote.slots.map(slotKey), payload.slots.map(slotKey))
  );
}

// A later save of the same outfit replaces the queued one but keeps the
// version it started from, so changes made elsewhere are still detected.
export function queueOutfitSave(
  cache: WardrobeCache,
  payload: OutfitSavePayload,
) {
  return cache.enqueue(outfitSaveKind, payload, {
    id: mutationId(payload.outfitId),
    merge(previous) {
      const queued = parseOutfitSave(previous);
      if (!queued || queued.rejected) return payload;
      return {
        ...payload,
        baseVersion: queued.baseVersion,
        ...(queued.conflictVersion === undefined
          ? {}
          : { conflictVersion: queued.conflictVersion }),
      } satisfies OutfitSavePayload;
    },
  });
}

async function findQueued(cache: WardrobeCache, outfitId: string) {
  const mutation = (await cache.pending()).find(
    (candidate) => parseOutfitSave(candidate)?.outfitId === outfitId,
  );
  const payload = mutation && parseOutfitSave(mutation);
  return mutation && payload ? { mutation, payload } : null;
}

export async function resolveOutfitConflict(
  cache: WardrobeCache,
  outfitId: string,
  keep: "local" | "remote",
) {
  const queued = await findQueued(cache, outfitId);
  if (!queued || queued.payload.conflictVersion === undefined) return;
  if (keep === "remote") {
    await cache.acknowledge(queued.mutation.id);
    return;
  }
  const { conflictVersion, ...payload } = queued.payload;
  await cache.enqueue(
    outfitSaveKind,
    { ...payload, baseVersion: conflictVersion } satisfies OutfitSavePayload,
    { id: queued.mutation.id },
  );
}

export async function discardOutfitSave(
  cache: WardrobeCache,
  outfitId: string,
) {
  const queued = await findQueued(cache, outfitId);
  if (queued) await cache.acknowledge(queued.mutation.id);
}

// Tombstones are never purged yet, so only the daily interval forces a full
// reconciliation.
const tombstoneRetentionMs = Number.MAX_SAFE_INTEGER;

export async function syncOutfits(supabase: Supabase, cache: WardrobeCache) {
  const { sync } = await cache.readOutfits();
  const now = new Date().toISOString();
  if (
    !sync?.cursor ||
    needsReconciliation({
      now,
      lastReconciledAt: sync.reconciledAt,
      lastSyncedAt: sync.syncedAt,
      tombstoneRetentionMs,
    })
  ) {
    const rows = await fetchOutfitRows(supabase);
    const cursor = rows.reduce<string | null>(
      (latest, row) =>
        typeof row.updated_at === "string" &&
        (!latest || row.updated_at > latest)
          ? row.updated_at
          : latest,
      null,
    );
    await cache.writeOutfits({
      outfits: rows,
      replace: true,
      sync: { cursor, reconciledAt: now, syncedAt: now },
    });
    return;
  }
  const changed = await fetchOutfitRowsSince(
    supabase,
    incrementalSince(sync.cursor),
  );
  await cache.writeOutfits({
    outfits: changed.rows,
    sync: {
      cursor:
        changed.cursor && changed.cursor > sync.cursor
          ? changed.cursor
          : sync.cursor,
      syncedAt: now,
    },
  });
}

// Sends queued saves in order. The thumbnail is uploaded first under its own
// version, then the outfit that refers to it; both steps are idempotent, so a
// retry never duplicates the outfit. Network failures stop the pass and keep
// the save queued; refusals stay queued as rejected until fixed or discarded.
export async function flushOutfitQueue(
  supabase: Supabase,
  cache: WardrobeCache,
  userId: string,
): Promise<FlushResult & { versions: Map<string, number> }> {
  const result = {
    applied: 0,
    rejected: 0,
    retry: false,
    versions: new Map<string, number>(),
  };
  for (const mutation of await cache.pending()) {
    const payload = parseOutfitSave(mutation);
    if (!payload || payload.rejected || payload.conflictVersion !== undefined)
      continue;
    try {
      if (payload.baseVersion !== null) {
        const remote = await fetchOutfitRow(supabase, payload.outfitId);
        if (remote) await cache.writeOutfits({ outfits: [remote] });
        if (!remote || remote.deleted_at) {
          throw new Error("The outfit is no longer available.");
        }
        if (remote.version !== payload.baseVersion) {
          if (saveApplied(remote, payload)) {
            await cache.acknowledge(mutation.id);
            result.applied++;
          } else {
            await cache.enqueue(
              outfitSaveKind,
              {
                ...payload,
                conflictVersion: remote.version as number,
              } satisfies OutfitSavePayload,
              { id: mutation.id },
            );
          }
          continue;
        }
      }
      let versionId = payload.thumbnailVersionId;
      if (payload.thumbnail && versionId) {
        try {
          await uploadOutfitThumbnail(
            supabase,
            userId,
            payload.outfitId,
            versionId,
            payload.thumbnail,
          );
          void cache
            .writeImage(
              thumbnailPath(userId, payload.outfitId, versionId),
              payload.thumbnail,
            )
            .catch(() => undefined);
        } catch (error) {
          if (isRetryable(error)) throw error;
          // The list falls back to the item photos without a thumbnail.
          versionId = null;
        }
      }
      await saveOutfit(
        supabase,
        payload.outfitId,
        payload.details,
        payload.slots,
        versionId,
      );
    } catch (error) {
      if (isRetryable(error)) {
        result.retry = true;
        break;
      }
      await cache.enqueue(
        outfitSaveKind,
        { ...payload, rejected: true } satisfies OutfitSavePayload,
        { id: mutation.id },
      );
      result.rejected++;
      continue;
    }
    await cache.acknowledge(mutation.id);
    result.applied++;
    try {
      const saved = await fetchOutfitRow(supabase, payload.outfitId);
      if (saved) {
        await cache.writeOutfits({ outfits: [saved] });
        if (typeof saved.version === "number") {
          result.versions.set(payload.outfitId, saved.version);
        }
      }
    } catch {
      // The next sync brings the saved outfit into the cache.
    }
  }
  return result;
}
