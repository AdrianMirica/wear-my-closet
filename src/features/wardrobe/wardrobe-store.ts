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

// Requests that never reached the database, or failed on its side, can be
// retried later; anything else is a definitive answer.
export class WardrobeNetworkError extends Error {
  constructor(cause?: unknown) {
    super("The wardrobe service could not be reached.", { cause });
    this.name = "WardrobeNetworkError";
  }
}

type Row = Record<string, unknown>;

export function check<T>(response: {
  data: T;
  error: unknown;
  status: number;
}): T {
  if (response.error) {
    if (response.status === 0 || response.status >= 500) {
      throw new WardrobeNetworkError(response.error);
    }
    throw response.error;
  }
  return response.data;
}

export function isRetryable(error: unknown) {
  return (
    error instanceof WardrobeNetworkError ||
    error instanceof TypeError ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  );
}

export function parseCategoryRow(row: Row): Category | null {
  return typeof row.id === "string" &&
    typeof row.group_code === "string" &&
    typeof row.zone === "string"
    ? {
        id: row.id,
        code: (row.code as CategoryCode | null) ?? null,
        customName: (row.custom_name as string | null) ?? null,
        templateId: (row.template_id as string | null) ?? null,
        group: row.group_code as GroupCode,
        zone: row.zone as Zone,
        rules: parseCategoryRules(row),
      }
    : null;
}

function parseCategoryRules(row: Row): Category["rules"] {
  const layers = row.allowed_layers;
  const covers = row.covers;
  if (
    !Array.isArray(layers) ||
    !layers.every((layer) => Number.isInteger(layer)) ||
    !Array.isArray(covers) ||
    typeof row.allows_hosiery !== "boolean"
  ) {
    return undefined;
  }
  return {
    allowedLayers: layers as number[],
    covers: covers.filter(
      (cover): cover is "upper" | "lower" =>
        cover === "upper" || cover === "lower",
    ),
    allowsHosiery: row.allows_hosiery,
  };
}

const categoryColumns =
  "id, code, custom_name, template_id, group_code, zone, allowed_layers, covers, allows_hosiery";

export async function fetchCategoryRows(supabase: Supabase): Promise<Row[]> {
  const data = check(await supabase.from("category").select(categoryColumns));
  return (data ?? []) as Row[];
}

export async function loadCategories(supabase: Supabase): Promise<Category[]> {
  return (await fetchCategoryRows(supabase)).flatMap((row) => {
    const category = parseCategoryRow(row);
    return category ? [category] : [];
  });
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
    rules: parseCategoryRules(row),
  };
}

export function parseRows(rows: unknown[] | null) {
  return (rows ?? []).flatMap((row) => {
    const item = parseItemRow(row);
    return item ? [item] : [];
  });
}

export async function fetchItemRows(supabase: Supabase): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += pageSize) {
    const data = check(
      await supabase
        .from("item")
        .select(itemColumns)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, from + pageSize - 1),
    ) as Row[] | null;
    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) return rows;
  }
}

export async function loadItems(supabase: Supabase): Promise<WardrobeItem[]> {
  return parseRows(await fetchItemRows(supabase));
}

// Keyset pagination on (updated_at, id) so rows changed during the sync are
// neither skipped nor fetched twice within one pass.
export async function fetchItemRowsSince(
  supabase: Supabase,
  since: string,
): Promise<{ rows: Row[]; cursor: string | null }> {
  const rows: Row[] = [];
  let after: { updatedAt: string; id: string } | null = null;
  for (;;) {
    let query = supabase.from("item").select(itemColumns);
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

export async function fetchItemRow(
  supabase: Supabase,
  id: string,
): Promise<Row | null> {
  return check(
    await supabase.from("item").select(itemColumns).eq("id", id).maybeSingle(),
  ) as Row | null;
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

export function alreadyExists(error: unknown) {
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
  imageIsCutout: boolean;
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
): Promise<{ item: WardrobeItem; row: Row }> {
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
      image_is_cutout: item.imageIsCutout,
      has_original: Boolean(item.original),
      image_hash: item.hash,
    })
    .select(itemColumns)
    .single();
  let row: Row;
  if (inserted.error) {
    if (inserted.error.code !== "23505") throw inserted.error;
    const existing = await supabase
      .from("item")
      .select(itemColumns)
      .eq("id", item.itemId)
      .single();
    if (existing.error) throw existing.error;
    row = existing.data as Row;
  } else {
    row = inserted.data as Row;
  }
  const parsed = parseItemRow(row);
  if (!parsed) throw new Error("The saved item could not be read.");
  return { item: parsed, row };
}

export async function updateItemRow(
  supabase: Supabase,
  id: string,
  baseVersion: number,
  changes: Row,
): Promise<Row> {
  const data = check(
    await supabase
      .from("item")
      .update(changes)
      .eq("id", id)
      .eq("version", baseVersion)
      .select(itemColumns)
      .maybeSingle(),
  ) as Row | null;
  if (!data) throw new WardrobeConflictError();
  return data;
}

async function updateRow(supabase: Supabase, item: WardrobeItem, changes: Row) {
  const parsed = parseItemRow(
    await updateItemRow(supabase, item.id, item.version, changes),
  );
  if (!parsed) throw new Error("The saved item could not be read.");
  return parsed;
}

export function archiveChanges(archived: boolean): Row {
  return { archived_at: archived ? new Date().toISOString() : null };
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
  return updateRow(supabase, item, archiveChanges(archived));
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
  const row = item.deletedAt
    ? null
    : await updateItemRow(supabase, item.id, item.version, {
        deleted_at: new Date().toISOString(),
      });
  const deleted = row ? parseItemRow(row) : item;
  if (!deleted) throw new Error("The deleted item could not be read.");
  const { error } = await supabase.storage
    .from(wardrobeBucket)
    .remove(itemFiles(item));
  if (error) throw error;
  return { item: deleted, row };
}

export async function removeOrphanImages(
  supabase: Supabase,
  protectedPaths: ReadonlySet<string> = new Set(),
) {
  const { data, error } = await supabase.rpc("wardrobe_orphan_images", {
    max_results: 500,
  });
  if (error) throw error;
  const paths = (Array.isArray(data) ? data : []).flatMap((row: unknown) => {
    const name =
      row && typeof row === "object" && "object_name" in row
        ? row.object_name
        : null;
    return typeof name === "string" && !protectedPaths.has(name) ? [name] : [];
  });
  for (let index = 0; index < paths.length; index += 100) {
    const { error: removeError } = await supabase.storage
      .from(wardrobeBucket)
      .remove(paths.slice(index, index + 100));
    if (removeError) throw removeError;
  }
  return paths.length;
}

export async function downloadImage(supabase: Supabase, path: string) {
  const { data, error } = await supabase.storage
    .from(wardrobeBucket)
    .download(path);
  if (error) throw error;
  return data;
}
