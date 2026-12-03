"use client";

import {
  Footprints,
  Gem,
  Layers,
  Search,
  Shirt,
  ShoppingBag,
  Snowflake,
  Spool,
  Wind,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  allowsSleeveLength,
  groupCodes,
  materials,
  occasions,
  patterns,
  seasons,
  sleeveLengths,
  statuses,
  type Category,
  type GroupCode,
} from "./attributes";
import { wardrobeColorPalette } from "./color-palette";
import {
  selectCategory,
  toggleColor,
  validateDraft,
  withSeasonSuggestion,
  type DraftProblem,
  type ItemDraft,
} from "./item-draft";
import { normalizeSearch, searchCategories } from "./wardrobe-filters";

export const fieldClass =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 min-h-11 w-full rounded-lg border px-3 py-2 text-base outline-none focus-visible:ring-3";

export const groupIcons: Record<GroupCode, LucideIcon> = {
  tops: Shirt,
  shirts: Shirt,
  knitwear: Spool,
  jackets: Layers,
  coats: Snowflake,
  trousers: Wind,
  skirts: Wind,
  dresses: Shirt,
  hosiery: Footprints,
  footwear: Footprints,
  bags: ShoppingBag,
  accessories: Gem,
};

export function Chip({
  pressed,
  onClick,
  children,
  className,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      aria-pressed={pressed}
      className={cn(
        "focus-visible:ring-ring/50 inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-sm font-medium transition-colors outline-none focus-visible:ring-3",
        pressed
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background hover:bg-muted",
        className,
      )}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

function ChipGroup({
  legend,
  hint,
  children,
}: {
  legend: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <fieldset className="grid gap-2.5">
      <legend className="mb-2.5 text-sm font-semibold">{legend}</legend>
      {hint}
      <div className="flex flex-wrap gap-2">{children}</div>
    </fieldset>
  );
}

function toggle<T>(values: readonly T[], value: T) {
  return values.includes(value)
    ? values.filter((entry) => entry !== value)
    : [...values, value];
}

export function useCategoryLabel() {
  const taxonomy = useTranslations("WardrobeTaxonomy");
  return (category: Category) =>
    category.customName ??
    (category.code ? taxonomy(`categories.${category.code}`) : "");
}

function TypePicker({
  categories,
  categoryMap,
  recentIds,
  selectedId,
  onSelect,
  onCreateCustom,
}: {
  categories: readonly Category[];
  categoryMap: ReadonlyMap<string, Category>;
  recentIds: readonly string[];
  selectedId: string | null;
  onSelect: (category: Category) => void;
  onCreateCustom: (base: Category, name: string) => Promise<void>;
}) {
  const t = useTranslations("Wardrobe");
  const taxonomy = useTranslations("WardrobeTaxonomy");
  const label = useCategoryLabel();
  const searchId = useId();
  const selected = selectedId ? categoryMap.get(selectedId) : undefined;
  const [group, setGroup] = useState<GroupCode | null>(selected?.group ?? null);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [customError, setCustomError] = useState(false);

  const searchTerms = (category: Category) => {
    const terms = [label(category), taxonomy(`groups.${category.group}`)];
    if (category.templateId) {
      const base = categoryMap.get(category.templateId);
      if (base) terms.push(label(base));
    }
    return terms;
  };
  const results = searchCategories(categories, query, searchTerms);
  const recent = recentIds.flatMap((id) => categoryMap.get(id) ?? []);
  const shown = query.trim()
    ? results
    : group
      ? categories.filter((category) => category.group === group)
      : recent;
  const trimmed = query.trim();
  const exactMatch = categories.some(
    (category) => normalizeSearch(label(category)) === normalizeSearch(trimmed),
  );

  async function createCustom() {
    if (!selected || !trimmed) return;
    setCreating(true);
    setCustomError(false);
    try {
      await onCreateCustom(
        selected.templateId
          ? (categoryMap.get(selected.templateId) ?? selected)
          : selected,
        trimmed,
      );
      setQuery("");
    } catch {
      setCustomError(true);
    } finally {
      setCreating(false);
    }
  }

  return (
    <fieldset className="grid gap-3">
      <legend className="mb-3 text-base font-semibold">{t("type")}</legend>
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {groupCodes.map((code) => {
          const Icon = groupIcons[code];
          return (
            <Chip
              key={code}
              onClick={() => {
                setGroup(group === code ? null : code);
                setQuery("");
              }}
              pressed={group === code && !query.trim()}
            >
              <Icon aria-hidden className="size-4" />
              {taxonomy(`groups.${code}`)}
            </Chip>
          );
        })}
      </div>
      <label className="relative block" htmlFor={searchId}>
        <span className="sr-only">{t("typeSearch")}</span>
        <Search
          aria-hidden
          className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
        />
        <input
          autoComplete="off"
          className={cn(fieldClass, "pl-9")}
          id={searchId}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("typeSearch")}
          type="search"
          value={query}
        />
      </label>
      {!query.trim() && !group && recent.length > 0 && (
        <p className="text-muted-foreground text-sm">{t("recent")}</p>
      )}
      {shown.length > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {shown.map((category) => {
            const Icon = groupIcons[category.group];
            return (
              <button
                aria-pressed={category.id === selectedId}
                className={cn(
                  "focus-visible:ring-ring/50 flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-lg border px-2 py-3 text-center text-sm leading-tight outline-none focus-visible:ring-3",
                  category.id === selectedId
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background hover:bg-muted",
                )}
                key={category.id}
                onClick={() => onSelect(category)}
                type="button"
              >
                <Icon aria-hidden className="size-5" />
                {label(category)}
              </button>
            );
          })}
        </div>
      )}
      {trimmed && !results.length && (
        <p className="text-muted-foreground text-sm">
          {t("noTypeMatch", { query: trimmed })}
        </p>
      )}
      {trimmed && !exactMatch && (
        <div className="grid gap-2">
          {selected ? (
            <Button
              disabled={creating}
              onClick={() => void createCustom()}
              type="button"
              variant="outline"
            >
              {t("customType", {
                name: trimmed,
                base: label(
                  selected.templateId
                    ? (categoryMap.get(selected.templateId) ?? selected)
                    : selected,
                ),
              })}
            </Button>
          ) : (
            <p className="text-muted-foreground text-sm">
              {t("customTypeHint", { name: trimmed })}
            </p>
          )}
          {customError && (
            <p className="text-destructive text-sm" role="alert">
              {t("customTypeError")}
            </p>
          )}
        </div>
      )}
      {selected && !shown.some((category) => category.id === selected.id) && (
        <p className="text-sm">
          <Chip onClick={() => setGroup(selected.group)} pressed>
            {label(selected)}
          </Chip>
        </p>
      )}
    </fieldset>
  );
}

export function ItemForm({
  draft,
  onChange,
  categories,
  categoryMap,
  recentIds,
  preview,
  notices,
  colorsDetected = true,
  extra,
  submitLabel,
  busy,
  canSubmit = true,
  error,
  onSubmit,
  onCancel,
  onCreateCustomCategory,
}: {
  draft: ItemDraft;
  onChange: (draft: ItemDraft) => void;
  categories: readonly Category[];
  categoryMap: ReadonlyMap<string, Category>;
  recentIds: readonly string[];
  preview?: ReactNode;
  notices?: ReactNode;
  colorsDetected?: boolean;
  extra?: ReactNode;
  submitLabel: string;
  busy: boolean;
  canSubmit?: boolean;
  error: string | null;
  onSubmit: () => void;
  onCancel: () => void;
  onCreateCustomCategory: (base: Category, name: string) => Promise<Category>;
}) {
  const t = useTranslations("Wardrobe");
  const colorNames = useTranslations("WardrobeColors");
  const [attempted, setAttempted] = useState(false);
  const problems = useMemo(
    () => validateDraft(draft, categoryMap),
    [categoryMap, draft],
  );
  const category = draft.categoryId
    ? categoryMap.get(draft.categoryId)
    : undefined;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAttempted(true);
    if (problems.length) return;
    onSubmit();
  }

  function update(changes: Partial<ItemDraft>, suggest = false) {
    const next = { ...draft, ...changes };
    onChange(suggest ? withSeasonSuggestion(next, categoryMap) : next);
  }

  const problemMessages: Record<DraftProblem, string> = {
    category: t("problems.category"),
    colors: t("problems.colors"),
    seasons: t("problems.seasons"),
    price: t("problems.price"),
    date: t("problems.date"),
  };

  return (
    <form className="grid gap-7" noValidate onSubmit={submit}>
      {preview}
      {notices}
      <TypePicker
        categories={categories}
        categoryMap={categoryMap}
        onCreateCustom={async (base, name) => {
          const created = await onCreateCustomCategory(base, name);
          onChange(
            selectCategory(
              draft,
              created,
              new Map(categoryMap).set(created.id, created),
            ),
          );
        }}
        onSelect={(selected) =>
          onChange(selectCategory(draft, selected, categoryMap))
        }
        recentIds={recentIds}
        selectedId={draft.categoryId}
      />

      <ChipGroup
        hint={
          <p className="text-muted-foreground text-sm">
            {colorsDetected ? t("colorsHint") : t("colorsMissing")}
          </p>
        }
        legend={t("colors")}
      >
        {wardrobeColorPalette.map((swatch) => {
          const selected = draft.colors.find(
            (color) => color.paletteKey === swatch.key,
          );
          return (
            <Chip
              key={swatch.key}
              onClick={() =>
                update({ colors: toggleColor(draft.colors, swatch.key) })
              }
              pressed={Boolean(selected)}
            >
              <span
                aria-hidden
                className="border-border size-4 rounded-full border"
                style={{ backgroundColor: selected?.hex ?? swatch.hex }}
              />
              {colorNames(swatch.key)}
              {selected && (
                <span className="tabular-nums opacity-80">
                  {Math.round(selected.percentage)}%
                </span>
              )}
            </Chip>
          );
        })}
      </ChipGroup>

      <ChipGroup legend={t("materials")}>
        {materials.map((material) => (
          <Chip
            key={material}
            onClick={() =>
              update({ materials: toggle(draft.materials, material) }, true)
            }
            pressed={draft.materials.includes(material)}
          >
            {t(`materialValues.${material}`)}
          </Chip>
        ))}
      </ChipGroup>

      {category && allowsSleeveLength(category.zone) && (
        <ChipGroup legend={t("sleeve")}>
          {sleeveLengths.map((sleeve) => (
            <Chip
              key={sleeve}
              onClick={() =>
                update(
                  {
                    sleeveLength: draft.sleeveLength === sleeve ? null : sleeve,
                  },
                  true,
                )
              }
              pressed={draft.sleeveLength === sleeve}
            >
              {t(`sleeveValues.${sleeve}`)}
            </Chip>
          ))}
        </ChipGroup>
      )}

      <ChipGroup
        hint={
          draft.categoryId && !draft.seasonEdited ? (
            <p
              className={cn(
                "text-sm",
                draft.seasonNeedsConfirmation
                  ? "text-foreground font-medium"
                  : "text-muted-foreground",
              )}
            >
              {draft.seasonNeedsConfirmation
                ? t("seasonConfirm")
                : t("seasonSuggested")}
            </p>
          ) : undefined
        }
        legend={t("seasons")}
      >
        {seasons.map((season) => (
          <Chip
            key={season}
            onClick={() =>
              update({
                seasons: toggle(draft.seasons, season),
                seasonEdited: true,
              })
            }
            pressed={draft.seasons.includes(season)}
          >
            {t(`seasonValues.${season}`)}
          </Chip>
        ))}
      </ChipGroup>

      <ChipGroup
        hint={
          <p className="text-muted-foreground text-sm">{t("warmthHint")}</p>
        }
        legend={t("warmth")}
      >
        {[1, 2, 3, 4, 5].map((value) => (
          <Chip
            className="min-w-11 justify-center tabular-nums"
            key={value}
            onClick={() => update({ warmth: value, seasonEdited: true })}
            pressed={draft.warmth === value}
          >
            <span aria-hidden>{value}</span>
            <span className="sr-only">{t("warmthValue", { value })}</span>
          </Chip>
        ))}
      </ChipGroup>

      <ChipGroup legend={t("pattern")}>
        {patterns.map((pattern) => (
          <Chip
            key={pattern}
            onClick={() =>
              update({ pattern: draft.pattern === pattern ? null : pattern })
            }
            pressed={draft.pattern === pattern}
          >
            {t(`patternValues.${pattern}`)}
          </Chip>
        ))}
      </ChipGroup>

      <ChipGroup legend={t("occasions")}>
        {occasions.map((occasion) => (
          <Chip
            key={occasion}
            onClick={() =>
              update({ occasions: toggle(draft.occasions, occasion) })
            }
            pressed={draft.occasions.includes(occasion)}
          >
            {t(`occasionValues.${occasion}`)}
          </Chip>
        ))}
      </ChipGroup>

      <ChipGroup legend={t("status")}>
        {statuses.map((status) => (
          <Chip
            key={status}
            onClick={() => update({ status })}
            pressed={draft.status === status}
          >
            {t(`statusValues.${status}`)}
          </Chip>
        ))}
      </ChipGroup>

      <details className="border-border rounded-lg border px-4 py-3">
        <summary className="focus-visible:outline-ring cursor-pointer rounded-sm text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2">
          {t("details")}
        </summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="grid gap-2 text-sm font-medium">
            {t("brand")}
            <input
              className={fieldClass}
              maxLength={80}
              onChange={(event) => update({ brand: event.target.value })}
              value={draft.brand}
            />
          </label>
          <label className="grid gap-2 text-sm font-medium">
            {t("size")}
            <input
              className={fieldClass}
              maxLength={40}
              onChange={(event) => update({ size: event.target.value })}
              value={draft.size}
            />
          </label>
          <label className="grid gap-2 text-sm font-medium">
            {t("price")}
            <input
              className={fieldClass}
              inputMode="decimal"
              onChange={(event) => update({ price: event.target.value })}
              value={draft.price}
            />
          </label>
          <label className="grid gap-2 text-sm font-medium">
            {t("purchasedAt")}
            <input
              className={fieldClass}
              onChange={(event) => update({ purchasedAt: event.target.value })}
              type="date"
              value={draft.purchasedAt}
            />
          </label>
          <label className="grid gap-2 text-sm font-medium sm:col-span-2">
            {t("notes")}
            <textarea
              className={cn(fieldClass, "min-h-24")}
              maxLength={1000}
              onChange={(event) => update({ notes: event.target.value })}
              value={draft.notes}
            />
          </label>
        </div>
      </details>

      {extra}

      {attempted && problems.length > 0 && (
        <ul
          className="text-destructive grid list-disc gap-1 pl-5 text-sm"
          role="alert"
        >
          {problems.map((problem) => (
            <li key={problem}>{problemMessages[problem]}</li>
          ))}
        </ul>
      )}
      {error && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
      <div className="bg-background/95 border-border sticky bottom-0 -mx-1 flex gap-2 border-t px-1 py-3 backdrop-blur-sm">
        <Button
          className="min-h-11 flex-1"
          disabled={busy || !canSubmit}
          type="submit"
        >
          {busy ? t("saving") : submitLabel}
        </Button>
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={onCancel}
          type="button"
          variant="outline"
        >
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
