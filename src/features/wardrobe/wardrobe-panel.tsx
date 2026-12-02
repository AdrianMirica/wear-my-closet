"use client";

import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Camera,
  ImagePlus,
  LoaderCircle,
  Pencil,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { cn } from "@/lib/utils";
import {
  groupCodes,
  materials,
  occasions,
  seasons,
  statuses,
  type Category,
} from "./attributes";
import { wardrobeColorPalette } from "./color-palette";
import { ImagePreparationError, prepareImage } from "./image-preparation";
import { acceptedImageTypes } from "./image-preparation-contract";
import type {
  ImagePreparationErrorCode,
  PreparedImage,
} from "./image-preparation-contract";
import {
  draftFromItem,
  draftToColumns,
  emptyDraft,
  type ItemDraft,
  type WardrobeItem,
} from "./item-draft";
import { fieldClass, ItemForm, useCategoryLabel } from "./item-form";
import {
  defaultFilters,
  filterItems,
  recentCategoryIds,
  type WardrobeFilters,
} from "./wardrobe-filters";
import { WardrobeImage, WardrobeImageProvider } from "./wardrobe-image";
import {
  createCustomCategory,
  createItem,
  deleteItem,
  findDuplicates,
  loadCategories,
  loadItems,
  removeDeletedItemFiles,
  setArchived,
  updateItem,
  WardrobeConflictError,
} from "./wardrobe-store";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;

type QueueEntry = {
  key: string;
  file: File;
  status: "pending" | "preparing" | "ready" | "saving" | "failed";
  errorCode?: ImagePreparationErrorCode;
  saveFailed?: boolean;
  prepared?: PreparedImage;
  previewUrl?: string;
  draft: ItemDraft;
  keepOriginal: boolean;
  duplicate: boolean;
  itemId: string;
  versionId: string;
};

type Screen =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "detail"; id: string }
  | { kind: "edit"; id: string };

export function WardrobePanel({
  supabase,
  userId,
}: {
  supabase: Supabase;
  userId: string;
}) {
  return (
    <WardrobeImageProvider supabase={supabase}>
      <Wardrobe supabase={supabase} userId={userId} />
    </WardrobeImageProvider>
  );
}

function Wardrobe({
  supabase,
  userId,
}: {
  supabase: Supabase;
  userId: string;
}) {
  const t = useTranslations("Wardrobe");
  const [load, setLoad] = useState<"loading" | "error" | "ready">("loading");
  const [categories, setCategories] = useState<Category[]>([]);
  const [items, setItems] = useState<WardrobeItem[]>([]);
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const [filters, setFilters] = useState<WardrobeFilters>(defaultFilters);
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const queueRef = useRef<QueueEntry[]>([]);
  const controllers = useRef(new Map<string, AbortController>());
  const running = useRef(false);
  const mounted = useRef(true);

  const categoryMap = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  );
  const recentIds = useMemo(() => recentCategoryIds(items), [items]);

  const refresh = useCallback(
    async (background = false) => {
      if (!background) setLoad("loading");
      try {
        const [loadedCategories, loadedItems] = await Promise.all([
          loadCategories(supabase),
          loadItems(supabase),
        ]);
        if (!mounted.current) return;
        setCategories(loadedCategories);
        setItems(loadedItems);
        setLoad("ready");
        // Files of items deleted while offline or after a failed removal.
        void removeDeletedItemFiles(supabase, loadedItems).catch(
          () => undefined,
        );
      } catch (error) {
        if (background) throw error;
        if (mounted.current) setLoad("error");
      }
    },
    [supabase],
  );

  useEffect(() => {
    mounted.current = true;
    const pending = controllers.current;
    const entries = queueRef;
    void Promise.resolve().then(() => refresh());
    return () => {
      mounted.current = false;
      for (const controller of pending.values()) controller.abort();
      for (const entry of entries.current) {
        if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
      }
    };
  }, [refresh]);

  function updateQueue(change: (entries: QueueEntry[]) => QueueEntry[]) {
    queueRef.current = change(queueRef.current);
    if (mounted.current) setQueue(queueRef.current);
  }

  function patchEntry(key: string, patch: Partial<QueueEntry>) {
    updateQueue((entries) =>
      entries.map((entry) =>
        entry.key === key ? { ...entry, ...patch } : entry,
      ),
    );
  }

  // Photos are prepared one at a time so a large batch doesn't exhaust memory
  // on a phone; the first ready photo can be tagged while the rest continue.
  async function runQueue() {
    if (running.current) return;
    running.current = true;
    try {
      for (;;) {
        const next = queueRef.current.find(
          (entry) => entry.status === "pending",
        );
        if (!next || !mounted.current) break;
        const controller = new AbortController();
        controllers.current.set(next.key, controller);
        patchEntry(next.key, { status: "preparing" });
        try {
          const prepared = await prepareImage(next.file, {
            signal: controller.signal,
          });
          if (controller.signal.aborted) continue;
          const previewUrl = URL.createObjectURL(prepared.display.image);
          patchEntry(next.key, {
            status: "ready",
            prepared,
            previewUrl,
            draft: emptyDraft(prepared.colors ?? []),
          });
          findDuplicates(supabase, prepared.sha256).then(
            (found) => {
              if (found.length) patchEntry(next.key, { duplicate: true });
            },
            () => undefined,
          );
        } catch (error) {
          if (controller.signal.aborted) continue;
          patchEntry(next.key, {
            status: "failed",
            errorCode:
              error instanceof ImagePreparationError
                ? error.code
                : "processing-failed",
          });
        } finally {
          controllers.current.delete(next.key);
        }
      }
    } finally {
      running.current = false;
    }
  }

  function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length) return;
    const added = files.map<QueueEntry>((file) => ({
      key: crypto.randomUUID(),
      file,
      status: "pending",
      draft: emptyDraft(),
      keepOriginal: false,
      duplicate: false,
      itemId: crypto.randomUUID(),
      versionId: crypto.randomUUID(),
    }));
    updateQueue((entries) => [...entries, ...added]);
    setActiveKey((current) => current ?? added[0].key);
    setScreen({ kind: "add" });
    void runQueue();
  }

  function removeEntry(key: string) {
    controllers.current.get(key)?.abort();
    const entry = queueRef.current.find((candidate) => candidate.key === key);
    if (entry?.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    updateQueue((entries) =>
      entries.filter((candidate) => candidate.key !== key),
    );
    const remaining = queueRef.current;
    setActiveKey(remaining[0]?.key ?? null);
    if (!remaining.length) setScreen({ kind: "list" });
  }

  async function saveEntry(entry: QueueEntry) {
    if (!entry.prepared) return;
    patchEntry(entry.key, { status: "saving", saveFailed: false });
    try {
      const saved = await createItem(supabase, {
        userId,
        itemId: entry.itemId,
        versionId: entry.versionId,
        hash: entry.prepared.sha256,
        thumbnail: entry.prepared.thumbnail.image,
        display: entry.prepared.display.image,
        original: entry.keepOriginal ? entry.prepared.image : null,
        columns: draftToColumns(entry.draft, categoryMap),
      });
      if (!mounted.current) return;
      setItems((current) => [
        saved,
        ...current.filter((item) => item.id !== saved.id),
      ]);
      removeEntry(entry.key);
    } catch {
      patchEntry(entry.key, { status: "ready", saveFailed: true });
    }
  }

  async function addCustomCategory(base: Category, name: string) {
    const created = await createCustomCategory(supabase, base.id, name);
    setCategories((current) => [...current, created]);
    return created;
  }

  function replaceItem(item: WardrobeItem) {
    setItems((current) =>
      current.map((candidate) => (candidate.id === item.id ? item : candidate)),
    );
  }

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h2 className="text-3xl font-medium tracking-[-0.03em]">
          {t("title")}
        </h2>
        {load === "ready" && (
          <p className="text-muted-foreground mt-1 text-sm">
            {t("count", {
              count: items.filter((item) => !item.deletedAt && !item.archivedAt)
                .length,
            })}
          </p>
        )}
      </div>
      {load === "ready" && <AddButtons onFiles={addFiles} />}
    </div>
  );

  let body: ReactNode;
  if (load === "loading") {
    body = (
      <p
        className="text-muted-foreground flex items-center gap-2 text-sm"
        role="status"
      >
        <LoaderCircle aria-hidden className="size-4 animate-spin" />
        {t("loading")}
      </p>
    );
  } else if (load === "error") {
    body = (
      <div className="grid justify-items-start gap-3">
        <p className="text-destructive text-sm" role="alert">
          {t("loadError")}
        </p>
        <Button onClick={() => void refresh()} type="button" variant="outline">
          {t("retry")}
        </Button>
      </div>
    );
  } else if (screen.kind === "add" && queue.length) {
    const active = queue.find((entry) => entry.key === activeKey) ?? queue[0];
    body = (
      <AddFlow
        active={active}
        categories={categories}
        categoryMap={categoryMap}
        onCancel={() => removeEntry(active.key)}
        onChange={(patch) => patchEntry(active.key, patch)}
        onCreateCustomCategory={addCustomCategory}
        onSave={() => void saveEntry(active)}
        onSelect={setActiveKey}
        queue={queue}
        recentIds={recentIds}
      />
    );
  } else if (screen.kind === "detail" || screen.kind === "edit") {
    const item = items.find(
      (candidate) => candidate.id === screen.id && !candidate.deletedAt,
    );
    body = item ? (
      <ItemDetail
        categories={categories}
        categoryMap={categoryMap}
        editing={screen.kind === "edit"}
        item={item}
        onBack={() => setScreen({ kind: "list" })}
        onCreateCustomCategory={addCustomCategory}
        onDeleted={(deleted) => {
          replaceItem(deleted);
          setScreen({ kind: "list" });
        }}
        onEdit={(editing) =>
          setScreen({ kind: editing ? "edit" : "detail", id: item.id })
        }
        onReload={() => refresh(true)}
        onUpdated={replaceItem}
        recentIds={recentIds}
        supabase={supabase}
      />
    ) : null;
  }
  if (!body) {
    body = (
      <ItemList
        categoryMap={categoryMap}
        filters={filters}
        items={items}
        onFilters={setFilters}
        onOpen={(id) => setScreen({ kind: "detail", id })}
        onResume={queue.length ? () => setScreen({ kind: "add" }) : undefined}
      />
    );
  }

  return (
    <section
      aria-labelledby="wardrobe-title"
      className="mx-auto mb-12 grid w-full max-w-6xl gap-6 px-5 sm:mb-16 sm:px-8"
      id="wardrobe"
    >
      <span className="sr-only" id="wardrobe-title">
        {t("title")}
      </span>
      {header}
      {body}
    </section>
  );
}

function AddButtons({
  onFiles,
}: {
  onFiles: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const t = useTranslations("Wardrobe");
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const accept = acceptedImageTypes.join(",");
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        className="min-h-11"
        onClick={() => camera.current?.click()}
        type="button"
      >
        <Camera aria-hidden />
        {t("addPhoto")}
      </Button>
      <Button
        className="min-h-11"
        onClick={() => gallery.current?.click()}
        type="button"
        variant="outline"
      >
        <ImagePlus aria-hidden />
        {t("addGallery")}
      </Button>
      <input
        accept={accept}
        aria-label={t("addPhoto")}
        capture="environment"
        className="sr-only"
        onChange={onFiles}
        ref={camera}
        tabIndex={-1}
        type="file"
      />
      <input
        accept={accept}
        aria-label={t("addGallery")}
        className="sr-only"
        data-testid="wardrobe-gallery-input"
        multiple
        onChange={onFiles}
        ref={gallery}
        tabIndex={-1}
        type="file"
      />
    </div>
  );
}

function QueueStatus({ entry }: { entry: QueueEntry }) {
  const t = useTranslations("Wardrobe");
  if (entry.status === "pending" || entry.status === "preparing") {
    return (
      <span className="flex items-center gap-1.5">
        <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
        {t("queuePreparing")}
      </span>
    );
  }
  if (entry.status === "saving") return <span>{t("queueSaving")}</span>;
  if (entry.status === "failed") {
    return <span className="text-destructive">{t("queueFailed")}</span>;
  }
  if (entry.saveFailed) {
    return <span className="text-destructive">{t("queueSaveFailed")}</span>;
  }
  return <span>{t("queueReady")}</span>;
}

function AddFlow({
  queue,
  active,
  categories,
  categoryMap,
  recentIds,
  onSelect,
  onChange,
  onSave,
  onCancel,
  onCreateCustomCategory,
}: {
  queue: QueueEntry[];
  active: QueueEntry;
  categories: Category[];
  categoryMap: ReadonlyMap<string, Category>;
  recentIds: string[];
  onSelect: (key: string) => void;
  onChange: (patch: Partial<QueueEntry>) => void;
  onSave: () => void;
  onCancel: () => void;
  onCreateCustomCategory: (base: Category, name: string) => Promise<Category>;
}) {
  const t = useTranslations("Wardrobe");
  const position = queue.indexOf(active) + 1;
  return (
    <div className="grid gap-6">
      {queue.length > 1 && (
        <nav aria-label={t("queueTitle")} className="grid gap-2">
          <p className="text-sm font-semibold">{t("queueTitle")}</p>
          <ol className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {queue.map((entry, index) => (
              <li key={entry.key}>
                <button
                  aria-current={entry.key === active.key ? "step" : undefined}
                  className={cn(
                    "focus-visible:ring-ring/50 grid min-h-11 min-w-36 gap-0.5 rounded-lg border px-3 py-2 text-left text-xs outline-none focus-visible:ring-3",
                    entry.key === active.key
                      ? "border-primary"
                      : "border-border hover:bg-muted",
                  )}
                  onClick={() => onSelect(entry.key)}
                  type="button"
                >
                  <span className="font-medium">
                    {t("queuePosition", {
                      current: index + 1,
                      total: queue.length,
                    })}
                  </span>
                  <span className="text-muted-foreground">
                    <QueueStatus entry={entry} />
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="grid max-w-2xl gap-6">
        {queue.length === 1 && (
          <p className="text-muted-foreground text-sm">
            {t("queuePosition", { current: position, total: queue.length })}
            {" · "}
            <QueueStatus entry={active} />
          </p>
        )}
        {active.status === "failed" ? (
          <div className="grid justify-items-start gap-3">
            <p className="text-destructive flex gap-2 text-sm" role="alert">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              {t(`imageErrors.${active.errorCode ?? "processing-failed"}`)}
            </p>
            <Button onClick={onCancel} type="button" variant="outline">
              <X aria-hidden />
              {t("discard")}
            </Button>
          </div>
        ) : active.status === "pending" || active.status === "preparing" ? (
          <div className="grid justify-items-start gap-3">
            <div
              aria-hidden
              className="bg-muted aspect-[3/4] w-full max-w-xs animate-pulse rounded-lg"
            />
            <Button onClick={onCancel} type="button" variant="outline">
              <X aria-hidden />
              {t("discard")}
            </Button>
          </div>
        ) : (
          <ItemForm
            busy={active.status === "saving"}
            categories={categories}
            categoryMap={categoryMap}
            colorsDetected={Boolean(active.prepared?.colors)}
            draft={active.draft}
            error={active.saveFailed ? t("saveError") : null}
            extra={
              <label className="flex items-start gap-3 text-sm">
                <input
                  checked={active.keepOriginal}
                  className="accent-primary mt-0.5 size-4"
                  onChange={(event) =>
                    onChange({ keepOriginal: event.target.checked })
                  }
                  type="checkbox"
                />
                {t("keepOriginal")}
              </label>
            }
            key={active.key}
            notices={
              active.duplicate ? (
                <p className="bg-muted flex gap-2 rounded-lg px-3 py-2.5 text-sm">
                  <TriangleAlert
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0"
                  />
                  {t("duplicateWarning")}
                </p>
              ) : undefined
            }
            onCancel={onCancel}
            onChange={(draft) => onChange({ draft })}
            onCreateCustomCategory={onCreateCustomCategory}
            onSubmit={onSave}
            preview={
              active.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- local blob preview
                <img
                  alt=""
                  className="bg-muted aspect-[3/4] w-full max-w-xs rounded-lg object-cover"
                  src={active.previewUrl}
                />
              ) : undefined
            }
            recentIds={recentIds}
            submitLabel={t("save")}
          />
        )}
      </div>
    </div>
  );
}

function useItemText() {
  const t = useTranslations("Wardrobe");
  const taxonomy = useTranslations("WardrobeTaxonomy");
  const colorNames = useTranslations("WardrobeColors");
  const categoryLabel = useCategoryLabel();
  return useCallback(
    (item: WardrobeItem, categoryMap: ReadonlyMap<string, Category>) => {
      const category = categoryMap.get(item.categoryId);
      const type = category ? categoryLabel(category) : "";
      const colors = item.colors.map((color) => colorNames(color.paletteKey));
      return {
        type,
        label: t("itemLabel", { type, colors: colors.join(", ") }),
        terms: [
          type,
          category ? taxonomy(`groups.${category.group}`) : "",
          ...colors,
          ...item.materials.map((material) => t(`materialValues.${material}`)),
          ...item.occasions.map((occasion) => t(`occasionValues.${occasion}`)),
          t(`statusValues.${item.status}`),
          item.brand ?? "",
          item.notes ?? "",
        ],
      };
    },
    [categoryLabel, colorNames, t, taxonomy],
  );
}

function FilterSelect<T extends string>({
  label,
  value,
  values,
  display,
  onChange,
}: {
  label: string;
  value: T | null;
  values: readonly T[];
  display: (value: T) => string;
  onChange: (value: T | null) => void;
}) {
  const t = useTranslations("Wardrobe");
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      {label}
      <select
        className={fieldClass}
        onChange={(event) =>
          onChange(event.target.value ? (event.target.value as T) : null)
        }
        value={value ?? ""}
      >
        <option value="">{t("any")}</option>
        {values.map((entry) => (
          <option key={entry} value={entry}>
            {display(entry)}
          </option>
        ))}
      </select>
    </label>
  );
}

function ItemList({
  items,
  categoryMap,
  filters,
  onFilters,
  onOpen,
  onResume,
}: {
  items: WardrobeItem[];
  categoryMap: ReadonlyMap<string, Category>;
  filters: WardrobeFilters;
  onFilters: (filters: WardrobeFilters) => void;
  onOpen: (id: string) => void;
  onResume?: () => void;
}) {
  const t = useTranslations("Wardrobe");
  const taxonomy = useTranslations("WardrobeTaxonomy");
  const colorNames = useTranslations("WardrobeColors");
  const itemText = useItemText();
  const visible = useMemo(
    () =>
      filterItems(
        items,
        categoryMap,
        filters,
        (item) => itemText(item, categoryMap).terms,
      ),
    [categoryMap, filters, itemText, items],
  );
  const hasItems = items.some((item) => !item.deletedAt);
  const activeFilters =
    filters.group ||
    filters.color ||
    filters.season ||
    filters.occasion ||
    filters.status ||
    filters.material ||
    filters.archived;
  const set = (change: Partial<WardrobeFilters>) =>
    onFilters({ ...filters, ...change });

  return (
    <div className="grid gap-5">
      <p className="text-muted-foreground max-w-2xl text-sm leading-relaxed">
        {t("addHint")}
      </p>
      {onResume && (
        <Button
          className="justify-self-start"
          onClick={onResume}
          type="button"
          variant="outline"
        >
          {t("queueTitle")}
        </Button>
      )}
      {hasItems && (
        <div className="grid gap-3">
          <label className="relative block max-w-xl">
            <span className="sr-only">{t("search")}</span>
            <Search
              aria-hidden
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            />
            <input
              className={cn(fieldClass, "pl-9")}
              onChange={(event) => set({ query: event.target.value })}
              placeholder={t("search")}
              type="search"
              value={filters.query}
            />
          </label>
          <details
            className="border-border rounded-lg border px-4 py-3"
            open={Boolean(activeFilters) || undefined}
          >
            <summary className="focus-visible:outline-ring cursor-pointer rounded-sm text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2">
              {t("filters")}
            </summary>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <FilterSelect
                display={(code) => taxonomy(`groups.${code}`)}
                label={t("group")}
                onChange={(group) => set({ group })}
                value={filters.group}
                values={groupCodes}
              />
              <FilterSelect
                display={(key) => colorNames(key)}
                label={t("color")}
                onChange={(color) => set({ color })}
                value={filters.color}
                values={wardrobeColorPalette.map(({ key }) => key)}
              />
              <FilterSelect
                display={(season) => t(`seasonValues.${season}`)}
                label={t("season")}
                onChange={(season) => set({ season })}
                value={filters.season}
                values={seasons}
              />
              <FilterSelect
                display={(occasion) => t(`occasionValues.${occasion}`)}
                label={t("occasion")}
                onChange={(occasion) => set({ occasion })}
                value={filters.occasion}
                values={occasions}
              />
              <FilterSelect
                display={(status) => t(`statusValues.${status}`)}
                label={t("status")}
                onChange={(status) => set({ status })}
                value={filters.status}
                values={statuses}
              />
              <FilterSelect
                display={(material) => t(`materialValues.${material}`)}
                label={t("material")}
                onChange={(material) => set({ material })}
                value={filters.material}
                values={materials}
              />
              <label className="grid gap-1.5 text-sm font-medium">
                {t("sort")}
                <select
                  className={fieldClass}
                  onChange={(event) =>
                    set({
                      sort:
                        event.target.value === "oldest" ? "oldest" : "newest",
                    })
                  }
                  value={filters.sort}
                >
                  <option value="newest">{t("sortNewest")}</option>
                  <option value="oldest">{t("sortOldest")}</option>
                </select>
              </label>
              <label className="flex min-h-11 items-center gap-3 self-end text-sm">
                <input
                  checked={filters.archived}
                  className="accent-primary size-4"
                  onChange={(event) => set({ archived: event.target.checked })}
                  type="checkbox"
                />
                {t("showArchived")}
              </label>
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-muted-foreground text-xs">
                {t("wearSortLater")}
              </p>
              <Button
                disabled={!activeFilters && !filters.query}
                onClick={() => onFilters(defaultFilters)}
                type="button"
                variant="ghost"
              >
                {t("clearFilters")}
              </Button>
            </div>
          </details>
        </div>
      )}
      {!hasItems ? (
        <div className="border-border grid justify-items-start gap-2 rounded-lg border border-dashed px-5 py-10">
          <p className="text-base">{t("empty")}</p>
        </div>
      ) : !visible.length ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("noResults")}
        </p>
      ) : (
        <ul
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
          data-testid="wardrobe-grid"
        >
          {visible.map((item) => {
            const text = itemText(item, categoryMap);
            return (
              <li
                className="[contain-intrinsic-size:auto_18rem] [content-visibility:auto]"
                key={item.id}
              >
                <button
                  aria-label={text.label}
                  className="focus-visible:ring-ring/50 group grid w-full gap-2 rounded-lg text-left outline-none focus-visible:ring-3"
                  onClick={() => onOpen(item.id)}
                  type="button"
                >
                  <WardrobeImage
                    alt=""
                    className="aspect-[3/4] rounded-lg transition-opacity group-hover:opacity-90"
                    errorLabel={t("imageError")}
                    path={item.imageThumb}
                  />
                  <span className="flex items-center gap-2 text-sm">
                    <span className="flex -space-x-1">
                      {item.colors.map((color) => (
                        <span
                          aria-hidden
                          className="border-background size-3.5 rounded-full border-2"
                          key={color.paletteKey}
                          style={{ backgroundColor: color.hex }}
                        />
                      ))}
                    </span>
                    <span className="truncate">{text.type}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function ItemDetail({
  supabase,
  item,
  editing,
  categories,
  categoryMap,
  recentIds,
  onBack,
  onEdit,
  onUpdated,
  onDeleted,
  onReload,
  onCreateCustomCategory,
}: {
  supabase: Supabase;
  item: WardrobeItem;
  editing: boolean;
  categories: Category[];
  categoryMap: ReadonlyMap<string, Category>;
  recentIds: string[];
  onBack: () => void;
  onEdit: (editing: boolean) => void;
  onUpdated: (item: WardrobeItem) => void;
  onDeleted: (item: WardrobeItem) => void;
  onReload: () => Promise<void>;
  onCreateCustomCategory: (base: Category, name: string) => Promise<Category>;
}) {
  const t = useTranslations("Wardrobe");
  const colorNames = useTranslations("WardrobeColors");
  const format = useFormatter();
  const itemText = useItemText();
  const [draft, setDraft] = useState(() => draftFromItem(item));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const text = itemText(item, categoryMap);

  async function run(action: () => Promise<void>, failure: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      if (caught instanceof WardrobeConflictError) {
        setError(t("conflict"));
        await onReload().catch(() => setError(failure));
      } else {
        setError(failure);
      }
    } finally {
      setBusy(false);
    }
  }

  const backButton = (
    <Button
      className="justify-self-start"
      onClick={editing ? () => onEdit(false) : onBack}
      type="button"
      variant="ghost"
    >
      <ArrowLeft aria-hidden />
      {editing ? t("cancel") : t("back")}
    </Button>
  );

  if (editing) {
    return (
      <div className="grid max-w-2xl gap-4">
        {backButton}
        <ItemForm
          busy={busy}
          categories={categories}
          categoryMap={categoryMap}
          draft={draft}
          error={error}
          onCancel={() => {
            setDraft(draftFromItem(item));
            setError(null);
            onEdit(false);
          }}
          onChange={setDraft}
          onCreateCustomCategory={onCreateCustomCategory}
          onSubmit={() =>
            void run(async () => {
              const updated = await updateItem(
                supabase,
                item,
                draftToColumns(draft, categoryMap),
              );
              onUpdated(updated);
              setDraft(draftFromItem(updated));
              onEdit(false);
            }, t("updateError"))
          }
          recentIds={recentIds}
          submitLabel={t("saveChanges")}
        />
      </div>
    );
  }

  const rows: [string, string][] = [
    [
      t("colors"),
      item.colors.map((color) => colorNames(color.paletteKey)).join(", "),
    ],
    [
      t("seasons"),
      item.seasons.map((season) => t(`seasonValues.${season}`)).join(", "),
    ],
    [t("warmth"), t("warmthValue", { value: item.warmth })],
    [t("status"), t(`statusValues.${item.status}`)],
  ];
  if (item.materials.length) {
    rows.push([
      t("materials"),
      item.materials
        .map((material) => t(`materialValues.${material}`))
        .join(", "),
    ]);
  }
  if (item.pattern)
    rows.push([t("pattern"), t(`patternValues.${item.pattern}`)]);
  if (item.sleeveLength) {
    rows.push([t("sleeve"), t(`sleeveValues.${item.sleeveLength}`)]);
  }
  if (item.occasions.length) {
    rows.push([
      t("occasions"),
      item.occasions
        .map((occasion) => t(`occasionValues.${occasion}`))
        .join(", "),
    ]);
  }
  if (item.brand) rows.push([t("brand"), item.brand]);
  if (item.size) rows.push([t("size"), item.size]);
  if (item.price !== null) {
    rows.push([
      t("price"),
      format.number(item.price, { maximumFractionDigits: 2 }),
    ]);
  }
  if (item.purchasedAt) {
    rows.push([
      t("purchasedAt"),
      format.dateTime(new Date(`${item.purchasedAt}T00:00:00`), {
        dateStyle: "medium",
      }),
    ]);
  }
  if (item.notes) rows.push([t("notes"), item.notes]);

  return (
    <div className="grid gap-4">
      {backButton}
      <div className="grid gap-8 md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="grid content-start gap-2">
          <WardrobeImage
            alt={text.label}
            className="aspect-[3/4] w-full rounded-lg"
            eager
            errorLabel={t("imageError")}
            path={item.imageCutout}
          />
          {!item.imageIsCutout && (
            <p className="text-muted-foreground text-xs">{t("notCutout")}</p>
          )}
        </div>
        <div className="grid content-start gap-6">
          <div>
            <h3 className="text-2xl font-semibold tracking-tight">
              {text.type}
            </h3>
            <p className="text-muted-foreground mt-1 text-sm">
              {t("added", {
                date: format.dateTime(new Date(item.createdAt), {
                  dateStyle: "medium",
                }),
              })}
              {item.archivedAt && ` · ${t("archivedLabel")}`}
            </p>
          </div>
          <dl className="divide-border border-border grid divide-y border-y text-sm">
            {rows.map(([label, value]) => (
              <div
                className="grid grid-cols-[8rem_1fr] gap-3 py-2.5"
                key={label}
              >
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-muted-foreground text-sm">{t("historyLater")}</p>
          {error && (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          )}
          {confirmDelete ? (
            <div
              className="border-destructive/40 grid gap-3 rounded-lg border p-4"
              role="group"
            >
              <p className="text-sm font-medium">{t("deleteConfirm")}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      onDeleted(await deleteItem(supabase, item));
                    }, t("deleteError"))
                  }
                  className="bg-destructive hover:bg-destructive/85 text-white"
                  type="button"
                >
                  <Trash2 aria-hidden />
                  {t("deleteConfirmAction")}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => setConfirmDelete(false)}
                  type="button"
                  variant="outline"
                >
                  {t("cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={busy}
                onClick={() => {
                  setDraft(draftFromItem(item));
                  setError(null);
                  onEdit(true);
                }}
                type="button"
              >
                <Pencil aria-hidden />
                {t("edit")}
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    onUpdated(
                      await setArchived(supabase, item, !item.archivedAt),
                    );
                  }, t("updateError"))
                }
                type="button"
                variant="outline"
              >
                {item.archivedAt ? (
                  <ArchiveRestore aria-hidden />
                ) : (
                  <Archive aria-hidden />
                )}
                {item.archivedAt ? t("unarchive") : t("archive")}
              </Button>
              <Button
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
                type="button"
                variant="ghost"
              >
                <Trash2 aria-hidden />
                {t("delete")}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
