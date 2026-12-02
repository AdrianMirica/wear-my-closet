import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { openUserCache } from "../../src/lib/cache/user-cache";
import {
  changesApplied,
  flushQueue,
  overlayPending,
  queueItemUpdate,
  resolveConflict,
} from "../../src/features/wardrobe/wardrobe-sync";
import { parseItemRow } from "../../src/features/wardrobe/item-draft";

type Row = Record<string, unknown>;

function row(overrides: Row = {}): Row {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    category_id: "c-sweater",
    colors: [{ paletteKey: "navy", hex: "#263655", percentage: 100 }],
    materials: [],
    pattern: null,
    sleeve_length: null,
    seasons: ["winter"],
    warmth: 4,
    occasions: [],
    status: "available",
    brand: null,
    size: null,
    price: null,
    purchased_at: null,
    notes: null,
    image_version_id: "v1",
    image_thumb: "u/i/v1/thumb.webp",
    image_cutout: "u/i/v1/cutout.webp",
    image_original: null,
    image_is_cutout: false,
    image_hash: "a".repeat(64),
    archived_at: null,
    created_at: "2026-01-01T10:00:00+00:00",
    updated_at: "2026-01-01T10:00:00+00:00",
    version: 1,
    deleted_at: null,
    ...overrides,
  };
}

type Outcome = { status: number; data: Row | null; error: unknown };

// Answers the update and select chains used by the sync queue.
function fakeSupabase(server: {
  update: (changes: Row, version: number) => Outcome;
  current: () => Outcome;
}) {
  return {
    from() {
      return {
        update(changes: Row) {
          const filters: unknown[] = [];
          const chain = {
            eq(_: string, value: unknown) {
              filters.push(value);
              return chain;
            },
            select: () => chain,
            maybeSingle: async () =>
              server.update(changes, filters[1] as number),
          };
          return chain;
        },
        select() {
          const chain = {
            eq: () => chain,
            maybeSingle: async () => server.current(),
          };
          return chain;
        },
      };
    },
  } as never;
}

describe("wardrobe offline sync", () => {
  it("layers queued edits over server rows and reports conflicts", () => {
    const first = row();
    const second = row({
      id: "22222222-2222-4222-8222-222222222222",
      created_at: "2026-01-02T10:00:00+00:00",
    });
    const view = overlayPending(
      [first, second],
      [
        {
          userId: "u",
          id: String(first.id),
          kind: "wardrobe.item.update",
          payload: {
            itemId: first.id,
            baseVersion: 1,
            changes: { brand: "Local" },
            conflictVersion: 2,
          },
          createdAt: 1,
        },
      ],
    );
    expect(view.items.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(view.items[1].brand).toBe("Local");
    expect(view.items[1].version).toBe(1);
    expect(view.pendingIds).toEqual(new Set([first.id]));
    expect(view.conflicts).toHaveLength(1);
    expect(view.conflicts[0].remote.brand).toBeNull();
  });

  it("recognizes edits that already reached the server", () => {
    const saved = row({
      archived_at: "2026-01-03T10:00:00.5+00:00",
      price: "12.50",
      seasons: ["winter", "autumn"],
    });
    expect(
      changesApplied(saved, {
        archived_at: "2026-01-03T10:00:00.500Z",
        price: 12.5,
        seasons: ["winter", "autumn"],
      }),
    ).toBe(true);
    expect(changesApplied(saved, { seasons: ["winter"] })).toBe(false);
    expect(changesApplied(saved, { brand: "Other" })).toBe(false);
  });

  it("coalesces queued edits per item and keeps the original base version", async () => {
    const cache = await openUserCache("sync-coalesce", () => undefined);
    const item = parseItemRow(row())!;
    await queueItemUpdate(cache, item, { brand: "A" });
    await queueItemUpdate(cache, { ...item, version: 5 }, { size: "M" });
    const pending = await cache.pending();
    expect(pending).toHaveLength(1);
    expect(pending[0].payload).toEqual({
      itemId: item.id,
      baseVersion: 1,
      changes: { brand: "A", size: "M" },
    });
    await cache.clear({ discardPending: true });
  });

  it("keeps newer cached rows and clears wardrobe data with the cache", async () => {
    const cache = await openUserCache("sync-versions", () => undefined);
    await cache.writeWardrobe({ items: [row({ version: 3, brand: "New" })] });
    await cache.writeWardrobe({ items: [row({ version: 2, brand: "Old" })] });
    await cache.writeImage("u/i/v1/thumb.webp", new Blob(["x"]));
    expect((await cache.readWardrobe()).items[0].brand).toBe("New");
    await cache.clear({ discardPending: true });

    const reopened = await openUserCache("sync-versions", () => undefined);
    expect((await reopened.readWardrobe()).items).toEqual([]);
    expect(await reopened.hasImages(["u/i/v1/thumb.webp"])).toEqual([false]);
    await reopened.close();
  });

  it("sends queued edits, keeps them on network errors and drops refused ones", async () => {
    const cache = await openUserCache("sync-flush", () => undefined);
    const item = parseItemRow(row())!;
    await cache.writeWardrobe({ items: [row()] });
    await queueItemUpdate(cache, item, { brand: "Queued" });

    const offline = fakeSupabase({
      update: () => ({ status: 0, data: null, error: { message: "fetch" } }),
      current: () => ({ status: 0, data: null, error: { message: "fetch" } }),
    });
    expect(await flushQueue(offline, cache)).toEqual({
      applied: 0,
      rejected: 0,
      retry: true,
    });
    expect(await cache.pending()).toHaveLength(1);

    const online = fakeSupabase({
      update: (changes, version) => ({
        status: 200,
        data: row({ ...changes, version: version + 1 }),
        error: null,
      }),
      current: () => ({ status: 200, data: row(), error: null }),
    });
    expect((await flushQueue(online, cache)).applied).toBe(1);
    expect(await cache.pending()).toHaveLength(0);
    expect((await cache.readWardrobe()).items[0]).toMatchObject({
      brand: "Queued",
      version: 2,
    });

    await queueItemUpdate(cache, item, { notes: "x".repeat(2000) });
    const refusing = fakeSupabase({
      update: () => ({ status: 400, data: null, error: { code: "23514" } }),
      current: () => ({ status: 200, data: row({ version: 2 }), error: null }),
    });
    expect((await flushQueue(refusing, cache)).rejected).toBe(1);
    expect(await cache.pending()).toHaveLength(0);
    await cache.clear({ discardPending: true });
  });

  it("holds conflicting edits until the user picks a version", async () => {
    const cache = await openUserCache("sync-conflict", () => undefined);
    const item = parseItemRow(row())!;
    await cache.writeWardrobe({ items: [row()] });
    await queueItemUpdate(cache, item, { brand: "Mine" });
    const remote = row({ brand: "Theirs", version: 2 });
    const supabase = fakeSupabase({
      update: (changes, version) =>
        version === 2
          ? {
              status: 200,
              data: row({ ...changes, version: 3 }),
              error: null,
            }
          : { status: 200, data: null, error: null },
      current: () => ({ status: 200, data: remote, error: null }),
    });

    await flushQueue(supabase, cache);
    const snapshot = await cache.readWardrobe();
    const view = overlayPending(snapshot.items, await cache.pending());
    expect(view.conflicts).toHaveLength(1);
    expect(view.conflicts[0].remote.brand).toBe("Theirs");
    expect((await flushQueue(supabase, cache)).applied).toBe(0);

    await resolveConflict(cache, view.conflicts[0], "local");
    expect((await flushQueue(supabase, cache)).applied).toBe(1);
    expect((await cache.readWardrobe()).items[0]).toMatchObject({
      brand: "Mine",
      version: 3,
    });
    await cache.clear({ discardPending: true });
  });
});
