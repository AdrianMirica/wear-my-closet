import { describe, expect, it } from "vitest";
import { inferItemSeason } from "../../src/features/wardrobe/season-rules";

describe("wardrobe season suggestions", () => {
  it.each([
    ["coat", [], 5, ["autumn", "winter"]],
    ["sweater", ["wool"], 4, ["autumn", "winter"]],
    ["sweater", ["cashmere"], 4, ["autumn", "winter"]],
    ["shirt", ["linen"], 1, ["spring", "summer"]],
    ["shorts", [], 1, ["spring", "summer"]],
    ["sandals", [], 1, ["spring", "summer"]],
    ["t-shirt", ["cotton"], 2, ["spring", "summer", "autumn", "winter"]],
  ] as const)(
    "infers %s with materials %j",
    (category, materials, warmth, seasons) => {
      expect(inferItemSeason({ category, materials })).toEqual({
        warmth,
        seasons,
        needsConfirmation: false,
      });
    },
  );

  it("marks incomplete material or sleeve-based suggestions for confirmation", () => {
    expect(inferItemSeason({ category: "sweater" })).toEqual({
      warmth: 3,
      seasons: ["spring", "autumn"],
      needsConfirmation: true,
    });
    expect(
      inferItemSeason({ category: "shirt", sleeveLength: "short" }),
    ).toEqual({
      warmth: 2,
      seasons: ["spring", "summer"],
      needsConfirmation: true,
    });
  });
});
