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

  constructor() {
    super("wear-my-closet-user-cache");
    this.version(1).stores({
      clients: "userId",
      mutations: "[userId+id], userId",
    });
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
  const persister: Persister = {
    persistClient: async (client) => {
      await db.clients.put({ userId, client });
    },
    restoreClient: async () => (await db.clients.get(userId))?.client,
    removeClient: async () => {
      await db.clients.delete(userId);
    },
  };

  try {
    const saved = await persister.restoreClient();
    if (saved) {
      hydrate(queryClient, saved.clientState);
    }
  } catch (error) {
    db.close();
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
      await db.mutations.add(mutation);
      return mutation;
    },
    async pending() {
      assertOpen();
      return db.mutations.where("userId").equals(userId).sortBy("createdAt");
    },
    async acknowledge(id: string) {
      assertOpen();
      const deleted = await db.mutations
        .where("[userId+id]")
        .equals([userId, id])
        .delete();
      if (deleted !== 1) throw new Error("The queued mutation was not found.");
    },
    async clear(options: { discardPending: boolean }) {
      assertOpen();
      clearing = true;
      unsubscribe();
      try {
        await flush();
        await db.transaction("rw", db.clients, db.mutations, async () => {
          const pending = db.mutations.where("userId").equals(userId);
          if (!options.discardPending && (await pending.count()) > 0) {
            throw new Error(
              "Pending mutations must be preserved or explicitly discarded.",
            );
          }
          await pending.delete();
          await db.clients.delete(userId);
        });
      } catch (error) {
        clearing = false;
        unsubscribe = queryClient.getQueryCache().subscribe(persist);
        throw error;
      }
      closed = true;
      queryClient.clear();
      db.close();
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
      queryClient.clear();
      db.close();
    },
  };
}
