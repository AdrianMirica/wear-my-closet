import {
  allowsSleeveLength,
  materials as materialValues,
  occasions as occasionValues,
  patterns as patternValues,
  seasons as seasonValues,
  sleeveLengths,
  statuses,
  type Category,
  type CategoryCode,
  type ItemStatus,
  type Material,
  type Occasion,
  type Pattern,
  type Season,
  type SleeveLength,
} from "./attributes";
import { wardrobeColorPalette, type WardrobeColorKey } from "./color-palette";
import {
  parsePieceAdjust,
  type PieceAdjust,
} from "@/features/outfits/piece-adjust";
import { inferItemSeason } from "./season-rules";

export type ItemColor = {
  paletteKey: WardrobeColorKey;
  hex: string;
  percentage: number;
};

export type ItemDraft = {
  categoryId: string | null;
  colors: ItemColor[];
  materials: Material[];
  pattern: Pattern | null;
  sleeveLength: SleeveLength | null;
  seasons: Season[];
  warmth: number;
  seasonEdited: boolean;
  seasonNeedsConfirmation: boolean;
  occasions: Occasion[];
  status: ItemStatus;
  brand: string;
  size: string;
  price: string;
  purchasedAt: string;
  notes: string;
};

export type WardrobeItem = {
  id: string;
  categoryId: string;
  colors: ItemColor[];
  materials: Material[];
  pattern: Pattern | null;
  sleeveLength: SleeveLength | null;
  seasons: Season[];
  warmth: number;
  occasions: Occasion[];
  status: ItemStatus;
  brand: string | null;
  size: string | null;
  price: number | null;
  purchasedAt: string | null;
  notes: string | null;
  imageVersionId: string;
  imageThumb: string;
  imageCutout: string;
  imageOriginal: string | null;
  imageIsCutout: boolean;
  imageHash: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  deletedAt: string | null;
  anchorAdjust: PieceAdjust | null;
};

export const itemColumns =
  "id, category_id, colors, materials, pattern, sleeve_length, seasons, warmth, occasions, status, brand, size, price, purchased_at, notes, image_version_id, image_thumb, image_cutout, image_original, image_is_cutout, image_hash, anchor_adjust, archived_at, created_at, updated_at, version, deleted_at";

export type DraftProblem = "category" | "colors" | "seasons" | "price" | "date";

const maxTextLength = { brand: 80, size: 40, notes: 1000 } as const;
const paletteKeys = new Set<string>(wardrobeColorPalette.map(({ key }) => key));

export function emptyDraft(colors: ItemColor[] = []): ItemDraft {
  return {
    categoryId: null,
    colors: normalizeColors(colors),
    materials: [],
    pattern: null,
    sleeveLength: null,
    seasons: [],
    warmth: 3,
    seasonEdited: false,
    seasonNeedsConfirmation: true,
    occasions: [],
    status: "available",
    brand: "",
    size: "",
    price: "",
    purchasedAt: "",
    notes: "",
  };
}

export function draftFromItem(item: WardrobeItem): ItemDraft {
  return {
    categoryId: item.categoryId,
    colors: item.colors,
    materials: item.materials,
    pattern: item.pattern,
    sleeveLength: item.sleeveLength,
    seasons: item.seasons,
    warmth: item.warmth,
    // Saved values are treated as confirmed, so editing other attributes
    // never replaces them with a new rule-based suggestion.
    seasonEdited: true,
    seasonNeedsConfirmation: false,
    occasions: item.occasions,
    status: item.status,
    brand: item.brand ?? "",
    size: item.size ?? "",
    price: item.price === null ? "" : String(item.price),
    purchasedAt: item.purchasedAt ?? "",
    notes: item.notes ?? "",
  };
}

export function categorySeasonCode(
  category: Category,
  categories: ReadonlyMap<string, Category>,
): CategoryCode | null {
  if (category.code) return category.code;
  return category.templateId
    ? (categories.get(category.templateId)?.code ?? null)
    : null;
}

export function withSeasonSuggestion(
  draft: ItemDraft,
  categories: ReadonlyMap<string, Category>,
): ItemDraft {
  if (draft.seasonEdited || !draft.categoryId) return draft;
  const category = categories.get(draft.categoryId);
  const code = category && categorySeasonCode(category, categories);
  if (!code) return draft;
  const suggestion = inferItemSeason({
    category: code,
    materials: draft.materials,
    sleeveLength: draft.sleeveLength ?? undefined,
  });
  return {
    ...draft,
    seasons: [...suggestion.seasons],
    warmth: suggestion.warmth,
    seasonNeedsConfirmation: suggestion.needsConfirmation,
  };
}

export function selectCategory(
  draft: ItemDraft,
  category: Category,
  categories: ReadonlyMap<string, Category>,
): ItemDraft {
  return withSeasonSuggestion(
    {
      ...draft,
      categoryId: category.id,
      sleeveLength: allowsSleeveLength(category.zone)
        ? draft.sleeveLength
        : null,
    },
    categories,
  );
}

export function normalizeColors(colors: readonly ItemColor[]): ItemColor[] {
  const limited = colors.slice(0, 3);
  const total = limited.reduce((sum, color) => sum + color.percentage, 0);
  if (!limited.length) return [];
  let remaining = 100;
  return limited.map((color, index) => {
    const share =
      index === limited.length - 1
        ? remaining
        : total > 0
          ? Math.round((color.percentage / total) * 1000) / 10
          : Math.round((100 / limited.length) * 10) / 10;
    remaining = Math.round((remaining - share) * 10) / 10;
    return { ...color, percentage: Math.max(0, share) };
  });
}

export function toggleColor(
  colors: readonly ItemColor[],
  key: WardrobeColorKey,
): ItemColor[] {
  if (colors.some((color) => color.paletteKey === key)) {
    return normalizeColors(colors.filter((color) => color.paletteKey !== key));
  }
  if (colors.length >= 3) return [...colors];
  const swatch = wardrobeColorPalette.find((color) => color.key === key);
  if (!swatch) return [...colors];
  const share = colors.length ? 100 / (colors.length + 1) : 100;
  return normalizeColors([
    ...colors.map((color) => ({
      ...color,
      percentage: (color.percentage * (100 - share)) / 100,
    })),
    { paletteKey: key, hex: swatch.hex, percentage: share },
  ]);
}

export function validateDraft(
  draft: ItemDraft,
  categories: ReadonlyMap<string, Category>,
): DraftProblem[] {
  const problems: DraftProblem[] = [];
  if (!draft.categoryId || !categories.has(draft.categoryId)) {
    problems.push("category");
  }
  if (draft.colors.length < 1 || draft.colors.length > 3) {
    problems.push("colors");
  }
  if (!draft.seasons.length) problems.push("seasons");
  if (draft.price.trim() && parsePrice(draft.price) === null) {
    problems.push("price");
  }
  if (
    draft.purchasedAt &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(draft.purchasedAt) ||
      Number.isNaN(Date.parse(draft.purchasedAt)))
  ) {
    problems.push("date");
  }
  return problems;
}

function parsePrice(value: string) {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(normalized)) return null;
  return Number(normalized);
}

function optionalText(value: string, limit: number) {
  const trimmed = value.trim().slice(0, limit);
  return trimmed || null;
}

export function draftToColumns(
  draft: ItemDraft,
  categories: ReadonlyMap<string, Category>,
) {
  if (validateDraft(draft, categories).length) {
    throw new Error("The item draft is incomplete.");
  }
  const category = categories.get(draft.categoryId!)!;
  return {
    category_id: category.id,
    colors: normalizeColors(draft.colors),
    materials: draft.materials,
    pattern: draft.pattern,
    sleeve_length: allowsSleeveLength(category.zone)
      ? draft.sleeveLength
      : null,
    seasons: seasonValues.filter((season) => draft.seasons.includes(season)),
    warmth: Math.min(5, Math.max(1, Math.round(draft.warmth))),
    occasions: draft.occasions,
    status: draft.status,
    brand: optionalText(draft.brand, maxTextLength.brand),
    size: optionalText(draft.size, maxTextLength.size),
    price: draft.price.trim() ? parsePrice(draft.price) : null,
    purchased_at: draft.purchasedAt || null,
    notes: optionalText(draft.notes, maxTextLength.notes),
  };
}

function stringArray<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is T => allowed.includes(entry as T))
    : [];
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]) {
  return allowed.includes(value as T) ? (value as T) : null;
}

function nullableString(value: unknown) {
  return typeof value === "string" ? value : null;
}

function parseColors(value: unknown): ItemColor[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const { paletteKey, hex, percentage } = entry as Record<string, unknown>;
    return typeof paletteKey === "string" &&
      paletteKeys.has(paletteKey) &&
      typeof hex === "string" &&
      typeof percentage === "number"
      ? [{ paletteKey: paletteKey as WardrobeColorKey, hex, percentage }]
      : [];
  });
}

export function parseItemRow(row: unknown): WardrobeItem | null {
  if (!row || typeof row !== "object") return null;
  const value = row as Record<string, unknown>;
  const status = oneOf(value.status, statuses);
  if (
    typeof value.id !== "string" ||
    typeof value.category_id !== "string" ||
    typeof value.image_thumb !== "string" ||
    typeof value.image_cutout !== "string" ||
    typeof value.image_version_id !== "string" ||
    typeof value.image_hash !== "string" ||
    typeof value.created_at !== "string" ||
    typeof value.updated_at !== "string" ||
    typeof value.warmth !== "number" ||
    !status
  ) {
    return null;
  }
  const price =
    typeof value.price === "number"
      ? value.price
      : typeof value.price === "string" && value.price
        ? Number(value.price)
        : null;
  return {
    id: value.id,
    categoryId: value.category_id,
    colors: parseColors(value.colors),
    materials: stringArray(value.materials, materialValues),
    pattern: oneOf(value.pattern, patternValues),
    sleeveLength: oneOf(value.sleeve_length, sleeveLengths),
    seasons: stringArray(value.seasons, seasonValues),
    warmth: value.warmth,
    occasions: stringArray(value.occasions, occasionValues),
    status,
    brand: nullableString(value.brand),
    size: nullableString(value.size),
    price: price !== null && Number.isFinite(price) ? price : null,
    purchasedAt: nullableString(value.purchased_at),
    notes: nullableString(value.notes),
    imageVersionId: value.image_version_id,
    imageThumb: value.image_thumb,
    imageCutout: value.image_cutout,
    imageOriginal: nullableString(value.image_original),
    imageIsCutout: value.image_is_cutout === true,
    imageHash: value.image_hash,
    archivedAt: nullableString(value.archived_at),
    createdAt: value.created_at,
    updatedAt: value.updated_at,
    version: typeof value.version === "number" ? value.version : 1,
    deletedAt: nullableString(value.deleted_at),
    anchorAdjust: parsePieceAdjust(value.anchor_adjust),
  };
}
