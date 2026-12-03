import { describe, expect, it } from "vitest";
import {
  findSelectionConflicts,
  isComplete,
  orderOutfitLayers,
  validateOutfit,
  type OutfitCategory,
  type OutfitItem,
  type OutfitSlot,
} from "../../src/features/outfits/outfit-builder";

const categoryRows: OutfitCategory[] = [
  {
    id: "shirt",
    zone: "upper",
    allowedLayers: [1, 2],
    covers: [],
    allowsHosiery: false,
  },
  {
    id: "cardigan",
    zone: "upper",
    allowedLayers: [2],
    covers: [],
    allowsHosiery: false,
  },
  {
    id: "coat",
    zone: "upper",
    allowedLayers: [3],
    covers: [],
    allowsHosiery: false,
  },
  {
    id: "trousers",
    zone: "lower",
    allowedLayers: [1],
    covers: [],
    allowsHosiery: false,
  },
  {
    id: "skirt",
    zone: "lower",
    allowedLayers: [1],
    covers: [],
    allowsHosiery: true,
  },
  {
    id: "dress",
    zone: "whole",
    allowedLayers: [1],
    covers: ["upper", "lower"],
    allowsHosiery: true,
  },
  {
    id: "tights",
    zone: "lower",
    allowedLayers: [0],
    covers: [],
    allowsHosiery: false,
  },
  {
    id: "shoes",
    zone: "feet",
    allowedLayers: [],
    covers: [],
    allowsHosiery: false,
  },
  {
    id: "scarf",
    zone: "neck",
    allowedLayers: [],
    covers: [],
    allowsHosiery: false,
  },
  {
    id: "scarf-two",
    zone: "neck",
    allowedLayers: [],
    covers: [],
    allowsHosiery: false,
  },
  {
    id: "tie",
    zone: "neck",
    allowedLayers: [],
    covers: [],
    allowsHosiery: false,
  },
];
const categories = new Map(
  categoryRows.map((category) => [category.id, category]),
);

const itemRows: OutfitItem[] = categoryRows.map(({ id: categoryId }) => ({
  id: categoryId,
  categoryId,
  status: "available",
  archivedAt: null,
  deletedAt: null,
}));
const items = new Map(itemRows.map((item) => [item.id, item]));

const slot = (
  itemId: string,
  zone: OutfitSlot["zone"],
  layerIndex: number,
  position = 0,
): OutfitSlot => ({ itemId, zone, layerIndex, position });

describe("outfit composition rules", () => {
  it("requires a base and lower item or a whole-body item, plus footwear", () => {
    expect(
      isComplete([
        slot("shirt", "upper", 1),
        slot("trousers", "lower", 1),
        slot("shoes", "feet", 0),
      ]),
    ).toBe(true);
    expect(
      isComplete([slot("dress", "whole", 1), slot("shoes", "feet", 0)]),
    ).toBe(true);
    expect(isComplete([slot("dress", "whole", 1)])).toBe(false);
    expect(
      isComplete([slot("shirt", "upper", 1), slot("shoes", "feet", 0)]),
    ).toBe(false);
  });

  it("allows layers and hosiery over a dress without duplicating its slot", () => {
    const composition = [
      slot("dress", "whole", 1),
      slot("cardigan", "upper", 2),
      slot("coat", "upper", 3),
      slot("tights", "lower", 0),
      slot("shoes", "feet", 0),
    ];
    expect(validateOutfit(composition, categories, items)).toEqual([]);
    expect(isComplete(composition)).toBe(true);
  });

  it("rejects incompatible layers, repeated items and whole-body conflicts", () => {
    expect(
      validateOutfit([slot("shirt", "upper", 3)], categories, items).map(
        ({ code }) => code,
      ),
    ).toContain("layer-not-allowed");
    expect(
      validateOutfit([slot("shirt", "upper", 4)], categories, items).map(
        ({ code }) => code,
      ),
    ).toContain("layer-not-allowed");
    expect(
      validateOutfit(
        [slot("shirt", "upper", 1), slot("shirt", "upper", 2)],
        categories,
        items,
      ).map(({ code }) => code),
    ).toContain("duplicate-item");
    expect(
      validateOutfit(
        [
          slot("dress", "whole", 1),
          slot("trousers", "lower", 1),
          slot("shoes", "feet", 0),
        ],
        categories,
        items,
      ).map(({ code }) => code),
    ).toContain("whole-body-conflict");
  });

  it("only allows hosiery with a category that exposes the lower body", () => {
    expect(
      validateOutfit(
        [
          slot("trousers", "lower", 1),
          slot("tights", "lower", 0),
          slot("shoes", "feet", 0),
        ],
        categories,
        items,
      ).map(({ code }) => code),
    ).toContain("hosiery-not-eligible");
    expect(
      validateOutfit(
        [
          slot("skirt", "lower", 1),
          slot("tights", "lower", 0),
          slot("shirt", "upper", 1),
          slot("shoes", "feet", 0),
        ],
        categories,
        items,
      ),
    ).toEqual([]);
  });

  it("applies the approved accessory limits unless configured otherwise", () => {
    const composition = [
      slot("shirt", "upper", 1),
      slot("trousers", "lower", 1),
      slot("shoes", "feet", 0),
      slot("scarf", "neck", 0),
      slot("scarf-two", "neck", 0, 1),
    ];
    expect(validateOutfit(composition, categories, items)).toEqual([]);
    expect(
      validateOutfit(
        [...composition, slot("tie", "neck", 0, 2)],
        categories,
        items,
      ),
    ).toEqual([{ code: "accessory-limit-exceeded", itemId: "tie" }]);
    expect(
      validateOutfit(composition, categories, items, { neck: 1 }).map(
        ({ code }) => code,
      ),
    ).toContain("accessory-limit-exceeded");
  });

  it("reports replacement conflicts instead of silently removing selections", () => {
    const existing = [slot("shirt", "upper", 1), slot("trousers", "lower", 1)];
    expect(
      findSelectionConflicts(
        slot("dress", "whole", 1),
        existing,
        categories,
        items,
      ),
    ).toEqual(existing);
  });

  it("orders hosiery, main pieces, outer layers and accessories deterministically", () => {
    const composition = [
      slot("scarf", "neck", 0),
      slot("coat", "upper", 3),
      slot("shoes", "feet", 0),
      slot("tights", "lower", 0),
      slot("dress", "whole", 1),
      slot("cardigan", "upper", 2),
    ];
    expect(orderOutfitLayers(composition).map(({ itemId }) => itemId)).toEqual([
      "tights",
      "dress",
      "shoes",
      "cardigan",
      "coat",
      "scarf",
    ]);
  });
});
