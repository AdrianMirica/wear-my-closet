import type { openUserCache, QueuedMutation } from "@/lib/cache/user-cache";
import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { incrementalSince, needsReconciliation } from "@/lib/sync/contract";
import { parseItemRow, type WardrobeItem } from "./item-draft";
import {
  downloadImage,
  fetchCategoryRows,
  fetchItemRow,
  fetchItemRows,
  fetchItemRowsSince,
  isRetryable,
  updateItemRow,
  WardrobeConflictError,
} from "./wardrobe-store";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;
type Row = Record<string, unknown>;
export type WardrobeCache = Awaited<ReturnType<typeof openUserCache>>;

export const itemUpdateKind = "wardrobe.item.update";

export type ItemUpdatePayload = {
  itemId: string;
  baseVersion: number;
  changes: Row;
  // Set when the server changed the item after the edit was queued; the edit
  // waits until the user picks a version.
  conflictVersion?: number;
};

export type WardrobeConflict = {
  itemId: string;
  local: WardrobeItem;
  remote: WardrobeItem;
};

// Tombstones are never purged yet, so only the daily interval forces a full
// reconciliation.
const tombstoneRetentionMs = Number.MAX_SAFE_INTEGER;

export function parsePayload(mutation: QueuedMutation) {
  if (mutation.kind !== itemUpdateKind) return null;
  const value = mutation.payload as Partial<ItemUpdatePayload> | null;
  return value &&
    typeof value.itemId === "string" &&
    typeof value.baseVersion === "number" &&
    value.changes &&
    typeof value.changes === "object"
    ? (value as ItemUpdatePayload)
    : null;
}

function byNewest(a: WardrobeItem, b: WardrobeItem) {
  return (
    b.createdAt.localeCompare(a.createdAt) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

// The cache keeps server rows only; queued edits are layered on top so the
// server version stays available for conflict checks.
export function overlayPending(
  rows: readonly Row[],
  mutations: readonly QueuedMutation[],
) {
  const pending = new Map<string, ItemUpdatePayload>();
  for (const mutation of mutations) {
    const payload = parsePayload(mutation);
    if (payload) pending.set(payload.itemId, payload);
  }
  const items: WardrobeItem[] = [];
  const conflicts: WardrobeConflict[] = [];
  for (const row of rows) {
    const remote = parseItemRow(row);
    if (!remote) continue;
    const payload = pending.get(remote.id);
    const local = payload ? parseItemRow({ ...row, ...payload.changes }) : null;
    items.push(local ?? remote);
    if (local && payload?.conflictVersion !== undefined) {
      conflicts.push({ itemId: remote.id, local, remote });
    }
  }
  return {
    items: items.sort(byNewest),
    pendingIds: new Set(pending.keys()),
    conflicts,
  };
}

function sameValue(key: string, expected: unknown, actual: unknown) {
  if (expected === actual) return true;
  if (expected === null || actual === null) return false;
  if (key.endsWith("_at") && typeof expected === "string") {
    return Date.parse(expected) === Date.parse(String(actual));
  }
  if (typeof expected === "number" || typeof actual === "number") {
    return Number(expected) === Number(actual);
  }
  return JSON.stringify(expected) === JSON.stringify(actual);
}

// Detects an edit whose request reached the server but whose response was lost.
export function changesApplied(row: Row, changes: Row) {
  return Object.entries(changes).every(([key, value]) =>
    sameValue(key, value, row[key]),
  );
}

export function queueItemUpdate(
  cache: WardrobeCache,
  item: WardrobeItem,
  changes: Row,
) {
  return cache.enqueue(
    itemUpdateKind,
    {
      itemId: item.id,
      baseVersion: item.version,
      changes,
    } satisfies ItemUpdatePayload,
    {
      id: item.id,
      merge(previous) {
        const payload = parsePayload(previous);
        return payload
          ? { ...payload, changes: { ...payload.changes, ...changes } }
          : { itemId: item.id, baseVersion: item.version, changes };
      },
    },
  );
}

export async function resolveConflict(
  cache: WardrobeCache,
  conflict: WardrobeConflict,
  keep: "local" | "remote",
) {
  const pending = (await cache.pending()).find(
    (mutation) => parsePayload(mutation)?.itemId === conflict.itemId,
  );
  const payload = pending && parsePayload(pending);
  if (!pending || !payload) return;
  if (keep === "remote") {
    await cache.acknowledge(pending.id);
    return;
  }
  await cache.enqueue(
    itemUpdateKind,
    {
      itemId: payload.itemId,
      baseVersion: conflict.remote.version,
      changes: payload.changes,
    } satisfies ItemUpdatePayload,
    { id: pending.id },
  );
}

export async function syncWardrobe(supabase: Supabase, cache: WardrobeCache) {
  const { sync } = await cache.readWardrobe();
  const now = new Date().toISOString();
  const categories = await fetchCategoryRows(supabase);
  const full =
    !sync?.cursor ||
    needsReconciliation({
      now,
      lastReconciledAt: sync.reconciledAt,
      lastSyncedAt: sync.syncedAt,
      tombstoneRetentionMs,
    });
  if (full) {
    const rows = await fetchItemRows(supabase);
    const cursor = rows.reduce<string | null>(
      (latest, row) =>
        typeof row.updated_at === "string" &&
        (!latest || row.updated_at > latest)
          ? row.updated_at
          : latest,
      null,
    );
    await cache.writeWardrobe({
      items: rows,
      replaceItems: true,
      categories,
      sync: { cursor, reconciledAt: now, syncedAt: now },
    });
    return;
  }
  const changed = await fetchItemRowsSince(
    supabase,
    incrementalSince(sync.cursor as string),
  );
  await cache.writeWardrobe({
    items: changed.rows,
    categories,
    sync: {
      cursor:
        changed.cursor && changed.cursor > (sync.cursor as string)
          ? changed.cursor
          : sync.cursor,
      syncedAt: now,
    },
  });
}

export type FlushResult = {
  applied: number;
  rejected: number;
  retry: boolean;
};

// Sends queued edits in order. Network failures stop the pass so edits stay
// queued; definitive refusals restore the server row and drop the edit.
export async function flushQueue(
  supabase: Supabase,
  cache: WardrobeCache,
): Promise<FlushResult> {
  const result: FlushResult = { applied: 0, rejected: 0, retry: false };
  for (const mutation of await cache.pending()) {
    const payload = parsePayload(mutation);
    if (!payload || payload.conflictVersion !== undefined) continue;
    try {
      const row = await updateItemRow(
        supabase,
        payload.itemId,
        payload.baseVersion,
        payload.changes,
      );
      await cache.writeWardrobe({ items: [row] });
      await cache.acknowledge(mutation.id);
      result.applied++;
      continue;
    } catch (error) {
      if (isRetryable(error)) {
        result.retry = true;
        break;
      }
      let remote: Row | null;
      try {
        remote = await fetchItemRow(supabase, payload.itemId);
      } catch (fetchError) {
        if (isRetryable(fetchError)) {
          result.retry = true;
          break;
        }
        remote = null;
      }
      if (remote) await cache.writeWardrobe({ items: [remote] });
      if (
        error instanceof WardrobeConflictError &&
        remote &&
        !remote.deleted_at &&
        typeof remote.version === "number"
      ) {
        if (changesApplied(remote, payload.changes)) {
          await cache.acknowledge(mutation.id);
          result.applied++;
        } else {
          await cache.enqueue(
            itemUpdateKind,
            { ...payload, conflictVersion: remote.version },
            { id: mutation.id },
          );
        }
        continue;
      }
      await cache.acknowledge(mutation.id);
      result.rejected++;
    }
  }
  return result;
}

// Thumbnails are saved ahead of time so the whole list can be browsed offline;
// full-size photos are cached as they are opened.
export async function prefetchThumbnails(
  supabase: Supabase,
  cache: WardrobeCache,
  paths: readonly string[],
) {
  const stored = await cache.hasImages(paths);
  const missing = paths.filter((_, index) => !stored[index]);
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < missing.length && navigator.onLine !== false) {
        const path = missing[next++];
        try {
          await cache.writeImage(path, await downloadImage(supabase, path));
        } catch {
          // Shown as missing until a later sync succeeds.
        }
      }
    }),
  );
}
