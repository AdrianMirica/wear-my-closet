import { describe, expect, it } from "vitest";
import type { Category } from "../../src/features/wardrobe/attributes";
import {
  draftFromItem,
  draftToColumns,
  emptyDraft,
  parseItemRow,
  selectCategory,
  toggleColor,
  validateDraft,
  withSeasonSuggestion,
  type WardrobeItem,
} from "../../src/features/wardrobe/item-draft";
import {
  defaultFilters,
  filterItems,
  recentCategoryIds,
} from "../../src/features/wardrobe/wardrobe-filters";

const sweater: Category = {
  id: "c-sweater",
  code: "sweater",
  customName: null,
  templateId: null,
  group: "knitwear",
  zone: "upper",
};
const jeans: Category = {
  id: "c-jeans",
  code: "jeans",
  customName: null,
  templateId: null,
  group: "trousers",
  zone: "lower",
};
const custom: Category = {
  id: "c-custom",
  code: null,
  customName: "Pulover împletit",
  templateId: sweater.id,
  group: "knitwear",
  zone: "upper",
};
const categories = new Map(
  [sweater, jeans, custom].map((category) => [category.id, category]),
);

function item(overrides: Partial<WardrobeItem>): WardrobeItem {
  return {
    id: "i1",
    categoryId: sweater.id,
    colors: [{ paletteKey: "navy", hex: "#263655", percentage: 100 }],
    materials: [],
    pattern: null,
    sleeveLength: null,
    seasons: ["winter"],
    warmth: 4,
    occasions: [],
    status: "available",
    brand: null,
    size: null,
    price: null,
    purchasedAt: null,
    notes: null,
    imageVersionId: "v1",
    imageThumb: "u/i1/v1/thumb.webp",
    imageCutout: "u/i1/v1/cutout.webp",
    imageOriginal: null,
    imageIsCutout: false,
    imageHash: "a".repeat(64),
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    version: 1,
    deletedAt: null,
    anchorAdjust: null,
    ...overrides,
  };
}

describe("wardrobe item draft", () => {
  it("suggests seasons from a custom type's template until edited", () => {
    let draft = selectCategory(emptyDraft(), custom, categories);
    draft = withSeasonSuggestion({ ...draft, materials: ["wool"] }, categories);
    expect(draft.seasons).toEqual(["autumn", "winter"]);
    expect(draft.warmth).toBe(4);

    const edited = {
      ...draft,
      seasons: ["spring" as const],
      seasonEdited: true,
    };
    expect(
      withSeasonSuggestion({ ...edited, materials: ["cotton"] }, categories)
        .seasons,
    ).toEqual(["spring"]);
    expect(draftFromItem(item({})).seasonEdited).toBe(true);
  });

  it("drops sleeve length when switching to a lower-body type", () => {
    const draft = selectCategory(
      { ...emptyDraft(), sleeveLength: "long" },
      jeans,
      categories,
    );
    expect(draft.sleeveLength).toBeNull();
  });

  it("keeps up to three colors whose shares add up to 100", () => {
    let colors = toggleColor([], "black");
    colors = toggleColor(colors, "white");
    colors = toggleColor(colors, "red");
    expect(toggleColor(colors, "blue")).toHaveLength(3);
    expect(colors.reduce((sum, color) => sum + color.percentage, 0)).toBe(100);
    expect(toggleColor(colors, "white").map((c) => c.paletteKey)).toEqual([
      "black",
      "red",
    ]);
  });

  it("reports missing fields and converts a valid draft to columns", () => {
    expect(
      validateDraft({ ...emptyDraft(), price: "abc" }, categories),
    ).toEqual(["category", "colors", "seasons", "price"]);
    const draft = {
      ...selectCategory(emptyDraft(), jeans, categories),
      colors: toggleColor([], "denim"),
      seasons: ["winter", "spring"] as ("winter" | "spring")[],
      price: "49,9",
      brand: "  ",
    };
    expect(draftToColumns(draft, categories)).toMatchObject({
      category_id: jeans.id,
      seasons: ["spring", "winter"],
      price: 49.9,
      brand: null,
      sleeve_length: null,
    });
  });

  it("rejects rows with unknown values", () => {
    expect(parseItemRow({ id: "x" })).toBeNull();
    const parsed = parseItemRow({
      id: "i",
      category_id: "c",
      image_thumb: "t",
      image_cutout: "c",
      image_version_id: "v",
      image_hash: "h",
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
      warmth: 2,
      status: "available",
      seasons: ["summer", "monsoon"],
      colors: [{ paletteKey: "neon", hex: "#fff", percentage: 100 }],
      price: "12.50",
    });
    expect(parsed?.seasons).toEqual(["summer"]);
    expect(parsed?.colors).toEqual([]);
    expect(parsed?.price).toBe(12.5);
  });
});

describe("wardrobe filters", () => {
  const items = [
    item({ id: "a", createdAt: "2026-01-01T00:00:00Z", brand: "Zara" }),
    item({
      id: "b",
      categoryId: jeans.id,
      createdAt: "2026-02-01T00:00:00Z",
      colors: [{ paletteKey: "denim", hex: "#5b7f9e", percentage: 100 }],
    }),
    item({ id: "c", archivedAt: "2026-03-01T00:00:00Z" }),
    item({ id: "d", deletedAt: "2026-03-01T00:00:00Z" }),
  ];
  const terms = (entry: WardrobeItem) => [
    entry.categoryId === jeans.id ? "Blugi" : "Pulover",
    entry.brand ?? "",
  ];

  it("hides archived and deleted items and sorts by date", () => {
    expect(
      filterItems(items, categories, defaultFilters, terms).map((i) => i.id),
    ).toEqual(["b", "a"]);
    expect(
      filterItems(
        items,
        categories,
        { ...defaultFilters, sort: "oldest" },
        terms,
      ).map((i) => i.id),
    ).toEqual(["a", "b"]);
    expect(
      filterItems(
        items,
        categories,
        { ...defaultFilters, archived: true },
        terms,
      ).map((i) => i.id),
    ).toEqual(["c"]);
  });

  it("combines search without diacritics with attribute filters", () => {
    const search = (query: string, extra = {}) =>
      filterItems(
        items,
        categories,
        { ...defaultFilters, query, ...extra },
        terms,
      ).map((i) => i.id);
    expect(search("pulóver zara")).toEqual(["a"]);
    expect(search("", { color: "denim" })).toEqual(["b"]);
    expect(search("", { group: "knitwear" })).toEqual(["a"]);
    expect(search("blugi", { group: "knitwear" })).toEqual([]);
  });

  it("lists recently used types without deleted items", () => {
    expect(recentCategoryIds(items)).toEqual([jeans.id, sweater.id]);
  });
});
