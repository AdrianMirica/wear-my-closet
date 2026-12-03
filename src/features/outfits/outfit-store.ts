import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import type { Occasion, Season, Zone } from "@/features/wardrobe/attributes";
import { occasions, seasons } from "@/features/wardrobe/attributes";
import {
  alreadyExists,
  check,
  WardrobeNetworkError,
  wardrobeBucket,
} from "@/features/wardrobe/wardrobe-store";
import type { OutfitSlot } from "./outfit-builder";
import type { MannequinSettings } from "./mannequin-geometry";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;
type Row = Record<string, unknown>;

const outfitColumns =
  "id, name, occasions, seasons, is_favorite, updated_at, version, deleted_at, thumbnail, outfit_item(item_id, zone, layer_index, position, transform, deleted_at)";
const pageSize = 200;

export type BuilderMode = "guided" | "free";

export type CreatorProfile = {
  mannequin: MannequinSettings;
  mode: BuilderMode;
  preferences: Record<string, unknown>;
};

// A saved slot whose item was deleted keeps its place with a null item.
export type SavedSlot = Omit<OutfitSlot, "itemId"> & { itemId: string | null };

export type SavedOutfit = {
  id: string;
  name: string | null;
  occasions: Occasion[];
  seasons: Season[];
  isFavorite: boolean;
  updatedAt: string;
  // Null for an outfit created on this device that has not reached the server.
  version: number | null;
  thumbnail: string | null;
  slots: SavedSlot[];
};

export type OutfitDetails = {
  name: string;
  occasions: Occasion[];
  seasons: Season[];
  isFavorite: boolean;
};

const zones = new Set<string>([
  "upper",
  "lower",
  "whole",
  "feet",
  "head",
  "face",
  "neck",
  "waist",
  "hands",
  "global",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function parseCreatorProfile(row: unknown): CreatorProfile {
  const profile = isRecord(row) ? row : {};
  const preferences = isRecord(profile.preferences) ? profile.preferences : {};
  return {
    mannequin: isRecord(profile.mannequin_config)
      ? profile.mannequin_config
      : {},
    mode: preferences.outfitBuilderMode === "free" ? "free" : "guided",
    preferences,
  };
}

export async function loadCreatorProfile(
  supabase: Supabase,
  userId: string,
): Promise<CreatorProfile> {
  const { data, error } = await supabase
    .from("profile")
    .select("mannequin_config, preferences")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  return parseCreatorProfile(data);
}

export async function saveBuilderMode(
  supabase: Supabase,
  userId: string,
  mode: BuilderMode,
) {
  const { data, error } = await supabase
    .from("profile")
    .select("preferences")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return;
  const preferences = isRecord(data.preferences) ? data.preferences : {};
  const { error: updateError } = await supabase
    .from("profile")
    .update({ preferences: { ...preferences, outfitBuilderMode: mode } })
    .eq("id", userId);
  if (updateError) throw updateError;
}

function parseSlot(row: unknown): SavedSlot | null {
  if (!isRecord(row)) return null;
  if (
    typeof row.zone !== "string" ||
    !zones.has(row.zone) ||
    typeof row.layer_index !== "number" ||
    typeof row.position !== "number" ||
    (row.item_id !== null && typeof row.item_id !== "string")
  ) {
    return null;
  }
  const transform = isRecord(row.transform)
    ? Object.fromEntries(
        Object.entries(row.transform).filter(
          (entry): entry is [string, number] =>
            typeof entry[1] === "number" && Number.isFinite(entry[1]),
        ),
      )
    : {};
  return {
    itemId: row.item_id,
    zone: row.zone as Zone,
    layerIndex: row.layer_index,
    position: row.position,
    ...(Object.keys(transform).length ? { transform } : {}),
  };
}

export function parseOutfit(row: unknown): SavedOutfit | null {
  if (!isRecord(row) || typeof row.id !== "string") return null;
  const slots = Array.isArray(row.outfit_item)
    ? row.outfit_item.flatMap((slot) =>
        isRecord(slot) && slot.deleted_at === null
          ? (parseSlot(slot) ?? [])
          : [],
      )
    : [];
  const savedOccasions: unknown[] = Array.isArray(row.occasions)
    ? row.occasions
    : [];
  const savedSeasons: unknown[] = Array.isArray(row.seasons) ? row.seasons : [];
  return {
    id: row.id,
    name: typeof row.name === "string" ? row.name : null,
    occasions: occasions.filter((value) => savedOccasions.includes(value)),
    seasons: seasons.filter((value) => savedSeasons.includes(value)),
    isFavorite: row.is_favorite === true,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : "",
    version: typeof row.version === "number" ? row.version : null,
    thumbnail: typeof row.thumbnail === "string" ? row.thumbnail : null,
    slots,
  };
}

export function byRecent(a: SavedOutfit, b: SavedOutfit) {
  return (
    b.updatedAt.localeCompare(a.updatedAt) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export async function fetchOutfitRows(supabase: Supabase): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += pageSize) {
    const data = check(
      await supabase
        .from("outfit")
        .select(outfitColumns)
        .is("deleted_at", null)
        .order("updated_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, from + pageSize - 1),
    ) as Row[] | null;
    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) return rows;
  }
}

// Includes deleted outfits so the cache can drop them; keyset pagination on
// (updated_at, id) keeps rows changed during the pass from being skipped.
export async function fetchOutfitRowsSince(
  supabase: Supabase,
  since: string,
): Promise<{ rows: Row[]; cursor: string | null }> {
  const rows: Row[] = [];
  let after: { updatedAt: string; id: string } | null = null;
  for (;;) {
    let query = supabase.from("outfit").select(outfitColumns);
    query = after
      ? query.or(
          `updated_at.gt."${after.updatedAt}",and(updated_at.eq."${after.updatedAt}",id.gt.${after.id})`,
        )
      : query.gte("updated_at", since);
    const data = check(
      await query
        .order("updated_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(pageSize),
    ) as Row[] | null;
    const page = data ?? [];
    rows.push(...page);
    const last = page.at(-1);
    if (last && typeof last.updated_at === "string") {
      after = { updatedAt: last.updated_at, id: String(last.id) };
    }
    if (page.length < pageSize) {
      return { rows, cursor: after?.updatedAt ?? null };
    }
  }
}

export async function fetchOutfitRow(
  supabase: Supabase,
  id: string,
): Promise<Row | null> {
  return check(
    await supabase
      .from("outfit")
      .select(outfitColumns)
      .eq("id", id)
      .maybeSingle(),
  ) as Row | null;
}

export async function loadOutfits(supabase: Supabase): Promise<SavedOutfit[]> {
  return (await fetchOutfitRows(supabase)).flatMap(
    (row) => parseOutfit(row) ?? [],
  );
}

export async function saveOutfit(
  supabase: Supabase,
  outfitId: string,
  details: OutfitDetails,
  slots: readonly OutfitSlot[],
  thumbnailVersionId: string | null = null,
) {
  check(
    await supabase.rpc("save_outfit", {
      p_outfit_id: outfitId,
      p_name: details.name.trim(),
      p_occasions: details.occasions,
      p_seasons: details.seasons,
      p_is_favorite: details.isFavorite,
      p_thumbnail_version_id: thumbnailVersionId,
      p_items: slots.map((slot) => ({
        item_id: slot.itemId,
        zone: slot.zone,
        layer_index: slot.layerIndex,
        position: slot.position ?? 0,
        transform: slot.transform ?? {},
      })),
    }),
  );
}

// A new version id is used for every save, so the upload can be retried
// without overwriting a thumbnail another saved version still points to.
export async function uploadOutfitThumbnail(
  supabase: Supabase,
  userId: string,
  outfitId: string,
  versionId: string,
  thumbnail: Blob,
) {
  const { error } = await supabase.storage
    .from(wardrobeBucket)
    .upload(thumbnailPath(userId, outfitId, versionId), thumbnail, {
      contentType: "image/webp",
      upsert: false,
    });
  if (error && !alreadyExists(error)) {
    const status = (error as { status?: unknown; statusCode?: unknown }).status;
    // Storage reports network failures as unknown errors without a status.
    if (
      error.name === "StorageUnknownError" ||
      (typeof status === "number" && status >= 500)
    ) {
      throw new WardrobeNetworkError(error);
    }
    throw error;
  }
}

export function thumbnailPath(
  userId: string,
  outfitId: string,
  versionId: string,
) {
  return `${userId}/${outfitId}/${versionId}/thumb.webp`;
}
