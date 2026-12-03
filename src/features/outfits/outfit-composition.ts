import type { Zone } from "@/features/wardrobe/attributes";
import { orderOutfitLayers, type OutfitSlot } from "./outfit-builder";
import {
  mannequinViewBox,
  type AnchorBox,
  type MannequinShapes,
} from "./mannequin-geometry";
import { adjustBox, identityAdjust, type PieceAdjust } from "./piece-adjust";

export type PlacedPiece<T extends OutfitSlot = OutfitSlot> = {
  slot: T;
  // Where the piece is drawn, after its manual adjustment.
  box: AnchorBox;
  // The automatic placement the adjustment is relative to.
  anchor: AnchorBox;
};

export type CompositionScene = {
  background: string;
  mannequin: MannequinShapes;
  // Boxes in mannequin view-box units, in drawing order.
  boxes: AnchorBox[];
};

// Matches the app background so the export looks like the preview.
export const compositionBackground = "#fbf7ee";
export const exportHeight = 1200;
export const outfitThumbnailDimension = 400;

// Pieces are drawn bottom to top. Several accessories in one zone share its
// box side by side.
export function layoutOutfitPieces<T extends OutfitSlot>(
  slots: readonly T[],
  anchors: Readonly<Record<Zone, AnchorBox>>,
  adjustOf: (slot: T) => PieceAdjust = () => identityAdjust,
): PlacedPiece<T>[] {
  const ordered = orderOutfitLayers(slots);
  const counts = new Map<Zone, number>();
  for (const slot of ordered) {
    counts.set(slot.zone, (counts.get(slot.zone) ?? 0) + 1);
  }
  const seen = new Map<Zone, number>();
  return ordered.map((slot) => {
    const box = anchors[slot.zone];
    const count = counts.get(slot.zone) ?? 1;
    const order = seen.get(slot.zone) ?? 0;
    seen.set(slot.zone, order + 1);
    const accessory = slot.layerIndex === 0 && slot.zone !== "lower";
    const width = box.width / count;
    const anchor =
      accessory && count > 1
        ? { ...box, x: box.x + width * order, width }
        : box;
    return { slot, anchor, box: adjustBox(anchor, adjustOf(slot)) };
  });
}

// Same placement as CSS `object-fit: contain`, centred in the box.
export function containIn(box: AnchorBox, width: number, height: number) {
  if (width <= 0 || height <= 0) return null;
  const scale = Math.min(box.width / width, box.height / height);
  const drawnWidth = width * scale;
  const drawnHeight = height * scale;
  return {
    x: box.x + (box.width - drawnWidth) / 2,
    y: box.y + (box.height - drawnHeight) / 2,
    width: drawnWidth,
    height: drawnHeight,
  };
}

export function compositionSize(maxDimension: number) {
  const scale =
    maxDimension / Math.max(mannequinViewBox.width, mannequinViewBox.height);
  return {
    scale,
    width: Math.round(mannequinViewBox.width * scale),
    height: Math.round(mannequinViewBox.height * scale),
  };
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Drawable = { width: number; height: number } & CanvasImageSource;

export function drawComposition(
  context: Context2D,
  scene: CompositionScene,
  images: readonly Drawable[],
  scale: number,
) {
  context.save();
  context.fillStyle = scene.background;
  context.fillRect(
    0,
    0,
    mannequinViewBox.width * scale,
    mannequinViewBox.height * scale,
  );
  context.scale(scale, scale);
  context.fillStyle = scene.mannequin.fill;
  const { head } = scene.mannequin;
  context.beginPath();
  context.arc(head.cx, head.cy, head.r, 0, Math.PI * 2);
  context.fill();
  for (const path of scene.mannequin.paths) context.fill(new Path2D(path.d));
  context.imageSmoothingQuality = "high";
  scene.boxes.forEach((box, index) => {
    const image = images[index];
    const target = image && containIn(box, image.width, image.height);
    if (target) {
      context.drawImage(image, target.x, target.y, target.width, target.height);
    }
  });
  context.restore();
}
