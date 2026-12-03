import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { openUserCache } from "../../src/lib/cache/user-cache";
import type { OutfitSlot } from "../../src/features/outfits/outfit-builder";
import {
  flushOutfitQueue,
  overlayOutfits,
  parseOutfitSave,
  queueOutfitSave,
  saveApplied,
  type OutfitSavePayload,
} from "../../src/features/outfits/outfit-sync";

const slots: OutfitSlot[] = [
  { itemId: "dress", zone: "whole", layerIndex: 1, position: 0 },
  {
    itemId: "shoes",
    zone: "feet",
    layerIndex: 0,
    position: 0,
    transform: { x: 0.1, scale: 1.2 },
  },
];

function payload(change: Partial<OutfitSavePayload> = {}): OutfitSavePayload {
  return {
    outfitId: "outfit-1",
    details: {
      name: "Evening",
      occasions: ["event"],
      seasons: ["summer"],
      isFavorite: false,
    },
    slots,
    thumbnailVersionId: "thumb-v2",
    thumbnail: new Blob(["thumb"], { type: "image/webp" }),
    baseVersion: 3,
    savedAt: "2026-12-04T10:00:00.000Z",
    ...change,
  };
}

function row(change: Record<string, unknown> = {}) {
  return {
    id: "outfit-1",
    name: "Evening",
    occasions: ["event"],
    seasons: ["summer"],
    is_favorite: false,
    updated_at: "2026-12-03T10:00:00.000Z",
    version: 3,
    deleted_at: null,
    thumbnail: "user/outfit-1/thumb-v1/thumb.webp",
    outfit_item: [
      {
        item_id: "shoes",
        zone: "feet",
        layer_index: 0,
        position: 0,
        transform: { scale: 1.2, x: 0.1 },
        deleted_at: null,
      },
      {
        item_id: "dress",
        zone: "whole",
        layer_index: 1,
        position: 0,
        transform: {},
        deleted_at: null,
      },
    ],
    ...change,
  };
}

function fakeSupabase(remote: Record<string, unknown> | null) {
  const calls: string[] = [];
  const rpcResult = {
    data: {} as unknown,
    error: null as unknown,
    status: 200,
  };
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: remote, error: null, status: 200 }),
  };
  const supabase = {
    from: () => query,
    rpc: vi.fn(async (_name: string, args: Record<string, unknown>) => {
      calls.push(`save:${String(args.p_thumbnail_version_id)}`);
      return rpcResult;
    }),
    storage: {
      from: () => ({
        upload: async (path: string) => {
          calls.push(`upload:${path}`);
          return { error: null };
        },
      }),
    },
  };
  return {
    supabase: supabase as unknown as Parameters<typeof flushOutfitQueue>[0],
    calls,
    rpcResult,
  };
}

async function queued(cache: Awaited<ReturnType<typeof openUserCache>>) {
  return (await cache.pending()).flatMap(
    (mutation) => parseOutfitSave(mutation) ?? [],
  );
}

describe("outfit sync", () => {
  it("layers queued saves over cached outfits and hides tombstones", () => {
    const mutations = [
      {
        userId: "user",
        id: "outfit:new",
        kind: "outfits.save",
        createdAt: 1,
        payload: payload({
          outfitId: "new",
          baseVersion: null,
          thumbnailVersionId: "v9",
        }),
      },
      {
        userId: "user",
        id: "outfit:outfit-1",
        kind: "outfits.save",
        createdAt: 2,
        payload: payload({ conflictVersion: 4 }),
      },
    ];
    const view = overlayOutfits(
      "user",
      [row(), row({ id: "gone", deleted_at: "2026-12-03T11:00:00Z" })],
      mutations,
    );
    expect(view.outfits.map((outfit) => outfit.id).sort()).toEqual([
      "new",
      "outfit-1",
    ]);
    expect(view.outfits.find((outfit) => outfit.id === "new")).toMatchObject({
      version: null,
      thumbnail: "user/new/v9/thumb.webp",
    });
    expect(view.states).toEqual(
      new Map([
        ["new", "pending"],
        ["outfit-1", "conflict"],
      ]),
    );
    expect(view.conflicts).toHaveLength(1);
    expect(view.conflicts[0].remote.version).toBe(3);
  });

  it("recognises a save that already reached the server", () => {
    expect(saveApplied(row(), payload())).toBe(true);
    expect(
      saveApplied(
        row(),
        payload({ slots: [slots[0], { ...slots[1], transform: {} }] }),
      ),
    ).toBe(false);
    expect(
      saveApplied(row({ deleted_at: "2026-12-03T11:00:00Z" }), payload()),
    ).toBe(false);
  });

  it("keeps the original base version when a queued save is replaced", async () => {
    const cache = await openUserCache("outfit-merge", () => undefined);
    await queueOutfitSave(cache, payload({ baseVersion: 3 }));
    await queueOutfitSave(
      cache,
      payload({ baseVersion: 5, details: { ...payload().details, name: "B" } }),
    );
    const [saved] = await queued(cache);
    expect(saved.baseVersion).toBe(3);
    expect(saved.details.name).toBe("B");
    expect(saved.thumbnail).toBeInstanceOf(Blob);
    await cache.clear({ discardPending: true });
  });

  it("uploads the thumbnail before saving the outfit that refers to it", async () => {
    const cache = await openUserCache("outfit-flush", () => undefined);
    await queueOutfitSave(cache, payload({ baseVersion: null }));
    const { supabase, calls } = fakeSupabase(row({ version: 1 }));
    const result = await flushOutfitQueue(supabase, cache, "user");
    expect(calls).toEqual([
      "upload:user/outfit-1/thumb-v2/thumb.webp",
      "save:thumb-v2",
    ]);
    expect(result).toMatchObject({ applied: 1, rejected: 0, retry: false });
    expect(result.versions.get("outfit-1")).toBe(1);
    expect(await queued(cache)).toEqual([]);
    await cache.clear({ discardPending: true });
  });

  it("holds a save as a conflict when the outfit changed elsewhere", async () => {
    const cache = await openUserCache("outfit-conflict", () => undefined);
    await queueOutfitSave(
      cache,
      payload({ details: { ...payload().details, name: "Mine" } }),
    );
    const { supabase, calls } = fakeSupabase(row({ version: 4 }));
    await flushOutfitQueue(supabase, cache, "user");
    expect(calls).toEqual([]);
    expect((await queued(cache))[0].conflictVersion).toBe(4);
    await cache.clear({ discardPending: true });
  });

  it("acknowledges a save whose response was lost", async () => {
    const cache = await openUserCache("outfit-lost", () => undefined);
    await queueOutfitSave(cache, payload());
    const { supabase, calls } = fakeSupabase(row({ version: 4 }));
    const result = await flushOutfitQueue(supabase, cache, "user");
    expect(calls).toEqual([]);
    expect(result.applied).toBe(1);
    expect(await queued(cache)).toEqual([]);
    await cache.clear({ discardPending: true });
  });

  it("keeps network failures queued and marks refusals as rejected", async () => {
    const cache = await openUserCache("outfit-failures", () => undefined);
    await queueOutfitSave(cache, payload({ baseVersion: null }));
    const network = fakeSupabase(null);
    Object.assign(network.rpcResult, {
      error: { message: "Failed to fetch" },
      status: 0,
    });
    const offline = await flushOutfitQueue(network.supabase, cache, "user");
    expect(offline).toMatchObject({ applied: 0, rejected: 0, retry: true });
    expect((await queued(cache))[0].rejected).toBeUndefined();

    const refused = fakeSupabase(null);
    Object.assign(refused.rpcResult, {
      error: { message: "Invalid outfit", code: "22023" },
      status: 400,
    });
    const result = await flushOutfitQueue(refused.supabase, cache, "user");
    expect(result).toMatchObject({ applied: 0, rejected: 1 });
    expect((await queued(cache))[0].rejected).toBe(true);
    await cache.clear({ discardPending: true });
  });
});
