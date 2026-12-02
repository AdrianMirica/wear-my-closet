import { wardrobeColorPalette, type WardrobeColorKey } from "./color-palette";

type Lab = { l: number; a: number; b: number };
type ColorPoint = {
  lab: Lab;
  red: number;
  green: number;
  blue: number;
  weight: number;
};
type ColorGroup = {
  paletteKey: WardrobeColorKey;
  red: number;
  green: number;
  blue: number;
  weight: number;
};

export type DominantColor = {
  paletteKey: WardrobeColorKey;
  hex: string;
  percentage: number;
};

export class NoVisiblePixelsError extends Error {
  constructor() {
    super("No visible pixels available for color extraction");
    this.name = "NoVisiblePixelsError";
  }
}

function linearChannel(value: number) {
  const channel = value / 255;
  return channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
}

function toOklab(red: number, green: number, blue: number): Lab {
  const r = linearChannel(red);
  const g = linearChannel(green);
  const b = linearChannel(blue);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function distanceSquared(left: Lab, right: Lab) {
  return (
    (left.l - right.l) ** 2 + (left.a - right.a) ** 2 + (left.b - right.b) ** 2
  );
}

function closestIndex(lab: Lab, centers: readonly Lab[]) {
  let closest = 0;
  let distance = distanceSquared(lab, centers[0]);
  for (let index = 1; index < centers.length; index += 1) {
    const next = distanceSquared(lab, centers[index]);
    if (next < distance) {
      closest = index;
      distance = next;
    }
  }
  return closest;
}

const paletteLabs = wardrobeColorPalette.flatMap(({ key, hex, samples }) =>
  [hex, ...samples].map((sample) => ({
    key,
    lab: toOklab(
      Number.parseInt(sample.slice(1, 3), 16),
      Number.parseInt(sample.slice(3, 5), 16),
      Number.parseInt(sample.slice(5, 7), 16),
    ),
  })),
);

const neutralPaletteLabs = paletteLabs.filter(
  ({ key }) => key === "black" || key === "gray" || key === "white",
);

function closestPaletteKey(lab: Lab): WardrobeColorKey {
  // Keep near-neutral colors from being named after a nearby muted hue.
  const candidates =
    Math.hypot(lab.a, lab.b) < 0.015 ? neutralPaletteLabs : paletteLabs;
  return candidates[
    closestIndex(
      lab,
      candidates.map((entry) => entry.lab),
    )
  ].key;
}

function colorPoints(pixels: Uint8Array | Uint8ClampedArray): ColorPoint[] {
  if (pixels.length % 4 !== 0) {
    throw new RangeError(
      "RGBA pixel data must contain four channels per pixel",
    );
  }

  const binCount = 32 ** 3;
  const weights = new Float64Array(binCount);
  const reds = new Float64Array(binCount);
  const greens = new Float64Array(binCount);
  const blues = new Float64Array(binCount);
  for (let index = 0; index < pixels.length; index += 4) {
    const red = pixels[index];
    const green = pixels[index + 1];
    const blue = pixels[index + 2];
    const alpha = pixels[index + 3];
    if (alpha === 0) continue;
    const bin = ((red >> 3) << 10) | ((green >> 3) << 5) | (blue >> 3);
    weights[bin] += alpha;
    reds[bin] += red * alpha;
    greens[bin] += green * alpha;
    blues[bin] += blue * alpha;
  }

  const points: ColorPoint[] = [];
  for (let index = 0; index < binCount; index += 1) {
    const weight = weights[index];
    if (!weight) continue;
    const red = reds[index] / weight;
    const green = greens[index] / weight;
    const blue = blues[index] / weight;
    points.push({ red, green, blue, weight, lab: toOklab(red, green, blue) });
  }
  if (!points.length) throw new NoVisiblePixelsError();
  return points;
}

function clusterCenters(points: readonly ColorPoint[]): Lab[] {
  const mostCommon = points.reduce((best, point) =>
    point.weight > best.weight ? point : best,
  );
  const centers = [mostCommon.lab];
  while (centers.length < 3) {
    let bestPoint: ColorPoint | undefined;
    let bestScore = 0;
    for (const point of points) {
      const nearest = centers[closestIndex(point.lab, centers)];
      const score = point.weight * distanceSquared(point.lab, nearest);
      if (score > bestScore) {
        bestScore = score;
        bestPoint = point;
      }
    }
    if (!bestPoint) break;
    centers.push(bestPoint.lab);
  }

  for (let iteration = 0; iteration < 20; iteration += 1) {
    const sums = centers.map(() => ({ l: 0, a: 0, b: 0, weight: 0 }));
    for (const point of points) {
      const sum = sums[closestIndex(point.lab, centers)];
      sum.l += point.lab.l * point.weight;
      sum.a += point.lab.a * point.weight;
      sum.b += point.lab.b * point.weight;
      sum.weight += point.weight;
    }
    let movement = 0;
    for (let index = 0; index < centers.length; index += 1) {
      const sum = sums[index];
      if (!sum.weight) continue;
      const next = {
        l: sum.l / sum.weight,
        a: sum.a / sum.weight,
        b: sum.b / sum.weight,
      };
      movement += distanceSquared(centers[index], next);
      centers[index] = next;
    }
    if (movement < 1e-12) break;
  }
  return centers;
}

function toHex(red: number, green: number, blue: number) {
  const channel = (value: number) =>
    Math.round(value).toString(16).padStart(2, "0");
  return `#${channel(red)}${channel(green)}${channel(blue)}`;
}

export function extractDominantColors(
  pixels: Uint8Array | Uint8ClampedArray,
): DominantColor[] {
  const points = colorPoints(pixels);
  const centers = clusterCenters(points);
  const clusters = centers.map(() => ({
    l: 0,
    a: 0,
    b: 0,
    red: 0,
    green: 0,
    blue: 0,
    weight: 0,
  }));
  for (const point of points) {
    const cluster = clusters[closestIndex(point.lab, centers)];
    cluster.l += point.lab.l * point.weight;
    cluster.a += point.lab.a * point.weight;
    cluster.b += point.lab.b * point.weight;
    cluster.red += point.red * point.weight;
    cluster.green += point.green * point.weight;
    cluster.blue += point.blue * point.weight;
    cluster.weight += point.weight;
  }

  const groups = new Map<WardrobeColorKey, ColorGroup>();
  for (const cluster of clusters) {
    if (!cluster.weight) continue;
    const lab = {
      l: cluster.l / cluster.weight,
      a: cluster.a / cluster.weight,
      b: cluster.b / cluster.weight,
    };
    const paletteKey = closestPaletteKey(lab);
    const group = groups.get(paletteKey) ?? {
      paletteKey,
      red: 0,
      green: 0,
      blue: 0,
      weight: 0,
    };
    group.red += cluster.red;
    group.green += cluster.green;
    group.blue += cluster.blue;
    group.weight += cluster.weight;
    groups.set(paletteKey, group);
  }

  const ordered = [...groups.values()].sort(
    (left, right) =>
      right.weight - left.weight ||
      (left.paletteKey < right.paletteKey
        ? -1
        : left.paletteKey > right.paletteKey
          ? 1
          : 0),
  );
  const total = ordered.reduce((sum, group) => sum + group.weight, 0);
  let remaining = 100;
  return ordered.map((group, index) => {
    const percentage =
      index === ordered.length - 1 ? remaining : (group.weight / total) * 100;
    remaining -= percentage;
    return {
      paletteKey: group.paletteKey,
      hex: toHex(
        group.red / group.weight,
        group.green / group.weight,
        group.blue / group.weight,
      ),
      percentage,
    };
  });
}
