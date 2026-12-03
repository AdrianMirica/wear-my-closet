import { describe, expect, it } from "vitest";
import {
  calculateMannequin,
  mannequinViewBox,
} from "../../src/features/outfits/mannequin-geometry";

describe("mannequin geometry", () => {
  it("adapts the figure and clothing anchors to height, body type and build", () => {
    const feminine = calculateMannequin({
      bodyType: "feminine",
      heightCm: 170,
      build: "medium",
    });
    const masculine = calculateMannequin({
      bodyType: "masculine",
      heightCm: 170,
      build: "medium",
    });
    const taller = calculateMannequin({
      bodyType: "feminine",
      heightCm: 190,
      build: "medium",
    });
    const fuller = calculateMannequin({
      bodyType: "feminine",
      heightCm: 170,
      build: "full",
    });

    expect(masculine.anchors.upper.width).toBeGreaterThan(
      feminine.anchors.upper.width,
    );
    expect(feminine.anchors.lower.width).toBeGreaterThan(
      masculine.anchors.lower.width,
    );
    expect(taller.anchors.upper.y).toBeLessThan(feminine.anchors.upper.y);
    expect(taller.anchors.whole.height).toBeGreaterThan(
      feminine.anchors.whole.height,
    );
    expect(fuller.anchors.upper.width).toBeGreaterThan(
      feminine.anchors.upper.width,
    );
  });

  it("keeps all anchors inside the canvas for supported profile values", () => {
    for (const heightCm of [80, 170, 250]) {
      for (const bodyType of ["feminine", "masculine", ""]) {
        for (const build of ["slim", "medium", "full"]) {
          const figure = calculateMannequin({ heightCm, bodyType, build });
          for (const box of Object.values(figure.anchors)) {
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.y).toBeGreaterThanOrEqual(0);
            expect(box.width).toBeGreaterThan(0);
            expect(box.height).toBeGreaterThan(0);
            expect(box.x + box.width).toBeLessThanOrEqual(
              mannequinViewBox.width,
            );
            expect(box.y + box.height).toBeLessThanOrEqual(
              mannequinViewBox.height,
            );
          }
        }
      }
    }
  });

  it("uses the chosen skin tone and a stable approximation for unset values", () => {
    expect(calculateMannequin({ skinTone: "light" }).skinColor).not.toBe(
      calculateMannequin({ skinTone: "dark" }).skinColor,
    );
    expect(calculateMannequin({ heightCm: null }).height).toBe(
      calculateMannequin({ heightCm: 170 }).height,
    );
  });
});
