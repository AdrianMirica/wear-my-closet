import type { Zone } from "@/features/wardrobe/attributes";

export type MannequinSettings = {
  bodyType?: unknown;
  heightCm?: unknown;
  build?: unknown;
  skinTone?: unknown;
};

export type AnchorBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export const mannequinViewBox = { width: 240, height: 600 } as const;

const skinColors = {
  light: "#e6bca7",
  medium: "#b77e61",
  dark: "#754a37",
} as const;

export function calculateMannequin(settings: MannequinSettings) {
  const heightCm =
    typeof settings.heightCm === "number" && Number.isFinite(settings.heightCm)
      ? Math.min(250, Math.max(80, settings.heightCm))
      : 170;
  const height = 440 + ((heightCm - 80) / 170) * 120;
  const centerX = mannequinViewBox.width / 2;
  const bottom = mannequinViewBox.height - 14;
  const top = bottom - height;
  const headRadius = height * 0.045;
  const bodyType = settings.bodyType;
  const build =
    settings.build === "slim" ? 0.86 : settings.build === "full" ? 1.18 : 1;
  const shoulder =
    (bodyType === "feminine" ? 34 : bodyType === "masculine" ? 40 : 37) * build;
  const waist =
    (bodyType === "feminine" ? 24 : bodyType === "masculine" ? 29 : 27) * build;
  const hip =
    (bodyType === "feminine" ? 37 : bodyType === "masculine" ? 32 : 35) * build;
  const shoulderY = top + height * 0.16;
  const waistY = top + height * 0.39;
  const hipY = top + height * 0.48;
  const handY = top + height * 0.55;
  const kneeY = top + height * 0.73;
  const ankleY = bottom - height * 0.05;
  const upperX = centerX - shoulder - 18;
  const upperY = shoulderY - 5;
  const lowerX = centerX - hip - 6;

  const anchors: Record<Zone, AnchorBox> = {
    head: {
      x: centerX - headRadius * 1.35,
      y: top - 4,
      width: headRadius * 2.7,
      height: headRadius * 2,
    },
    face: {
      x: centerX - headRadius,
      y: top + headRadius * 0.65,
      width: headRadius * 2,
      height: headRadius,
    },
    neck: {
      x: centerX - headRadius * 0.8,
      y: top + headRadius * 1.8,
      width: headRadius * 1.6,
      height: height * 0.12,
    },
    upper: {
      x: upperX,
      y: upperY,
      width: (shoulder + 18) * 2,
      height: hipY - upperY + height * 0.04,
    },
    waist: {
      x: centerX - waist - 5,
      y: waistY - height * 0.04,
      width: (waist + 5) * 2,
      height: height * 0.08,
    },
    hands: {
      x: centerX - shoulder - 22,
      y: handY - height * 0.06,
      width: (shoulder + 22) * 2,
      height: height * 0.1,
    },
    lower: {
      x: lowerX,
      y: waistY,
      width: (hip + 6) * 2,
      height: ankleY - waistY,
    },
    whole: {
      x: Math.min(upperX, lowerX),
      y: upperY,
      width: Math.max(shoulder + 18, hip + 6) * 2,
      height: ankleY - upperY,
    },
    feet: {
      x: centerX - hip - 10,
      y: ankleY - 4,
      width: (hip + 10) * 2,
      height: bottom - ankleY + 4,
    },
    global: {
      x: centerX + shoulder + 15,
      y: waistY,
      width: mannequinViewBox.width - (centerX + shoulder + 15),
      height: height * 0.2,
    },
  };
  const skinColor =
    settings.skinTone === "light" ||
    settings.skinTone === "medium" ||
    settings.skinTone === "dark"
      ? skinColors[settings.skinTone]
      : "#b9aea3";

  return {
    anchors,
    ankleY,
    bottom,
    centerX,
    handY,
    headRadius,
    height,
    hip,
    hipY,
    kneeY,
    shoulder,
    shoulderY,
    skinColor,
    top,
    waist,
    waistY,
  };
}

export type MannequinShapes = {
  fill: string;
  head: { cx: number; cy: number; r: number };
  paths: { id: string; d: string }[];
};

// Shared by the SVG preview and the canvas export, so both draw the same
// silhouette.
export function mannequinShapes(
  figure: ReturnType<typeof calculateMannequin>,
): MannequinShapes {
  const {
    ankleY,
    bottom,
    centerX: x,
    handY,
    headRadius: head,
    height,
    hip,
    hipY,
    kneeY,
    shoulder,
    shoulderY,
    skinColor,
    top,
    waist,
    waistY,
  } = figure;
  const leg = (side: 1 | -1) =>
    `M ${x + side * (hip - 4)} ${hipY}
      Q ${x + side * (hip + 2)} ${hipY + height * 0.08} ${x + side * hip * 0.75} ${kneeY}
      L ${x + side * hip * 0.6} ${ankleY}
      Q ${x + side * hip * 0.8} ${bottom - 2} ${x + side * (hip + 3)} ${bottom}
      L ${x + side * 6} ${bottom}
      L ${x + side * 7} ${ankleY}
      L ${x + side * 5} ${kneeY}
      L ${x} ${hipY + height * 0.02}
      Z`;
  const arm = (side: 1 | -1) =>
    `M ${x + side * (shoulder - 7)} ${shoulderY}
      Q ${x + side * (shoulder + 10)} ${shoulderY + 2} ${x + side * (shoulder + 12)} ${waistY - 8}
      L ${x + side * (hip + 14)} ${handY - 7}
      Q ${x + side * (hip + 15)} ${handY + 9} ${x + side * (hip + 5)} ${handY + 9}
      L ${x + side * (waist - 2)} ${waistY + 3}
      L ${x + side * (shoulder - 15)} ${shoulderY + 12}
      Z`;
  return {
    fill: skinColor,
    head: { cx: x, cy: top + head + 2, r: head },
    paths: [
      { id: "left-leg", d: leg(-1) },
      { id: "right-leg", d: leg(1) },
      { id: "left-arm", d: arm(-1) },
      { id: "right-arm", d: arm(1) },
      {
        id: "torso",
        d: `M ${x - head * 0.45} ${top + head * 1.8}
          L ${x - head * 0.5} ${shoulderY - 8}
          Q ${x - shoulder + 2} ${shoulderY - 5} ${x - shoulder} ${shoulderY + 4}
          Q ${x - shoulder + 5} ${waistY - 15} ${x - waist} ${waistY}
          L ${x - hip} ${hipY}
          Q ${x} ${hipY + height * 0.08} ${x + hip} ${hipY}
          L ${x + waist} ${waistY}
          Q ${x + shoulder - 5} ${waistY - 15} ${x + shoulder} ${shoulderY + 4}
          Q ${x + shoulder - 2} ${shoulderY - 5} ${x + head * 0.5} ${shoulderY - 8}
          L ${x + head * 0.45} ${top + head * 1.8}
          Z`,
      },
    ],
  };
}
