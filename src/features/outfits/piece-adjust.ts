import type { AnchorBox } from "./mannequin-geometry";

// A manual correction of where a piece sits in its anchor box. Offsets are
// fractions of the box size and scale multiplies it, so the same adjustment
// gives the same placement at any preview or export size.
export type PieceAdjust = { x: number; y: number; scale: number };

export const identityAdjust: PieceAdjust = { x: 0, y: 0, scale: 1 };

const offsetLimit = 0.75;
const scaleLimits = { min: 0.4, max: 2.5 } as const;

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

export function clampAdjust(adjust: PieceAdjust): PieceAdjust {
  const clamp = (value: number, min: number, max: number) =>
    round(Math.min(max, Math.max(min, Number.isFinite(value) ? value : 0)));
  return {
    x: clamp(adjust.x, -offsetLimit, offsetLimit),
    y: clamp(adjust.y, -offsetLimit, offsetLimit),
    scale: clamp(
      Number.isFinite(adjust.scale) ? adjust.scale : 1,
      scaleLimits.min,
      scaleLimits.max,
    ),
  };
}

export function isIdentity(adjust: PieceAdjust) {
  return adjust.x === 0 && adjust.y === 0 && adjust.scale === 1;
}

// Reads `item.anchor_adjust` or `outfit_item.transform`; an empty or invalid
// object means "no adjustment".
export function parsePieceAdjust(value: unknown): PieceAdjust | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { x, y, scale } = value as Record<string, unknown>;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof scale !== "number"
  ) {
    return null;
  }
  return clampAdjust({ x, y, scale });
}

// Item defaults store the identity as `{}`. An outfit override keeps it
// explicitly, because it must win over the item's own adjustment.
export function adjustToJson(
  adjust: PieceAdjust,
  keepIdentity = false,
): Record<string, number> {
  const value = clampAdjust(adjust);
  return isIdentity(value) && !keepIdentity
    ? {}
    : { x: value.x, y: value.y, scale: value.scale };
}

export function effectiveAdjust(
  outfitOverride: unknown,
  itemDefault: PieceAdjust | null | undefined,
): PieceAdjust {
  return parsePieceAdjust(outfitOverride) ?? itemDefault ?? identityAdjust;
}

// The box is scaled around its centre, then moved.
export function adjustBox(box: AnchorBox, adjust: PieceAdjust): AnchorBox {
  const width = box.width * adjust.scale;
  const height = box.height * adjust.scale;
  return {
    x: box.x + (box.width - width) / 2 + adjust.x * box.width,
    y: box.y + (box.height - height) / 2 + adjust.y * box.height,
    width,
    height,
  };
}
