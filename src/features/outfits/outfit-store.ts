import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import type { Occasion, Season, Zone } from "@/features/wardrobe/attributes";
import { occasions, seasons } from "@/features/wardrobe/attributes";
import {
  alreadyExists,
  wardrobeBucket,
} from "@/features/wardrobe/wardrobe-store";
import type { OutfitSlot } from "./outfit-builder";
import type { MannequinSettings } from "./mannequin-geometry";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;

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
    thumbnail: typeof row.thumbnail === "string" ? row.thumbnail : null,
    slots,
  };
}

export async function loadOutfits(supabase: Supabase): Promise<SavedOutfit[]> {
  const { data, error } = await supabase
    .from("outfit")
    .select(
      "id, name, occasions, seasons, is_favorite, updated_at, thumbnail, outfit_item(item_id, zone, layer_index, position, transform, deleted_at)",
    )
    .is("deleted_at", null)
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).flatMap((row) => parseOutfit(row) ?? []);
}

export async function saveOutfit(
  supabase: Supabase,
  outfitId: string,
  details: OutfitDetails,
  slots: readonly OutfitSlot[],
  thumbnailVersionId: string | null = null,
) {
  const { error } = await supabase.rpc("save_outfit", {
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
  });
  if (error) throw error;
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
    .upload(`${userId}/${outfitId}/${versionId}/thumb.webp`, thumbnail, {
      contentType: "image/webp",
      upsert: false,
    });
  if (error && !alreadyExists(error)) throw error;
}
