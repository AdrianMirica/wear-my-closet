import type { Category, Season } from "@/features/wardrobe/attributes";
import { seasons as allSeasons } from "@/features/wardrobe/attributes";
import {
  defaultAccessoryLimits,
  findSelectionConflicts,
  isAccessoryZone,
  type AccessoryLimits,
  type AccessoryZone,
  type OutfitCategory,
  type OutfitItem,
  type OutfitSlot,
} from "./outfit-builder";

export type RowId = "base" | "mid" | "outer" | "lower" | "hosiery" | "feet";

export const guidedSteps = ["base", "mid", "outer", "lower", "feet"] as const;
export type GuidedStep = (typeof guidedSteps)[number];

export const freeRows: readonly RowId[] = [
  "base",
  "mid",
  "outer",
  "lower",
  "hosiery",
  "feet",
];

export const optionalRows: ReadonlySet<RowId> = new Set([
  "mid",
  "outer",
  "hosiery",
]);

type Position = Pick<OutfitSlot, "zone" | "layerIndex">;

// Categories cached before the rules were synced fall back to the seed rules
// of their group, so the creator keeps working offline until the next sync.
const groupRules: Partial<
  Record<
    string,
    { allowedLayers: number[]; covers?: ("upper" | "lower")[]; hosiery?: true }
  >
> = {
  tops: { allowedLayers: [1] },
  shirts: { allowedLayers: [1, 2] },
  knitwear: { allowedLayers: [2] },
  jackets: { allowedLayers: [2, 3] },
  coats: { allowedLayers: [3] },
  trousers: { allowedLayers: [1] },
  skirts: { allowedLayers: [1], hosiery: true },
  dresses: { allowedLayers: [1], covers: ["upper", "lower"] },
  hosiery: { allowedLayers: [0] },
};

export function toOutfitCategory(category: Category): OutfitCategory {
  const fallback = groupRules[category.group];
  return {
    id: category.id,
    zone: category.zone,
    allowedLayers: category.rules?.allowedLayers ??
      fallback?.allowedLayers ?? [0],
    covers: category.rules?.covers ?? fallback?.covers ?? [],
    allowsHosiery: category.rules?.allowsHosiery ?? fallback?.hosiery ?? false,
  };
}

// The position an item takes when picked in a row, or null when it does not
// belong there. The base row holds either an upper base or a whole-body item.
export function rowPosition(
  row: RowId,
  category: OutfitCategory,
): Position | null {
  const layers = category.allowedLayers;
  switch (row) {
    case "base":
      if (category.zone === "whole" && layers.includes(1)) {
        return { zone: "whole", layerIndex: 1 };
      }
      return category.zone === "upper" && layers.includes(1)
        ? { zone: "upper", layerIndex: 1 }
        : null;
    case "mid":
      return category.zone === "upper" && layers.includes(2)
        ? { zone: "upper", layerIndex: 2 }
        : null;
    case "outer":
      return category.zone === "upper" && layers.includes(3)
        ? { zone: "upper", layerIndex: 3 }
        : null;
    case "lower":
      return category.zone === "lower" && layers.includes(1)
        ? { zone: "lower", layerIndex: 1 }
        : null;
    case "hosiery":
      return category.zone === "lower" && layers.includes(0)
        ? { zone: "lower", layerIndex: 0 }
        : null;
    case "feet":
      return category.zone === "feet" ? { zone: "feet", layerIndex: 0 } : null;
  }
}

export function slotInRow(row: RowId, slot: OutfitSlot) {
  switch (row) {
    case "base":
      return (
        (slot.zone === "upper" || slot.zone === "whole") &&
        slot.layerIndex === 1
      );
    case "mid":
      return slot.zone === "upper" && slot.layerIndex === 2;
    case "outer":
      return slot.zone === "upper" && slot.layerIndex === 3;
    case "lower":
      return slot.zone === "lower" && slot.layerIndex === 1;
    case "hosiery":
      return slot.zone === "lower" && slot.layerIndex === 0;
    case "feet":
      return slot.zone === "feet";
  }
}

export function isAvailable(item: OutfitItem) {
  return (
    item.status === "available" &&
    item.archivedAt === null &&
    item.deletedAt === null
  );
}

export function hasHosieryBase(
  slots: readonly OutfitSlot[],
  categoryOf: (itemId: string) => OutfitCategory | undefined,
) {
  return slots.some(
    (slot) =>
      (slot.zone === "whole" ||
        (slot.zone === "lower" && slot.layerIndex === 1)) &&
      categoryOf(slot.itemId)?.allowsHosiery,
  );
}

// Rows shown in the guided step. With a whole-body item the lower step only
// offers eligible hosiery; the main lower slot is covered.
export function rowsForStep(
  step: GuidedStep,
  slots: readonly OutfitSlot[],
  categoryOf: (itemId: string) => OutfitCategory | undefined,
): RowId[] {
  if (step !== "lower") return [step];
  const hasWhole = slots.some((slot) => slot.zone === "whole");
  const rows: RowId[] = hasWhole ? [] : ["lower"];
  if (hasHosieryBase(slots, categoryOf)) rows.push("hosiery");
  return rows;
}

// Eligible items for a row; items already used in another slot of the
// outfit are not offered again.
export function rowCandidates<T extends OutfitItem>(
  row: RowId,
  items: readonly T[],
  slots: readonly OutfitSlot[],
  categoryOf: (itemId: string) => OutfitCategory | undefined,
): T[] {
  const usedElsewhere = new Set(
    slots.filter((slot) => !slotInRow(row, slot)).map((slot) => slot.itemId),
  );
  return items.filter((item) => {
    if (!isAvailable(item) || usedElsewhere.has(item.id)) return false;
    const category = categoryOf(item.id);
    return Boolean(category && rowPosition(row, category));
  });
}

export type SelectionChange = {
  slots: OutfitSlot[];
  replaced: OutfitSlot[];
};

// Applies a pick in a row. `replaced` lists every other choice the pick would
// remove (conflicts and hosiery left without an eligible base), so the UI can
// ask before applying it.
export function pickInRow(
  row: RowId,
  itemId: string | null,
  slots: readonly OutfitSlot[],
  categoryOf: (itemId: string) => OutfitCategory | undefined,
  items: ReadonlyMap<string, OutfitItem>,
  categories: ReadonlyMap<string, OutfitCategory>,
): SelectionChange | null {
  const current = slots.filter((slot) => slotInRow(row, slot));
  if (
    itemId
      ? current.length === 1 && current[0].itemId === itemId
      : !current.length
  ) {
    return { slots: [...slots], replaced: [] };
  }
  let remaining = slots.filter((slot) => !slotInRow(row, slot));
  let candidate: OutfitSlot | null = null;
  if (itemId) {
    const category = categoryOf(itemId);
    const position = category && rowPosition(row, category);
    if (!position) return null;
    candidate = { itemId, ...position };
  }
  const replaced: OutfitSlot[] = [];
  if (candidate) {
    const conflicts = new Set(
      findSelectionConflicts(candidate, remaining, categories, items),
    );
    replaced.push(...conflicts);
    remaining = remaining.filter((slot) => !conflicts.has(slot));
    remaining.push(candidate);
  }
  if (!hasHosieryBase(remaining, categoryOf)) {
    const hosiery = remaining.filter(
      (slot) => slot.zone === "lower" && slot.layerIndex === 0,
    );
    replaced.push(...hosiery);
    remaining = remaining.filter((slot) => !hosiery.includes(slot));
  }
  return { slots: remaining, replaced };
}

export function accessoryCandidates<T extends OutfitItem>(
  zone: AccessoryZone,
  items: readonly T[],
  slots: readonly OutfitSlot[],
  categoryOf: (itemId: string) => OutfitCategory | undefined,
): T[] {
  const used = new Set(slots.map((slot) => slot.itemId));
  return items.filter(
    (item) =>
      isAvailable(item) &&
      !used.has(item.id) &&
      categoryOf(item.id)?.zone === zone,
  );
}

export function canAddAccessory(
  zone: AccessoryZone,
  slots: readonly OutfitSlot[],
  limits: AccessoryLimits = defaultAccessoryLimits,
) {
  const limit = limits[zone];
  return (
    limit === undefined ||
    slots.filter((slot) => slot.zone === zone).length < limit
  );
}

export function addAccessory(
  zone: AccessoryZone,
  itemId: string,
  slots: readonly OutfitSlot[],
  limits: AccessoryLimits = defaultAccessoryLimits,
): OutfitSlot[] | null {
  if (
    !canAddAccessory(zone, slots, limits) ||
    slots.some((slot) => slot.itemId === itemId)
  ) {
    return null;
  }
  const taken = new Set(
    slots.filter((slot) => slot.zone === zone).map((slot) => slot.position),
  );
  let position = 0;
  while (taken.has(position)) position += 1;
  return [...slots, { itemId, zone, layerIndex: 0, position }];
}

export function removeSlot(itemId: string, slots: readonly OutfitSlot[]) {
  return slots.filter((slot) => slot.itemId !== itemId);
}

export function accessorySlots(slots: readonly OutfitSlot[]) {
  return slots.filter((slot) => isAccessoryZone(slot.zone));
}

// Seasons every clothing piece is suited for; when they share none, every
// season any of them covers. Accessories do not narrow the outfit's season.
export function deriveSeasons(
  slots: readonly OutfitSlot[],
  seasonsOf: (itemId: string) => readonly Season[] | undefined,
): Season[] {
  const lists = slots
    .filter((slot) => !isAccessoryZone(slot.zone))
    .map((slot) => seasonsOf(slot.itemId) ?? [])
    .filter((list) => list.length);
  if (!lists.length) return [...allSeasons];
  const common = allSeasons.filter((season) =>
    lists.every((list) => list.includes(season)),
  );
  if (common.length) return common;
  return allSeasons.filter((season) =>
    lists.some((list) => list.includes(season)),
  );
}
