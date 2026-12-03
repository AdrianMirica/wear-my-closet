import { describe, expect, it } from "vitest";
import { calculateMannequin } from "../../src/features/outfits/mannequin-geometry";
import {
  compositionSize,
  containIn,
  layoutOutfitPieces,
  outfitThumbnailDimension,
} from "../../src/features/outfits/outfit-composition";
import {
  adjustToJson,
  effectiveAdjust,
  parsePieceAdjust,
} from "../../src/features/outfits/piece-adjust";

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

  it("moves and scales a piece relative to its anchor box", () => {
    const shirt = { itemId: "shirt", zone: "upper" as const, layerIndex: 1 };
    const [piece] = layoutOutfitPieces([shirt], anchors, () => ({
      x: 0.1,
      y: -0.2,
      scale: 1.5,
    }));
    const box = anchors.upper;

    expect(piece.anchor).toEqual(box);
    expect(piece.box.width).toBeCloseTo(box.width * 1.5);
    expect(piece.box.height).toBeCloseTo(box.height * 1.5);
    // The centre moves by the offset, in fractions of the box size.
    expect(piece.box.x + piece.box.width / 2).toBeCloseTo(
      box.x + box.width / 2 + box.width * 0.1,
    );
    expect(piece.box.y + piece.box.height / 2).toBeCloseTo(
      box.y + box.height / 2 - box.height * 0.2,
    );
  });

  it("prefers the outfit override over the item adjustment", () => {
    const item = { x: 0.2, y: 0, scale: 1.2 };

    expect(effectiveAdjust({}, item)).toEqual(item);
    expect(effectiveAdjust({ x: 0, y: 0, scale: 1 }, item)).toEqual({
      x: 0,
      y: 0,
      scale: 1,
    });
    expect(effectiveAdjust(undefined, null)).toEqual({ x: 0, y: 0, scale: 1 });
  });

  it("clamps stored adjustments and keeps the identity override explicit", () => {
    expect(parsePieceAdjust({ x: 5, y: -0.12345, scale: 10 })).toEqual({
      x: 0.75,
      y: -0.123,
      scale: 2.5,
    });
    expect(parsePieceAdjust({ x: 1 })).toBeNull();
    expect(adjustToJson({ x: 0, y: 0, scale: 1 })).toEqual({});
    expect(adjustToJson({ x: 0, y: 0, scale: 1 }, true)).toEqual({
      x: 0,
      y: 0,
      scale: 1,
    });
  });
});
