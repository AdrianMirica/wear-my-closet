import { describe, expect, it } from "vitest";
import type { Category } from "../../src/features/wardrobe/attributes";
import type {
  OutfitItem,
  OutfitSlot,
} from "../../src/features/outfits/outfit-builder";
import {
  addAccessory,
  deriveSeasons,
  pickInRow,
  rowCandidates,
  rowsForStep,
  toOutfitCategory,
} from "../../src/features/outfits/outfit-selection";

const rules = (
  allowedLayers: number[],
  allowsHosiery = false,
  covers: ("upper" | "lower")[] = [],
) => ({ allowedLayers, allowsHosiery, covers });

const categoryRows: Category[] = [
  ["shirt", "shirts", "upper", rules([1, 2])],
  ["blazer", "jackets", "upper", rules([2, 3])],
  ["trousers", "trousers", "lower", rules([1])],
  ["skirt", "skirts", "lower", rules([1], true)],
  ["dress", "dresses", "whole", rules([1], true, ["upper", "lower"])],
  ["jumpsuit", "dresses", "whole", rules([1], false, ["upper", "lower"])],
  ["tights", "hosiery", "lower", rules([0])],
  ["shoes", "footwear", "feet", rules([])],
  ["watch", "accessories", "hands", rules([])],
  ["ring", "accessories", "hands", rules([])],
  ["bracelet", "accessories", "hands", rules([])],
  ["gloves", "accessories", "hands", rules([])],
].map(([id, group, zone, categoryRules]) => ({
  id: id as string,
  code: null,
  customName: null,
  templateId: null,
  group: group as Category["group"],
  zone: zone as Category["zone"],
  rules: categoryRules as Category["rules"],
}));
const categories = new Map(
  categoryRows.map((category) => [category.id, toOutfitCategory(category)]),
);
const itemRows: OutfitItem[] = categoryRows.map(({ id }) => ({
  id,
  categoryId: id,
  status: "available",
  archivedAt: null,
  deletedAt: null,
}));
const items = new Map(itemRows.map((item) => [item.id, item]));
const categoryOf = (itemId: string) =>
  categories.get(items.get(itemId)?.categoryId ?? "");
const pick = (
  row: Parameters<typeof pickInRow>[0],
  itemId: string | null,
  slots: OutfitSlot[],
) => pickInRow(row, itemId, slots, categoryOf, items, categories);
const ids = (list: { id?: string; itemId?: string }[]) =>
  list.map((entry) => entry.itemId ?? entry.id);

describe("outfit creator selection", () => {
  it("offers items only in the layers their category allows", () => {
    expect(ids(rowCandidates("base", itemRows, [], categoryOf))).toEqual([
      "shirt",
      "dress",
      "jumpsuit",
    ]);
    expect(ids(rowCandidates("mid", itemRows, [], categoryOf))).toEqual([
      "shirt",
      "blazer",
    ]);
    expect(ids(rowCandidates("outer", itemRows, [], categoryOf))).toEqual([
      "blazer",
    ]);
  });

  it("does not offer an item already chosen in another slot", () => {
    const slots = pick("base", "shirt", [])!.slots;
    expect(ids(rowCandidates("mid", itemRows, slots, categoryOf))).toEqual([
      "blazer",
    ]);
    expect(ids(rowCandidates("base", itemRows, slots, categoryOf))).toContain(
      "shirt",
    );
  });

  it("excludes items that are not available", () => {
    const unavailable = itemRows.map((item) =>
      item.id === "shirt"
        ? { ...item, status: "laundry" as const }
        : item.id === "dress"
          ? { ...item, archivedAt: "2026-12-01T00:00:00Z" }
          : item,
    );
    expect(ids(rowCandidates("base", unavailable, [], categoryOf))).toEqual([
      "jumpsuit",
    ]);
  });

  it("asks before a whole-body item replaces the base and lower pieces", () => {
    const slots = pick(
      "lower",
      "trousers",
      pick("base", "shirt", [])!.slots,
    )!.slots;
    const change = pick("base", "dress", slots)!;
    expect(ids(change.replaced)).toEqual(["trousers"]);
    expect(ids(change.slots)).toEqual(["dress"]);
  });

  it("only offers eligible hosiery in the lower step after a dress", () => {
    const withDress = pick("base", "dress", [])!.slots;
    expect(rowsForStep("lower", withDress, categoryOf)).toEqual(["hosiery"]);
    const withJumpsuit = pick("base", "jumpsuit", [])!.slots;
    expect(rowsForStep("lower", withJumpsuit, categoryOf)).toEqual([]);
    const withTrousers = pick("lower", "trousers", [])!.slots;
    expect(rowsForStep("lower", withTrousers, categoryOf)).toEqual(["lower"]);
    const withSkirt = pick("lower", "skirt", [])!.slots;
    expect(rowsForStep("lower", withSkirt, categoryOf)).toEqual([
      "lower",
      "hosiery",
    ]);
  });

  it("reports hosiery left without an eligible base as replaced", () => {
    const slots = pick(
      "hosiery",
      "tights",
      pick("base", "dress", [])!.slots,
    )!.slots;
    const change = pick("base", "shirt", slots)!;
    expect(ids(change.replaced)).toEqual(["tights"]);
    expect(ids(change.slots)).toEqual(["shirt"]);
  });

  it("keeps the selection when the same item is picked again", () => {
    const slots = pick("base", "shirt", [])!.slots;
    expect(pick("base", "shirt", slots)).toEqual({ slots, replaced: [] });
    expect(pick("mid", null, slots)).toEqual({ slots, replaced: [] });
  });

  it("adds several accessories per zone within the approved limits", () => {
    let slots: OutfitSlot[] = [];
    for (const id of ["watch", "ring", "bracelet"]) {
      slots = addAccessory("hands", id, slots)!;
    }
    expect(slots.map((slot) => slot.position)).toEqual([0, 1, 2]);
    expect(addAccessory("hands", "gloves", slots)).toBeNull();
    expect(addAccessory("hands", "watch", slots.slice(0, 2))).toBeNull();
  });

  it("derives the seasons shared by the clothing pieces", () => {
    const seasons: Record<
      string,
      ("spring" | "summer" | "autumn" | "winter")[]
    > = {
      shirt: ["spring", "summer", "autumn"],
      trousers: ["autumn", "winter"],
      watch: ["summer"],
    };
    const slots: OutfitSlot[] = [
      { itemId: "shirt", zone: "upper", layerIndex: 1 },
      { itemId: "trousers", zone: "lower", layerIndex: 1 },
      { itemId: "watch", zone: "hands", layerIndex: 0 },
    ];
    expect(deriveSeasons(slots, (id) => seasons[id])).toEqual(["autumn"]);
    expect(
      deriveSeasons(slots, (id) => (id === "shirt" ? ["summer"] : seasons[id])),
    ).toEqual(["summer", "autumn", "winter"]);
  });
});
