import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { openUserCache } from "../../src/lib/cache/user-cache";

describe("user cache", () => {
  it("persists and restores queries independently for each user", async () => {
    const reportError = vi.fn();
    const alice = await openUserCache("test-alice", reportError);
    const bob = await openUserCache("test-bob", reportError);

    alice.queryClient.setQueryData(["items"], ["alice item"]);
    bob.queryClient.setQueryData(["items"], ["bob item"]);
    await Promise.all([alice.flush(), bob.flush()]);
    await Promise.all([alice.close(), bob.close()]);

    const restoredAlice = await openUserCache("test-alice", reportError);
    const restoredBob = await openUserCache("test-bob", reportError);
    expect(restoredAlice.queryClient.getQueryData(["items"])).toEqual([
      "alice item",
    ]);
    expect(restoredBob.queryClient.getQueryData(["items"])).toEqual([
      "bob item",
    ]);

    await restoredAlice.invalidate(["items"]);
    expect(
      restoredAlice.queryClient.getQueryState(["items"])?.isInvalidated,
    ).toBe(true);
    await restoredAlice.close();
    const invalidatedAlice = await openUserCache("test-alice", reportError);
    expect(
      invalidatedAlice.queryClient.getQueryState(["items"])?.isInvalidated,
    ).toBe(true);
    await invalidatedAlice.clear({ discardPending: false });
    await restoredBob.close();

    const cleanAlice = await openUserCache("test-alice", reportError);
    const unaffectedBob = await openUserCache("test-bob", reportError);
    expect(cleanAlice.queryClient.getQueryData(["items"])).toBeUndefined();
    expect(unaffectedBob.queryClient.getQueryData(["items"])).toEqual([
      "bob item",
    ]);
    await cleanAlice.clear({ discardPending: false });
    await unaffectedBob.clear({ discardPending: false });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("keeps queued changes across reopening and requires explicit discard", async () => {
    const reportError = vi.fn();
    const alice = await openUserCache("queue-alice", reportError);
    const bob = await openUserCache("queue-bob", reportError);
    const aliceMutation = await alice.enqueue("favorite", { itemId: "a" });
    const bobMutation = await bob.enqueue("favorite", { itemId: "b" });
    await expect(alice.clear({ discardPending: false })).rejects.toThrow(
      "Pending mutations",
    );
    await alice.close();

    const reopened = await openUserCache("queue-alice", reportError);
    expect(await reopened.pending()).toEqual([aliceMutation]);
    await expect(reopened.acknowledge(bobMutation.id)).rejects.toThrow(
      "not found",
    );
    await reopened.clear({ discardPending: true });
    expect(await bob.pending()).toEqual([bobMutation]);
    await bob.acknowledge(bobMutation.id);
    await bob.clear({ discardPending: false });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("rejects a missing user namespace", async () => {
    await expect(openUserCache(" ", vi.fn())).rejects.toThrow("user ID");
  });

  it("reports failed persistence instead of treating it as saved", async () => {
    const reportError = vi.fn();
    const cache = await openUserCache("failed-write", reportError);
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(() => {
        throw new DOMException("Storage full", "QuotaExceededError");
      });

    try {
      cache.queryClient.setQueryData(["items"], ["unsaved"]);
      await expect(cache.flush()).rejects.toThrow();
      expect(reportError).toHaveBeenCalled();
      await expect(cache.close()).rejects.toThrow();
      expect(cache.queryClient.getQueryData(["items"])).toEqual(["unsaved"]);
    } finally {
      put.mockRestore();
    }

    await cache.flush();
    await cache.close();
    const reopened = await openUserCache("failed-write", vi.fn());
    expect(reopened.queryClient.getQueryData(["items"])).toEqual(["unsaved"]);
    await reopened.clear({ discardPending: false });
  });
});
