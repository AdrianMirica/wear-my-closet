import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import type { Category, CategoryCode, GroupCode, Zone } from "./attributes";
import {
  itemColumns,
  parseItemRow,
  type draftToColumns,
  type WardrobeItem,
} from "./item-draft";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;
type ItemColumns = ReturnType<typeof draftToColumns>;

export const wardrobeBucket = "wardrobe-images";
const pageSize = 500;

export class WardrobeConflictError extends Error {
  constructor() {
    super("The item was changed elsewhere.");
    this.name = "WardrobeConflictError";
  }
}

export async function loadCategories(supabase: Supabase): Promise<Category[]> {
  const { data, error } = await supabase
    .from("category")
    .select("id, code, custom_name, template_id, group_code, zone");
  if (error) throw error;
  return (data ?? []).flatMap((row) =>
    typeof row.id === "string" &&
    typeof row.group_code === "string" &&
    typeof row.zone === "string"
      ? [
          {
            id: row.id,
            code: (row.code as CategoryCode | null) ?? null,
            customName: row.custom_name ?? null,
            templateId: row.template_id ?? null,
            group: row.group_code as GroupCode,
            zone: row.zone as Zone,
          },
        ]
      : [],
  );
}

export async function createCustomCategory(
  supabase: Supabase,
  baseCategoryId: string,
  name: string,
): Promise<Category> {
  const { data, error } = await supabase.rpc("create_custom_category", {
    base_category_id: baseCategoryId,
    name,
  });
  if (error) throw error;
  const row = data as Record<string, unknown> | null;
  if (!row || typeof row.id !== "string") {
    throw new Error("The custom type was not created.");
  }
  return {
    id: row.id,
    code: null,
    customName: String(row.custom_name),
    templateId: String(row.template_id),
    group: row.group_code as GroupCode,
    zone: row.zone as Zone,
  };
}

function parseRows(rows: unknown[] | null) {
  return (rows ?? []).flatMap((row) => {
    const item = parseItemRow(row);
    return item ? [item] : [];
  });
}

export async function loadItems(supabase: Supabase): Promise<WardrobeItem[]> {
  const items: WardrobeItem[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("item")
      .select(itemColumns)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    items.push(...parseRows(data));
    if (!data || data.length < pageSize) return items;
  }
}

export async function findDuplicates(
  supabase: Supabase,
  hash: string,
): Promise<WardrobeItem[]> {
  const { data, error } = await supabase
    .from("item")
    .select(itemColumns)
    .eq("image_hash", hash)
    .is("deleted_at", null);
  if (error) throw error;
  return parseRows(data);
}

function alreadyExists(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const value = error as { status?: unknown; statusCode?: unknown };
  return value.status === 409 || value.statusCode === "409";
}

export function imagePaths(userId: string, itemId: string, versionId: string) {
  const base = `${userId}/${itemId}/${versionId}`;
  return {
    cutout: `${base}/cutout.webp`,
    thumb: `${base}/thumb.webp`,
    original: `${base}/original.webp`,
  };
}

export type NewItem = {
  userId: string;
  itemId: string;
  versionId: string;
  hash: string;
  thumbnail: Blob;
  display: Blob;
  original: Blob | null;
  columns: ItemColumns;
};

// Storage uploads and the row insert are separate requests. Each step is
// idempotent for the same item and image version, so a failed save can be
// retried without creating duplicates.
export async function createItem(
  supabase: Supabase,
  item: NewItem,
): Promise<WardrobeItem> {
  const paths = imagePaths(item.userId, item.itemId, item.versionId);
  const uploads: [string, Blob][] = [
    [paths.thumb, item.thumbnail],
    [paths.cutout, item.display],
  ];
  if (item.original) uploads.push([paths.original, item.original]);
  const files = supabase.storage.from(wardrobeBucket);
  for (const [path, blob] of uploads) {
    const { error } = await files.upload(path, blob, {
      contentType: "image/webp",
      upsert: false,
    });
    if (error && !alreadyExists(error)) throw error;
  }

  const inserted = await supabase
    .from("item")
    .insert({
      ...item.columns,
      id: item.itemId,
      owner_id: item.userId,
      image_version_id: item.versionId,
      image_is_cutout: false,
      has_original: Boolean(item.original),
      image_hash: item.hash,
    })
    .select(itemColumns)
    .single();
  if (inserted.error) {
    if (inserted.error.code !== "23505") throw inserted.error;
    const existing = await supabase
      .from("item")
      .select(itemColumns)
      .eq("id", item.itemId)
      .single();
    if (existing.error) throw existing.error;
    const parsed = parseItemRow(existing.data);
    if (!parsed) throw new Error("The saved item could not be read.");
    return parsed;
  }
  const parsed = parseItemRow(inserted.data);
  if (!parsed) throw new Error("The saved item could not be read.");
  return parsed;
}

async function updateRow(
  supabase: Supabase,
  item: WardrobeItem,
  changes: Record<string, unknown>,
) {
  const { data, error } = await supabase
    .from("item")
    .update(changes)
    .eq("id", item.id)
    .eq("version", item.version)
    .select(itemColumns)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new WardrobeConflictError();
  const parsed = parseItemRow(data);
  if (!parsed) throw new Error("The saved item could not be read.");
  return parsed;
}

export function updateItem(
  supabase: Supabase,
  item: WardrobeItem,
  columns: ItemColumns,
) {
  return updateRow(supabase, item, columns);
}

export function setArchived(
  supabase: Supabase,
  item: WardrobeItem,
  archived: boolean,
) {
  return updateRow(supabase, item, {
    archived_at: archived ? new Date().toISOString() : null,
  });
}

function itemFiles(item: WardrobeItem) {
  return [item.imageThumb, item.imageCutout, item.imageOriginal].filter(
    (path): path is string => Boolean(path),
  );
}

// The row is tombstoned first so the item disappears everywhere, then its
// files are removed. Removing files that are already gone succeeds, so the
// flow can be repeated after a failure.
export async function deleteItem(supabase: Supabase, item: WardrobeItem) {
  const deleted = item.deletedAt
    ? item
    : await updateRow(supabase, item, {
        deleted_at: new Date().toISOString(),
      });
  const { error } = await supabase.storage
    .from(wardrobeBucket)
    .remove(itemFiles(item));
  if (error) throw error;
  return deleted;
}

export async function removeDeletedItemFiles(
  supabase: Supabase,
  items: readonly WardrobeItem[],
) {
  const paths = items.filter((item) => item.deletedAt).flatMap(itemFiles);
  for (let index = 0; index < paths.length; index += 100) {
    const { error } = await supabase.storage
      .from(wardrobeBucket)
      .remove(paths.slice(index, index + 100));
    if (error) throw error;
  }
}

export async function downloadImage(supabase: Supabase, path: string) {
  const { data, error } = await supabase.storage
    .from(wardrobeBucket)
    .download(path);
  if (error) throw error;
  return data;
}
