import { describe, expect, it } from "vitest";
import { wardrobeColorPalette } from "../../src/features/wardrobe/color-palette";
import {
  extractDominantColors,
  NoVisiblePixelsError,
} from "../../src/features/wardrobe/dominant-colors";
import en from "../../src/i18n/messages/en.json";
import ro from "../../src/i18n/messages/ro.json";

function pixels(
  ...runs: { rgba: [number, number, number, number]; count: number }[]
) {
  const result = new Uint8ClampedArray(
    runs.reduce((total, run) => total + run.count * 4, 0),
  );
  let offset = 0;
  for (const run of runs) {
    for (let index = 0; index < run.count; index += 1) {
      result.set(run.rgba, offset);
      offset += 4;
    }
  }
  return result;
}

describe("wardrobe color extraction", () => {
  it("ignores transparent pixels and normalizes visible colors", () => {
    const colors = extractDominantColors(
      pixels(
        { rgba: [25, 46, 85, 255], count: 70 },
        { rgba: [246, 247, 248, 255], count: 30 },
        { rgba: [255, 0, 0, 0], count: 100 },
      ),
    );
    expect(colors).toEqual([
      { paletteKey: "navy", hex: "#192e55", percentage: 70 },
      { paletteKey: "white", hex: "#f6f7f8", percentage: 30 },
    ]);
  });

  it("weights translucent pixels by their opacity", () => {
    const colors = extractDominantColors(
      pixels(
        { rgba: [255, 0, 0, 255], count: 1 },
        { rgba: [0, 0, 255, 128], count: 1 },
        { rgba: [0, 255, 0, 0], count: 10 },
      ),
    );
    expect(colors.map(({ paletteKey }) => paletteKey)).toEqual(["red", "blue"]);
    expect(colors[0].percentage).toBeCloseTo((255 / 383) * 100);
    expect(colors[1].percentage).toBeCloseTo((128 / 383) * 100);
    expect(colors[0].percentage + colors[1].percentage).toBe(100);
  });

  it("returns at most three stable, translated palette colors", () => {
    const input: { rgba: [number, number, number, number]; count: number }[] = [
      { rgba: [255, 0, 0, 255], count: 2 },
      { rgba: [0, 255, 0, 255], count: 2 },
      { rgba: [0, 0, 255, 255], count: 2 },
    ];
    const colors = extractDominantColors(pixels(...input));
    expect(colors.map(({ paletteKey }) => paletteKey).sort()).toEqual([
      "blue",
      "green",
      "red",
    ]);
    expect(extractDominantColors(pixels(...input.reverse()))).toEqual(colors);
    expect(colors.reduce((total, color) => total + color.percentage, 0)).toBe(
      100,
    );
    const keys = wardrobeColorPalette.map(({ key }) => key).sort();
    expect(Object.keys(en.WardrobeColors).sort()).toEqual(keys);
    expect(Object.keys(ro.WardrobeColors).sort()).toEqual(keys);
  });

  it("merges clusters that map to the same palette color", () => {
    const colors = extractDominantColors(
      pixels(
        { rgba: [216, 0, 0, 255], count: 1 },
        { rgba: [240, 0, 0, 255], count: 1 },
      ),
    );
    expect(colors).toEqual([
      { paletteKey: "red", hex: "#e40000", percentage: 100 },
    ]);
  });

  it("limits a multicolored image to three normalized suggestions", () => {
    const colors = extractDominantColors(
      pixels(
        { rgba: [255, 0, 0, 255], count: 40 },
        { rgba: [0, 255, 0, 255], count: 30 },
        { rgba: [0, 0, 255, 255], count: 20 },
        { rgba: [255, 255, 0, 255], count: 10 },
      ),
    );
    expect(colors).toHaveLength(3);
    expect(colors.every(({ percentage }) => percentage > 0)).toBe(true);
    expect(colors.reduce((total, color) => total + color.percentage, 0)).toBe(
      100,
    );
  });

  it.each([
    ["black", [0, 0, 0]],
    ["gray", [150, 150, 150]],
    ["white", [255, 255, 255]],
    ["beige", [235, 220, 195]],
    ["brown", [110, 65, 35]],
    ["red", [255, 0, 0]],
    ["orange", [255, 128, 0]],
    ["yellow", [255, 255, 0]],
    ["green", [0, 255, 0]],
    ["green", [40, 190, 60]],
    ["green", [0, 80, 0]],
    ["teal", [0, 128, 128]],
    ["blue", [0, 0, 255]],
    ["blue", [130, 180, 240]],
    ["denim", [100, 135, 165]],
    ["navy", [0, 0, 128]],
    ["navy", [15, 30, 55]],
    ["purple", [128, 0, 128]],
    ["pink", [255, 128, 192]],
  ] as const)(
    "maps a representative %s shade to its palette key",
    (key, rgb) => {
      expect(
        extractDominantColors(pixels({ rgba: [...rgb, 255], count: 1 }))[0]
          .paletteKey,
      ).toBe(key);
    },
  );

  it("requires manual color selection when no visible pixels exist", () => {
    expect(() => extractDominantColors(new Uint8Array())).toThrow(
      NoVisiblePixelsError,
    );
    expect(() =>
      extractDominantColors(pixels({ rgba: [1, 2, 3, 0], count: 2 })),
    ).toThrow(NoVisiblePixelsError);
    expect(() => extractDominantColors(new Uint8Array([0, 0, 0]))).toThrow(
      RangeError,
    );
  });
});
