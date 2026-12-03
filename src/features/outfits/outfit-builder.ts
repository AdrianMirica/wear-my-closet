import type { ItemStatus, Zone } from "@/features/wardrobe/attributes";

export type OutfitCategory = {
  id: string;
  zone: Zone;
  allowedLayers: readonly number[];
  covers: readonly ("upper" | "lower")[];
  allowsHosiery: boolean;
};

export type OutfitItem = {
  id: string;
  categoryId: string;
  status: ItemStatus;
  archivedAt: string | null;
  deletedAt: string | null;
};

export type OutfitSlot = {
  itemId: string;
  zone: Zone;
  layerIndex: number;
  position?: number;
  transform?: Record<string, number>;
};

export type OutfitIssueCode =
  | "item-unavailable"
  | "unknown-category"
  | "category-zone-mismatch"
  | "layer-not-allowed"
  | "invalid-position"
  | "accessory-limit-exceeded"
  | "duplicate-item"
  | "duplicate-slot"
  | "whole-body-conflict"
  | "whole-body-coverage-invalid"
  | "hosiery-not-eligible";

export type OutfitIssue = {
  code: OutfitIssueCode;
  itemId: string;
};

export const accessoryZones = [
  "head",
  "face",
  "neck",
  "waist",
  "hands",
  "global",
] as const;
export type AccessoryZone = (typeof accessoryZones)[number];

export type AccessoryLimits = Partial<Record<AccessoryZone, number>>;

// Approved MVP limits (R-ACC-3); kept as data so they can change per account.
export const defaultAccessoryLimits: Readonly<Record<AccessoryZone, number>> = {
  head: 1,
  face: 2,
  neck: 2,
  waist: 1,
  hands: 3,
  global: 2,
};

export function isAccessoryZone(zone: Zone): zone is AccessoryZone {
  return accessoryZones.some((accessoryZone) => accessoryZone === zone);
}

function isEligibleItem(item: OutfitItem | undefined): item is OutfitItem {
  return Boolean(
    item &&
    item.status === "available" &&
    item.archivedAt === null &&
    item.deletedAt === null,
  );
}

function slotKey(slot: OutfitSlot) {
  return `${slot.zone}:${slot.layerIndex}:${slot.position ?? 0}`;
}

export function isComplete(slots: readonly OutfitSlot[]) {
  const hasFootwear = slots.some((slot) => slot.zone === "feet");
  const hasWhole = slots.some((slot) => slot.zone === "whole");
  const hasUpperBase = slots.some(
    (slot) => slot.zone === "upper" && slot.layerIndex === 1,
  );
  const hasLowerMain = slots.some(
    (slot) => slot.zone === "lower" && slot.layerIndex === 1,
  );
  return hasFootwear && (hasWhole || (hasUpperBase && hasLowerMain));
}

export function validateOutfit(
  slots: readonly OutfitSlot[],
  categories: ReadonlyMap<string, OutfitCategory>,
  items: ReadonlyMap<string, OutfitItem>,
  accessoryLimits: AccessoryLimits = defaultAccessoryLimits,
): OutfitIssue[] {
  const issues: OutfitIssue[] = [];
  const seenItems = new Set<string>();
  const seenSlots = new Set<string>();
  const resolved: { slot: OutfitSlot; category: OutfitCategory }[] = [];

  for (const slot of slots) {
    const item = items.get(slot.itemId);
    if (!isEligibleItem(item)) {
      issues.push({ code: "item-unavailable", itemId: slot.itemId });
      continue;
    }

    const category = categories.get(item.categoryId);
    if (!category) {
      issues.push({ code: "unknown-category", itemId: slot.itemId });
      continue;
    }

    resolved.push({ slot, category });
    if (category.zone !== slot.zone) {
      issues.push({ code: "category-zone-mismatch", itemId: slot.itemId });
    }

    const allowedLayer =
      (category.zone === "upper" &&
        slot.layerIndex >= 1 &&
        slot.layerIndex <= 3 &&
        category.allowedLayers.includes(slot.layerIndex)) ||
      (category.zone === "lower" &&
        slot.layerIndex >= 0 &&
        slot.layerIndex <= 1 &&
        category.allowedLayers.includes(slot.layerIndex)) ||
      (category.zone === "whole" &&
        slot.layerIndex === 1 &&
        category.allowedLayers.includes(slot.layerIndex)) ||
      ((isAccessoryZone(category.zone) || category.zone === "feet") &&
        slot.layerIndex === 0);
    if (!allowedLayer) {
      issues.push({ code: "layer-not-allowed", itemId: slot.itemId });
    }

    if (
      !Number.isInteger(slot.position ?? 0) ||
      (slot.position ?? 0) < 0 ||
      (!isAccessoryZone(slot.zone) && (slot.position ?? 0) !== 0)
    ) {
      issues.push({ code: "invalid-position", itemId: slot.itemId });
    }

    if (seenItems.has(slot.itemId)) {
      issues.push({ code: "duplicate-item", itemId: slot.itemId });
    }
    seenItems.add(slot.itemId);

    const key = slotKey(slot);
    if (seenSlots.has(key)) {
      issues.push({ code: "duplicate-slot", itemId: slot.itemId });
    }
    seenSlots.add(key);

    if (
      category.zone === "whole" &&
      (!category.covers.includes("upper") || !category.covers.includes("lower"))
    ) {
      issues.push({
        code: "whole-body-coverage-invalid",
        itemId: slot.itemId,
      });
    }
  }

  const hasWhole = resolved.some(({ slot }) => slot.zone === "whole");
  if (
    hasWhole &&
    resolved.some(
      ({ slot }) =>
        (slot.zone === "upper" && slot.layerIndex === 1) ||
        (slot.zone === "lower" && slot.layerIndex === 1),
    )
  ) {
    issues.push({
      code: "whole-body-conflict",
      itemId:
        resolved.find(({ slot }) => slot.zone === "whole")?.slot.itemId ?? "",
    });
  }

  const hasEligibleHosieryBase = resolved.some(
    ({ slot, category }) =>
      (slot.zone === "whole" ||
        (slot.zone === "lower" && slot.layerIndex === 1)) &&
      category.allowsHosiery,
  );
  for (const { slot, category } of resolved) {
    if (
      category.zone === "lower" &&
      slot.layerIndex === 0 &&
      !hasEligibleHosieryBase
    ) {
      issues.push({ code: "hosiery-not-eligible", itemId: slot.itemId });
    }
  }
  for (const zone of accessoryZones) {
    const limit = accessoryLimits[zone];
    if (limit === undefined) continue;
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new RangeError(`Invalid accessory limit for ${zone}.`);
    }
    const excess = resolved
      .filter(({ slot }) => slot.zone === zone)
      .slice(limit);
    for (const { slot } of excess) {
      issues.push({
        code: "accessory-limit-exceeded",
        itemId: slot.itemId,
      });
    }
  }
  return issues;
}

export function findSelectionConflicts(
  candidate: OutfitSlot,
  selected: readonly OutfitSlot[],
  categories: ReadonlyMap<string, OutfitCategory>,
  items: ReadonlyMap<string, OutfitItem>,
): OutfitSlot[] {
  const candidateItem = items.get(candidate.itemId);
  const candidateCategory = candidateItem
    ? categories.get(candidateItem.categoryId)
    : undefined;
  const conflicting = new Set<OutfitSlot>();

  for (const current of selected) {
    if (current.itemId === candidate.itemId) conflicting.add(current);
    if (slotKey(current) === slotKey(candidate)) conflicting.add(current);

    const currentItem = items.get(current.itemId);
    const currentCategory = currentItem
      ? categories.get(currentItem.categoryId)
      : undefined;
    if (
      (candidateCategory?.zone === "whole" &&
        ((current.zone === "upper" && current.layerIndex === 1) ||
          (current.zone === "lower" && current.layerIndex === 1))) ||
      (currentCategory?.zone === "whole" &&
        ((candidate.zone === "upper" && candidate.layerIndex === 1) ||
          (candidate.zone === "lower" && candidate.layerIndex === 1)))
    ) {
      conflicting.add(current);
    }
  }
  return [...conflicting];
}

function drawPriority(slot: OutfitSlot) {
  if (slot.zone === "lower" && slot.layerIndex === 0) return 0;
  if (slot.zone === "feet") return 20;
  if (slot.zone === "upper" && slot.layerIndex === 2) return 30;
  if (slot.zone === "upper" && slot.layerIndex === 3) return 40;
  if (isAccessoryZone(slot.zone)) return 50;
  return 10;
}

export function orderOutfitLayers<T extends OutfitSlot>(slots: readonly T[]) {
  return slots.toSorted(
    (a, b) =>
      drawPriority(a) - drawPriority(b) ||
      a.zone.localeCompare(b.zone) ||
      a.layerIndex - b.layerIndex ||
      (a.position ?? 0) - (b.position ?? 0) ||
      a.itemId.localeCompare(b.itemId),
  );
}
