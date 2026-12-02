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

  constructor() {
    super("wear-my-closet-user-cache");
    this.version(1).stores({
      clients: "userId",
      mutations: "[userId+id], userId",
    });
    this.version(2).stores({
      controls: "userId",
    });
  }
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
    async enqueue(kind: string, payload: unknown) {
      assertOpen();
      if (!kind.trim()) throw new Error("A mutation kind is required.");
      const mutation: QueuedMutation = {
        userId,
        id: crypto.randomUUID(),
        kind,
        payload,
        createdAt: Date.now(),
      };
      await db.transaction("rw", db.controls, db.mutations, async () => {
        await ensureCurrent();
        await db.mutations.add(mutation);
      });
      return mutation;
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
          db.controls,
          db.clients,
          db.mutations,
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
