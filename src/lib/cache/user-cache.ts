import {
  dehydrate,
  hydrate,
  QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  PersistedClient,
  Persister,
} from "@tanstack/react-query-persist-client";
import Dexie, { type Table } from "dexie";

type CachedClient = { userId: string; client: PersistedClient };
type CacheControl = { userId: string; generation: number; blocked: boolean };

export type CachedRow = {
  userId: string;
  id: string;
  row: Record<string, unknown>;
};

export type WardrobeSyncState = {
  userId: string;
  cursor: string | null;
  reconciledAt: string | null;
  syncedAt: string | null;
};

type CachedImage = {
  userId: string;
  path: string;
  blob: Blob;
  size: number;
  accessedAt: number;
};

export type OutfitSnapshot = {
  outfits: Record<string, unknown>[];
  sync: WardrobeSyncState | null;
};

export type WardrobeSnapshot = {
  items: Record<string, unknown>[];
  categories: Record<string, unknown>[];
  sync: WardrobeSyncState | null;
};

const imageCacheLimitBytes = 150 * 1024 * 1024;
const imageTouchIntervalMs = 60 * 60 * 1000;

export type QueuedMutation = {
  userId: string;
  id: string;
  kind: string;
  payload: unknown;
  createdAt: number;
};

class UserCacheDatabase extends Dexie {
  clients!: Table<CachedClient, string>;
  mutations!: Table<QueuedMutation, [string, string]>;
  controls!: Table<CacheControl, string>;
  wardrobeItems!: Table<CachedRow, [string, string]>;
  wardrobeCategories!: Table<CachedRow, [string, string]>;
  wardrobeSync!: Table<WardrobeSyncState, string>;
  wardrobeImages!: Table<CachedImage, [string, string]>;
  outfits!: Table<CachedRow, [string, string]>;
  outfitSync!: Table<WardrobeSyncState, string>;

  constructor() {
    super("wear-my-closet-user-cache");
    this.version(1).stores({
      clients: "userId",
      mutations: "[userId+id], userId",
    });
    this.version(2).stores({
      controls: "userId",
    });
    this.version(3).stores({
      wardrobeItems: "[userId+id], userId",
      wardrobeCategories: "[userId+id], userId",
      wardrobeSync: "userId",
      wardrobeImages: "[userId+path], userId, [userId+accessedAt]",
    });
    this.version(4).stores({
      outfits: "[userId+id], userId",
      outfitSync: "userId",
    });
  }
}

// A row only replaces the cached one when its version is not older, so a
// slow response cannot undo a newer write.
async function mergeRows(
  table: Table<CachedRow, [string, string]>,
  userId: string,
  rows: readonly Record<string, unknown>[],
  replace: boolean,
) {
  const entries = rows.flatMap((row) =>
    typeof row.id === "string" ? [{ userId, id: row.id, row }] : [],
  );
  if (replace) {
    await table.where("userId").equals(userId).delete();
    await table.bulkPut(entries);
    return;
  }
  const existing = await table.bulkGet(
    entries.map((entry) => [userId, entry.id] as [string, string]),
  );
  await table.bulkPut(
    entries.filter((entry, index) => {
      const current = existing[index]?.row.version;
      return (
        typeof current !== "number" ||
        typeof entry.row.version !== "number" ||
        entry.row.version >= current
      );
    }),
  );
}

async function mergeSync(
  table: Table<WardrobeSyncState, string>,
  userId: string,
  change: Partial<Omit<WardrobeSyncState, "userId">>,
) {
  const current = await table.get(userId);
  await table.put({
    userId,
    cursor: null,
    reconciledAt: null,
    syncedAt: null,
    ...current,
    ...change,
  });
}

export async function resumeUserCache(userId: string) {
  if (!userId.trim()) throw new Error("A user ID is required.");
  const db = new UserCacheDatabase();
  try {
    await db.transaction("rw", db.controls, async () => {
      const state = await db.controls.get(userId);
      if (state?.blocked) {
        await db.controls.put({ ...state, blocked: false });
      }
    });
  } finally {
    db.close();
  }
}

export async function isUserCacheBlocked(userId: string) {
  if (!userId.trim()) throw new Error("A user ID is required.");
  const db = new UserCacheDatabase();
  try {
    return (await db.controls.get(userId))?.blocked === true;
  } finally {
    db.close();
  }
}

export async function openUserCache(
  userId: string,
  onPersistenceError: (error: unknown) => void,
) {
  if (!userId.trim()) {
    throw new Error("A user ID is required to open a user cache.");
  }

  const db = new UserCacheDatabase();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  let generation = 0;
  let latestInvalidation = 0;
  const listener: { onInvalidation?: (value: number) => void } = {};
  const channel =
    typeof BroadcastChannel === "undefined"
      ? null
      : new BroadcastChannel("wear-my-closet-user-cache");
  if (channel) {
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const message = event.data;
      if (
        !message ||
        typeof message !== "object" ||
        !("userId" in message) ||
        !("generation" in message) ||
        message.userId !== userId ||
        typeof message.generation !== "number"
      ) {
        return;
      }
      latestInvalidation = Math.max(latestInvalidation, message.generation);
      listener.onInvalidation?.(message.generation);
    };
  }
  const ensureCurrent = async () => {
    const control = await db.controls.get(userId);
    if (!control || control.blocked || control.generation !== generation) {
      throw new Error("This user cache has been invalidated.");
    }
  };
  const persister: Persister = {
    persistClient: async (client) => {
      await db.transaction("rw", db.controls, db.clients, async () => {
        await ensureCurrent();
        await db.clients.put({ userId, client });
      });
    },
    restoreClient: async () =>
      db.transaction("r", db.controls, db.clients, async () => {
        await ensureCurrent();
        return (await db.clients.get(userId))?.client;
      }),
    removeClient: async () => {
      await db.transaction("rw", db.controls, db.clients, async () => {
        await ensureCurrent();
        await db.clients.delete(userId);
      });
    },
  };

  try {
    generation = await db.transaction("rw", db.controls, async () => {
      const state = await db.controls.get(userId);
      if (state?.blocked) throw new Error("This user cache is blocked.");
      if (state) return state.generation;
      await db.controls.put({ userId, generation: 0, blocked: false });
      return 0;
    });
    const saved = await persister.restoreClient();
    if (saved) {
      hydrate(queryClient, saved.clientState);
    }
  } catch (error) {
    db.close();
    channel?.close();
    throw error;
  }

  let closed = false;
  let clearing = false;
  let pendingWrites = Promise.resolve();
  let writeFailed = false;
  let writeError: unknown;
  const assertOpen = () => {
    if (closed || clearing) throw new Error("This user cache is not open.");
  };
  const persist = () => {
    const client: PersistedClient = {
      timestamp: Date.now(),
      buster: "",
      clientState: dehydrate(queryClient),
    };
    pendingWrites = pendingWrites.then(async () => {
      try {
        await persister.persistClient(client);
        writeFailed = false;
        writeError = undefined;
      } catch (error) {
        writeFailed = true;
        writeError = error;
        try {
          onPersistenceError(error);
        } catch (handlerError) {
          console.error(
            "Cache persistence error handler failed.",
            handlerError,
          );
        }
      }
    });
  };
  let unsubscribe = queryClient.getQueryCache().subscribe(persist);
  listener.onInvalidation = (value) => {
    if (value > generation && !closed) {
      closed = true;
      unsubscribe();
      queryClient.clear();
      db.close();
      channel?.close();
      try {
        onPersistenceError(new Error("This user cache has been invalidated."));
      } catch (error) {
        console.error("Cache persistence error handler failed.", error);
      }
    }
  };
  if (latestInvalidation > generation) {
    listener.onInvalidation(latestInvalidation);
    throw new Error("This user cache has been invalidated.");
  }

  const flush = async () => {
    if (writeFailed) persist();
    await pendingWrites;
    if (writeFailed) throw writeError;
  };

  return {
    queryClient,
    async flush() {
      assertOpen();
      await flush();
    },
    async invalidate(queryKey: QueryKey) {
      assertOpen();
      await queryClient.invalidateQueries({ queryKey });
      await flush();
    },
    // With an id, a pending mutation for the same key is replaced; `merge`
    // combines it with the previous payload so edits coalesce per record.
    async enqueue(
      kind: string,
      payload: unknown,
      options: {
        id?: string;
        merge?: (previous: QueuedMutation) => unknown;
      } = {},
    ) {
      assertOpen();
      if (!kind.trim()) throw new Error("A mutation kind is required.");
      return db.transaction("rw", db.controls, db.mutations, async () => {
        await ensureCurrent();
        const previous = options.id
          ? await db.mutations.get([userId, options.id])
          : undefined;
        const mutation: QueuedMutation = {
          userId,
          id: options.id ?? crypto.randomUUID(),
          kind,
          payload:
            previous && previous.kind === kind && options.merge
              ? options.merge(previous)
              : payload,
          createdAt: previous?.createdAt ?? Date.now(),
        };
        await db.mutations.put(mutation);
        return mutation;
      });
    },
    async readWardrobe(): Promise<WardrobeSnapshot> {
      assertOpen();
      return db.transaction(
        "r",
        [db.controls, db.wardrobeItems, db.wardrobeCategories, db.wardrobeSync],
        async () => {
          await ensureCurrent();
          const [items, categories, sync] = await Promise.all([
            db.wardrobeItems.where("userId").equals(userId).toArray(),
            db.wardrobeCategories.where("userId").equals(userId).toArray(),
            db.wardrobeSync.get(userId),
          ]);
          return {
            items: items.map((entry) => entry.row),
            categories: categories.map((entry) => entry.row),
            sync: sync ?? null,
          };
        },
      );
    },
    // `replace` swaps the whole cached set; otherwise rows are merged and a row
    // only replaces the cached one when its version is not older.
    async writeWardrobe(change: {
      items?: Record<string, unknown>[];
      replaceItems?: boolean;
      categories?: Record<string, unknown>[];
      sync?: Partial<Omit<WardrobeSyncState, "userId">>;
    }) {
      assertOpen();
      await db.transaction(
        "rw",
        [db.controls, db.wardrobeItems, db.wardrobeCategories, db.wardrobeSync],
        async () => {
          await ensureCurrent();
          if (change.items) {
            await mergeRows(
              db.wardrobeItems,
              userId,
              change.items,
              change.replaceItems === true,
            );
          }
          if (change.categories) {
            await db.wardrobeCategories.where("userId").equals(userId).delete();
            await db.wardrobeCategories.bulkPut(
              change.categories.flatMap((row) =>
                typeof row.id === "string" ? [{ userId, id: row.id, row }] : [],
              ),
            );
          }
          if (change.sync) {
            await mergeSync(db.wardrobeSync, userId, change.sync);
          }
        },
      );
    },
    async readOutfits(): Promise<OutfitSnapshot> {
      assertOpen();
      return db.transaction(
        "r",
        [db.controls, db.outfits, db.outfitSync],
        async () => {
          await ensureCurrent();
          const [outfits, sync] = await Promise.all([
            db.outfits.where("userId").equals(userId).toArray(),
            db.outfitSync.get(userId),
          ]);
          return {
            outfits: outfits.map((entry) => entry.row),
            sync: sync ?? null,
          };
        },
      );
    },
    async writeOutfits(change: {
      outfits?: Record<string, unknown>[];
      replace?: boolean;
      sync?: Partial<Omit<WardrobeSyncState, "userId">>;
    }) {
      assertOpen();
      await db.transaction(
        "rw",
        [db.controls, db.outfits, db.outfitSync],
        async () => {
          await ensureCurrent();
          if (change.outfits) {
            await mergeRows(
              db.outfits,
              userId,
              change.outfits,
              change.replace === true,
            );
          }
          if (change.sync) {
            await mergeSync(db.outfitSync, userId, change.sync);
          }
        },
      );
    },
    async readImage(path: string) {
      assertOpen();
      const entry = await db.transaction(
        "r",
        db.controls,
        db.wardrobeImages,
        async () => {
          await ensureCurrent();
          return db.wardrobeImages.get([userId, path]);
        },
      );
      if (entry && Date.now() - entry.accessedAt > imageTouchIntervalMs) {
        void db
          .transaction("rw", db.controls, db.wardrobeImages, async () => {
            await ensureCurrent();
            await db.wardrobeImages.update([userId, path], {
              accessedAt: Date.now(),
            });
          })
          .catch(() => undefined);
      }
      return entry?.blob ?? null;
    },
    // Least recently used images are evicted once the per-user budget is hit.
    async writeImage(path: string, blob: Blob) {
      assertOpen();
      await db.transaction("rw", db.controls, db.wardrobeImages, async () => {
        await ensureCurrent();
        await db.wardrobeImages.put({
          userId,
          path,
          blob,
          size: blob.size,
          accessedAt: Date.now(),
        });
        let total = 0;
        const stale: [string, string][] = [];
        await db.wardrobeImages
          .where("[userId+accessedAt]")
          .between([userId, Dexie.minKey], [userId, Dexie.maxKey])
          .reverse()
          .each((image) => {
            total += image.size;
            if (total > imageCacheLimitBytes) stale.push([userId, image.path]);
          });
        if (stale.length) await db.wardrobeImages.bulkDelete(stale);
      });
    },
    async hasImages(paths: readonly string[]) {
      assertOpen();
      const entries = await db.transaction(
        "r",
        db.controls,
        db.wardrobeImages,
        async () => {
          await ensureCurrent();
          return db.wardrobeImages.bulkGet(
            paths.map((path) => [userId, path] as [string, string]),
          );
        },
      );
      return entries.map(Boolean);
    },
    async pending() {
      assertOpen();
      return db.transaction("r", db.controls, db.mutations, async () => {
        await ensureCurrent();
        return db.mutations.where("userId").equals(userId).sortBy("createdAt");
      });
    },
    async acknowledge(id: string) {
      assertOpen();
      const deleted = await db.transaction(
        "rw",
        db.controls,
        db.mutations,
        async () => {
          await ensureCurrent();
          return db.mutations
            .where("[userId+id]")
            .equals([userId, id])
            .delete();
        },
      );
      if (deleted !== 1) throw new Error("The queued mutation was not found.");
    },
    async clear(options: {
      discardPending: boolean;
      blockNewAccess?: boolean;
    }) {
      assertOpen();
      if (options.blockNewAccess && !channel) {
        throw new Error("Cross-tab cache coordination is unavailable.");
      }
      clearing = true;
      unsubscribe();
      try {
        await flush();
        await db.transaction(
          "rw",
          [
            db.controls,
            db.clients,
            db.mutations,
            db.wardrobeItems,
            db.wardrobeCategories,
            db.wardrobeSync,
            db.wardrobeImages,
            db.outfits,
            db.outfitSync,
          ],
          async () => {
            await ensureCurrent();
            const pending = db.mutations.where("userId").equals(userId);
            if (!options.discardPending && (await pending.count()) > 0) {
              throw new Error(
                "Pending mutations must be preserved or explicitly discarded.",
              );
            }
            await pending.delete();
            await db.clients.delete(userId);
            await db.wardrobeItems.where("userId").equals(userId).delete();
            await db.wardrobeCategories.where("userId").equals(userId).delete();
            await db.wardrobeSync.delete(userId);
            await db.wardrobeImages.where("userId").equals(userId).delete();
            await db.outfits.where("userId").equals(userId).delete();
            await db.outfitSync.delete(userId);
            await db.controls.put({
              userId,
              generation: generation + 1,
              blocked: options.blockNewAccess === true,
            });
          },
        );
      } catch (error) {
        clearing = false;
        unsubscribe = queryClient.getQueryCache().subscribe(persist);
        throw error;
      }
      closed = true;
      try {
        channel?.postMessage({ userId, generation: generation + 1 });
      } finally {
        channel?.close();
        queryClient.clear();
        db.close();
      }
    },
    async close() {
      assertOpen();
      clearing = true;
      unsubscribe();
      try {
        await flush();
      } catch (error) {
        clearing = false;
        unsubscribe = queryClient.getQueryCache().subscribe(persist);
        throw error;
      }
      closed = true;
      channel?.close();
      queryClient.clear();
      db.close();
    },
  };
}
