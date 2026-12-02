import type {
  Category,
  GroupCode,
  ItemStatus,
  Material,
  Occasion,
  Season,
} from "./attributes";
import type { WardrobeColorKey } from "./color-palette";
import type { WardrobeItem } from "./item-draft";

export type WardrobeSort = "newest" | "oldest";

export type WardrobeFilters = {
  query: string;
  group: GroupCode | null;
  color: WardrobeColorKey | null;
  season: Season | null;
  occasion: Occasion | null;
  status: ItemStatus | null;
  material: Material | null;
  archived: boolean;
  sort: WardrobeSort;
};

export const defaultFilters: WardrobeFilters = {
  query: "",
  group: null,
  color: null,
  season: null,
  occasion: null,
  status: null,
  material: null,
  archived: false,
  sort: "newest",
};

export function normalizeSearch(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("en")
    .trim();
}

function matchesQuery(terms: readonly string[], query: string) {
  const normalized = normalizeSearch(query);
  if (!normalized) return true;
  const haystack = terms.map(normalizeSearch);
  return normalized
    .split(/\s+/)
    .every((word) => haystack.some((term) => term.includes(word)));
}

export function filterItems(
  items: readonly WardrobeItem[],
  categories: ReadonlyMap<string, Category>,
  filters: WardrobeFilters,
  searchTerms: (item: WardrobeItem) => string[],
): WardrobeItem[] {
  const visible = items.filter((item) => {
    if (item.deletedAt) return false;
    if (filters.archived !== Boolean(item.archivedAt)) return false;
    if (
      filters.group &&
      categories.get(item.categoryId)?.group !== filters.group
    ) {
      return false;
    }
    if (
      filters.color &&
      !item.colors.some((color) => color.paletteKey === filters.color)
    ) {
      return false;
    }
    if (filters.season && !item.seasons.includes(filters.season)) return false;
    if (filters.occasion && !item.occasions.includes(filters.occasion)) {
      return false;
    }
    if (filters.status && item.status !== filters.status) return false;
    if (filters.material && !item.materials.includes(filters.material)) {
      return false;
    }
    return matchesQuery(searchTerms(item), filters.query);
  });
  const direction = filters.sort === "newest" ? -1 : 1;
  return visible.sort(
    (left, right) =>
      direction * (Date.parse(left.createdAt) - Date.parse(right.createdAt)) ||
      (left.id < right.id ? -direction : left.id > right.id ? direction : 0),
  );
}

export function searchCategories(
  categories: readonly Category[],
  query: string,
  labels: (category: Category) => string[],
): Category[] {
  if (!normalizeSearch(query)) return [];
  return categories.filter((category) => matchesQuery(labels(category), query));
}

export function recentCategoryIds(
  items: readonly WardrobeItem[],
  limit = 4,
): string[] {
  const recent: string[] = [];
  const ordered = items
    .filter((item) => !item.deletedAt)
    .sort(
      (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt),
    );
  for (const item of ordered) {
    if (!recent.includes(item.categoryId)) recent.push(item.categoryId);
    if (recent.length === limit) break;
  }
  return recent;
}
