import { describe, expect, it } from "vitest";
import { calculateMannequin } from "../../src/features/outfits/mannequin-geometry";
import {
  compositionSize,
  containIn,
  layoutOutfitPieces,
  outfitThumbnailDimension,
} from "../../src/features/outfits/outfit-composition";

describe("outfit composition", () => {
  const { anchors } = calculateMannequin({});

  it("draws pieces bottom to top and splits a shared accessory zone", () => {
    const placed = layoutOutfitPieces(
      [
        { itemId: "necklace-b", zone: "neck", layerIndex: 0, position: 1 },
        { itemId: "jacket", zone: "upper", layerIndex: 2 },
        { itemId: "necklace-a", zone: "neck", layerIndex: 0, position: 0 },
        { itemId: "shirt", zone: "upper", layerIndex: 1 },
      ],
      anchors,
    );

    expect(placed.map(({ slot }) => slot.itemId)).toEqual([
      "shirt",
      "jacket",
      "necklace-a",
      "necklace-b",
    ]);
    expect(placed[0].box).toEqual(anchors.upper);
    expect(placed[1].box).toEqual(anchors.upper);
    const half = anchors.neck.width / 2;
    expect(placed[2].box).toMatchObject({ x: anchors.neck.x, width: half });
    expect(placed[3].box).toMatchObject({
      x: anchors.neck.x + half,
      width: half,
    });
  });

  it("fits an image inside its box like object-fit: contain", () => {
    const box = { x: 10, y: 20, width: 100, height: 200 };

    expect(containIn(box, 400, 200)).toEqual({
      x: 10,
      y: 95,
      width: 100,
      height: 50,
    });
    expect(containIn(box, 0, 200)).toBeNull();
  });

  it("keeps the thumbnail's longest side within 400 px", () => {
    const size = compositionSize(outfitThumbnailDimension);

    expect(Math.max(size.width, size.height)).toBe(400);
    expect(size.width / size.height).toBeCloseTo(240 / 600);
  });
});
