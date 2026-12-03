"use client";

import useEmblaCarousel from "embla-carousel-react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Heart,
  Layers,
  LoaderCircle,
  Lock,
  LockOpen,
  Minus,
  Move,
  Plus,
  RotateCcw,
  TriangleAlert,
  X,
} from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { useTranslations } from "next-intl";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { cn } from "@/lib/utils";
import {
  occasions as occasionValues,
  seasons as seasonValues,
  type Category,
  type Occasion,
  type Season,
} from "@/features/wardrobe/attributes";
import { wardrobeColorPalette } from "@/features/wardrobe/color-palette";
import { fieldClass, useCategoryLabel } from "@/features/wardrobe/item-form";
import type { WardrobeItem } from "@/features/wardrobe/item-draft";
import { WardrobeImage } from "@/features/wardrobe/wardrobe-image";
import type { WardrobeCache } from "@/features/wardrobe/wardrobe-sync";
import { Mannequin } from "./mannequin";
import { onMannequinChange } from "./mannequin-events";
import type { OutfitSaveOutcome, OutfitSaveRequest } from "./use-saved-outfits";
import { useOutfitExport } from "./use-outfit-export";
import {
  calculateMannequin,
  mannequinViewBox,
  type AnchorBox,
} from "./mannequin-geometry";
import { layoutOutfitPieces } from "./outfit-composition";
import {
  adjustToJson,
  clampAdjust,
  effectiveAdjust,
  identityAdjust,
  parsePieceAdjust,
  type PieceAdjust,
} from "./piece-adjust";
import {
  OutfitExportError,
  type OutfitExportErrorCode,
  type OutfitExportFormat,
  type OutfitExportResult,
} from "./outfit-export-render";
import {
  accessoryZones,
  defaultAccessoryLimits,
  isComplete,
  orderOutfitLayers,
  validateOutfit,
  type AccessoryZone,
  type OutfitCategory,
  type OutfitSlot,
} from "./outfit-builder";
import {
  accessoryCandidates,
  addAccessory,
  canAddAccessory,
  deriveSeasons,
  freeRows,
  guidedSteps,
  hasHosieryBase,
  isAvailable,
  optionalRows,
  pickInRow,
  removeSlot,
  rowCandidates,
  rowsForStep,
  slotInRow,
  toOutfitCategory,
  type RowId,
} from "./outfit-selection";
import {
  loadCreatorProfile,
  saveBuilderMode,
  type BuilderMode,
  type CreatorProfile,
  type SavedOutfit,
  type SavedSlot,
} from "./outfit-store";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;

const profileQueryKey = ["outfit-creator-profile"] as const;

type PendingPick = {
  row: RowId;
  itemId: string | null;
  slots: OutfitSlot[];
  replaced: OutfitSlot[];
};

export function OutfitCreator({
  supabase,
  userId,
  cache,
  items,
  categories,
  online,
  initial,
  onClose,
  onSaveOutfit,
  onAdjustItem,
}: {
  supabase: Supabase;
  userId: string;
  cache: WardrobeCache | null;
  items: WardrobeItem[];
  categories: Category[];
  online: boolean;
  initial?: SavedOutfit;
  onClose: () => void;
  // Saves directly when possible and otherwise queues the save on the device;
  // null when saving needs a connection.
  onSaveOutfit:
    ((request: OutfitSaveRequest) => Promise<OutfitSaveOutcome>) | null;
  // Saves an item's default placement; queued on the device when offline.
  onAdjustItem: (item: WardrobeItem, adjust: object) => Promise<unknown>;
}) {
  const t = useTranslations("Outfits");
  const itemName = useItemName(categories);
  const [profile, setProfile] = useState<CreatorProfile | null>(
    () =>
      cache?.queryClient.getQueryData<CreatorProfile>(profileQueryKey) ?? null,
  );
  const [mode, setMode] = useState<BuilderMode>(profile?.mode ?? "guided");
  const [modeError, setModeError] = useState(false);
  const modeChosen = useRef(false);
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<"clothes" | "accessories">("clothes");
  const [outfitId] = useState(() => initial?.id ?? crypto.randomUUID());
  // Slots of a reopened outfit whose item was deleted, archived or is no
  // longer available stay visible as "unavailable" until removed.
  const [opened] = useState(() => splitSavedSlots(initial, items));
  const [slots, setSlots] = useState<OutfitSlot[]>(opened.slots);
  const [missing, setMissing] = useState<SavedSlot[]>(opened.missing);
  const [locked, setLocked] = useState<ReadonlySet<RowId>>(() => new Set());
  const [pending, setPending] = useState<PendingPick | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [notice, setNotice] = useState<OutfitSaveOutcome["notice"] | null>(
    null,
  );
  // Later saves in this session start from the version the last one created.
  const baseVersion = useRef(initial?.version ?? null);

  const itemMap = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );
  const outfitCategories = useMemo(
    () =>
      new Map(
        categories.map((category) => [category.id, toOutfitCategory(category)]),
      ),
    [categories],
  );
  const categoryOf = useCallback(
    (itemId: string): OutfitCategory | undefined =>
      outfitCategories.get(itemMap.get(itemId)?.categoryId ?? ""),
    [itemMap, outfitCategories],
  );
  const mannequinSettings = useMemo(() => profile?.mannequin ?? {}, [profile]);
  const [adjustDraft, setAdjustDraft] = useState<AdjustDraft | null>(null);
  const [adjustStatus, setAdjustStatus] = useState<"idle" | "saving" | "error">(
    "idle",
  );
  const adjustOf = useCallback(
    (slot: OutfitSlot) =>
      adjustDraft?.itemId === slot.itemId
        ? adjustDraft.adjust
        : effectiveAdjust(
            slot.transform,
            itemMap.get(slot.itemId)?.anchorAdjust,
          ),
    [adjustDraft, itemMap],
  );
  const exportComposition = useOutfitExport(
    mannequinSettings,
    slots,
    itemMap,
    adjustOf,
  );

  // An outfit override lives in the slot and is saved with the outfit. An
  // item adjustment is saved on the item straight away and drops the override.
  const commitAdjust = async () => {
    const draft = adjustDraft;
    if (!draft) return true;
    const item = itemMap.get(draft.itemId);
    const forOutfit = draft.scope === "outfit";
    setAdjustStatus("saving");
    if (!forOutfit && item) {
      const next = adjustToJson(draft.adjust);
      const current = adjustToJson(item.anchorAdjust ?? identityAdjust);
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        try {
          await onAdjustItem(item, next);
        } catch (error) {
          console.error("Item adjustment failed", error);
          setAdjustStatus("error");
          return false;
        }
      }
    }
    setSlots((current) =>
      current.map((slot) => {
        if (slot.itemId !== draft.itemId) return slot;
        const rest = { ...slot };
        delete rest.transform;
        return forOutfit
          ? { ...rest, transform: adjustToJson(draft.adjust, true) }
          : rest;
      }),
    );
    setAdjustDraft((current) =>
      current?.itemId === draft.itemId ? null : current,
    );
    setAdjustStatus("idle");
    setNotice(null);
    return true;
  };

  useEffect(() => {
    if (!online) return;
    let active = true;
    loadCreatorProfile(supabase, userId).then(
      (loaded) => {
        if (!active) return;
        cache?.queryClient.setQueryData(profileQueryKey, loaded);
        setProfile(loaded);
        if (!modeChosen.current) setMode(loaded.mode);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [cache, online, supabase, userId]);

  useEffect(
    () =>
      onMannequinChange((mannequin) =>
        setProfile((current) => {
          if (!current) return current;
          const updated = { ...current, mannequin };
          cache?.queryClient.setQueryData(profileQueryKey, updated);
          return updated;
        }),
      ),
    [cache],
  );

  const changeMode = (free: boolean) => {
    const next: BuilderMode = free ? "free" : "guided";
    modeChosen.current = true;
    setMode(next);
    setModeError(false);
    const updated = profile ? { ...profile, mode: next } : null;
    if (updated) {
      setProfile(updated);
      cache?.queryClient.setQueryData(profileQueryKey, updated);
    }
    if (online) {
      saveBuilderMode(supabase, userId, next).catch(() => setModeError(true));
    }
  };

  const pick = (row: RowId, itemId: string | null) => {
    const change = pickInRow(
      row,
      itemId,
      slots,
      categoryOf,
      itemMap,
      outfitCategories,
    );
    if (!change) return;
    if (change.replaced.length) {
      setPending({ row, itemId, ...change });
      return;
    }
    setPending(null);
    setSlots(change.slots);
    setNotice(null);
  };

  const confirmPending = () => {
    if (!pending) return;
    setSlots(pending.slots);
    setLocked((current) => {
      const next = new Set(current);
      for (const row of freeRows) {
        if (pending.replaced.some((slot) => slotInRow(row, slot))) {
          next.delete(row);
        }
      }
      return next;
    });
    setPending(null);
    setNotice(null);
  };

  const toggleLock = (row: RowId) =>
    setLocked((current) => {
      const next = new Set(current);
      if (next.has(row)) next.delete(row);
      else next.add(row);
      return next;
    });

  const complete = isComplete(slots) && !missing.length;
  const currentStep = guidedSteps[step];
  const rows =
    mode === "free"
      ? freeRows.filter(
          (row) =>
            row !== "hosiery" ||
            hasHosieryBase(slots, categoryOf) ||
            slots.some((slot) => slotInRow("hosiery", slot)),
        )
      : rowsForStep(currentStep, slots, categoryOf);

  const rowLabel = (row: RowId) => t(`steps.${row}`);

  const carousels = rows.map((row) => {
    const candidates = rowCandidates(row, items, slots, categoryOf);
    const selected = slots.find((slot) => slotInRow(row, slot))?.itemId ?? null;
    return (
      <SlotCarousel
        candidates={candidates}
        itemName={itemName}
        key={row}
        label={rowLabel(row)}
        locked={locked.has(row)}
        onPick={(itemId) => pick(row, itemId)}
        onToggleLock={() => toggleLock(row)}
        optional={optionalRows.has(row)}
        pendingId={pending?.row === row ? pending.itemId : undefined}
        row={row}
        selectedId={selected}
      />
    );
  });

  const lowerCovered =
    mode === "guided" && currentStep === "lower" && rows.length === 0;

  return (
    <MotionConfig reducedMotion="user">
      <section
        aria-labelledby="outfit-creator-title"
        className="grid gap-6"
        data-testid="outfit-creator"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="grid gap-1">
            <h3
              className="text-2xl font-medium tracking-[-0.02em]"
              id="outfit-creator-title"
            >
              {initial ? t("editTitle") : t("creatorTitle")}
            </h3>
            {phase === "clothes" && mode === "guided" && (
              <p className="text-muted-foreground text-sm tabular-nums">
                {t("stepProgress", {
                  current: step + 1,
                  total: guidedSteps.length,
                })}
              </p>
            )}
          </div>
          <div className="flex items-center gap-3">
            {phase === "clothes" && (
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium">
                <input
                  checked={mode === "free"}
                  className="peer sr-only"
                  onChange={(event) => changeMode(event.target.checked)}
                  role="switch"
                  type="checkbox"
                />
                <span
                  aria-hidden
                  className="bg-input peer-checked:bg-primary peer-focus-visible:ring-ring/50 relative h-6 w-10 rounded-full transition-colors peer-focus-visible:ring-3 after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-white after:shadow-[0_1px_2px_rgb(0_0_0/0.2)] after:transition-transform peer-checked:after:translate-x-4"
                />
                {t("freeMode")}
              </label>
            )}
            <Button
              aria-label={t("close")}
              className="size-11"
              onClick={onClose}
              size="icon"
              type="button"
              variant="ghost"
            >
              <X aria-hidden />
            </Button>
          </div>
        </div>
        {modeError && (
          <p className="text-muted-foreground text-sm" role="status">
            {t("modeSaveError")}
          </p>
        )}

        <div className="grid gap-8 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:items-start">
          <OutfitPreview
            adjustDraft={adjustDraft}
            adjustOf={adjustOf}
            adjustStatus={adjustStatus}
            exportComposition={exportComposition}
            fileName={initial?.name ?? t("exportFileName")}
            itemMap={itemMap}
            itemName={itemName}
            missing={missing}
            onAdjustDraft={(draft) => {
              setAdjustDraft(draft);
              setAdjustStatus("idle");
            }}
            onCommitAdjust={commitAdjust}
            settings={mannequinSettings}
            slots={slots}
          />

          <div className="grid min-w-0 gap-6">
            {missing.length > 0 && (
              <div
                className="border-destructive/40 bg-destructive/5 grid justify-items-start gap-3 rounded-lg border p-4 text-sm"
                role="alert"
              >
                <p className="flex gap-2">
                  <TriangleAlert
                    aria-hidden
                    className="text-destructive mt-0.5 size-4 shrink-0"
                  />
                  {t("unavailableWarning", { count: missing.length })}
                </p>
                <Button
                  onClick={() => setMissing([])}
                  type="button"
                  variant="outline"
                >
                  {t("removeUnavailable")}
                </Button>
              </div>
            )}

            {pending && (
              <div
                className="border-border bg-card grid gap-3 rounded-lg border p-4 shadow-[0_8px_24px_-12px_rgb(60_40_20/0.25)]"
                data-testid="outfit-conflict"
                role="alertdialog"
                aria-labelledby="outfit-conflict-title"
              >
                <p className="font-medium" id="outfit-conflict-title">
                  {t("conflictTitle")}
                </p>
                <p className="text-muted-foreground text-sm">
                  {t("conflictBody", {
                    item: pending.itemId
                      ? nameOf(pending.itemId, itemMap, itemName)
                      : `${rowLabel(pending.row)}: ${t("nothing")}`,
                    items: pending.replaced
                      .map((slot) => nameOf(slot.itemId, itemMap, itemName))
                      .join(", "),
                  })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={confirmPending} type="button">
                    {t("conflictReplace")}
                  </Button>
                  <Button
                    onClick={() => setPending(null)}
                    type="button"
                    variant="outline"
                  >
                    {t("conflictKeep")}
                  </Button>
                </div>
              </div>
            )}

            {phase === "clothes" ? (
              <>
                <AnimatePresence initial={false} mode="wait">
                  <motion.div
                    animate={{ opacity: 1, x: 0 }}
                    className="grid gap-6"
                    exit={{ opacity: 0, x: -12 }}
                    initial={{ opacity: 0, x: 12 }}
                    key={mode === "free" ? "free" : currentStep}
                    transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  >
                    {carousels}
                    {lowerCovered && (
                      <p className="text-muted-foreground text-sm">
                        {t("lowerCovered")}
                      </p>
                    )}
                  </motion.div>
                </AnimatePresence>
                <div className="border-border flex flex-wrap items-center gap-3 border-t pt-5">
                  {mode === "guided" && (
                    <>
                      <Button
                        disabled={step === 0}
                        onClick={() => setStep((value) => value - 1)}
                        type="button"
                        variant="outline"
                      >
                        <ChevronLeft aria-hidden />
                        {t("previous")}
                      </Button>
                      {step < guidedSteps.length - 1 && (
                        <Button
                          onClick={() => setStep((value) => value + 1)}
                          type="button"
                          variant="outline"
                        >
                          {t("next")}
                          <ChevronRight aria-hidden />
                        </Button>
                      )}
                    </>
                  )}
                  {(mode === "free" || step === guidedSteps.length - 1) && (
                    <Button
                      aria-describedby={
                        complete ? undefined : "outfit-incomplete-hint"
                      }
                      disabled={!complete || Boolean(pending)}
                      onClick={() => setPhase("accessories")}
                      type="button"
                    >
                      {t("continueAccessories")}
                    </Button>
                  )}
                  {!complete && (
                    <p
                      className="text-muted-foreground basis-full text-sm"
                      id="outfit-incomplete-hint"
                    >
                      {t("incompleteHint")}
                    </p>
                  )}
                </div>
              </>
            ) : (
              <AccessoryStep
                categoryOf={categoryOf}
                itemMap={itemMap}
                itemName={itemName}
                items={items}
                onBack={() => setPhase("clothes")}
                onChange={(next) => {
                  setSlots(next);
                  setNotice(null);
                }}
                onSave={async () => {
                  if (await commitAdjust()) setSaveOpen(true);
                }}
                slots={slots}
              />
            )}
            {notice && (
              <p className="text-sm font-medium" role="status">
                {t(notice)}
              </p>
            )}
          </div>
        </div>
        <SaveDialog
          initial={initial}
          itemMap={itemMap}
          onOpenChange={setSaveOpen}
          onSave={async (details) => {
            const issues = validateOutfit(
              slots,
              outfitCategories,
              itemMap,
              defaultAccessoryLimits,
            );
            if (issues.length) throw new InvalidOutfitError();
            if (!onSaveOutfit) throw new Error("Saving needs a connection.");
            // A missing thumbnail must not block saving; the list then shows
            // the item photos instead.
            let thumbnail: Blob | null = null;
            try {
              thumbnail =
                (await exportComposition(["thumbnail"])).thumbnail ?? null;
              if (!thumbnail) throw new OutfitExportError("export-failed");
            } catch (error) {
              console.error("Outfit thumbnail failed", error);
            }
            const outcome = await onSaveOutfit({
              outfitId,
              details,
              slots,
              thumbnail,
              baseVersion: baseVersion.current,
            });
            if (outcome.version !== null) baseVersion.current = outcome.version;
            setSaveOpen(false);
            setNotice(outcome.notice);
          }}
          online={online}
          queueable={Boolean(onSaveOutfit)}
          open={saveOpen}
          slots={slots}
        />
      </section>
    </MotionConfig>
  );
}

class InvalidOutfitError extends Error {}

const moveStep = 0.02;
const scaleStep = 0.05;

type Gesture = {
  itemId: string;
  scope: AdjustDraft["scope"];
  anchor: AnchorBox;
  pointers: Map<number, { x: number; y: number }>;
  start: PieceAdjust;
  latest: PieceAdjust;
  origin: { x: number; y: number; spread: number };
};

type AdjustDraft = {
  itemId: string;
  adjust: PieceAdjust;
  scope: "item" | "outfit";
};

function splitSavedSlots(
  initial: SavedOutfit | undefined,
  items: readonly WardrobeItem[],
) {
  const slots: OutfitSlot[] = [];
  const missing: SavedSlot[] = [];
  for (const slot of initial?.slots ?? []) {
    const item = slot.itemId
      ? items.find((candidate) => candidate.id === slot.itemId)
      : undefined;
    if (item && slot.itemId && isAvailable(item)) {
      slots.push({ ...slot, itemId: slot.itemId });
    } else {
      missing.push(slot);
    }
  }
  return { slots, missing };
}

function nameOf(
  itemId: string,
  itemMap: ReadonlyMap<string, WardrobeItem>,
  itemName: (item: WardrobeItem) => string,
) {
  const item = itemMap.get(itemId);
  return item ? itemName(item) : "";
}

function useItemName(categories: Category[]) {
  const colors = useTranslations("WardrobeColors");
  const categoryLabel = useCategoryLabel();
  const map = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  );
  return useCallback(
    (item: WardrobeItem) => {
      const category = map.get(item.categoryId);
      const label = category ? categoryLabel(category) : "";
      const color = item.colors[0]?.paletteKey;
      return [label, color ? colors(color) : null].filter(Boolean).join(" · ");
    },
    [categoryLabel, colors, map],
  );
}

function SlotCarousel({
  row,
  label,
  candidates,
  selectedId,
  pendingId,
  optional,
  locked,
  itemName,
  onPick,
  onToggleLock,
}: {
  row: RowId;
  label: string;
  candidates: WardrobeItem[];
  selectedId: string | null;
  pendingId: string | null | undefined;
  optional: boolean;
  locked: boolean;
  itemName: (item: WardrobeItem) => string;
  onPick: (itemId: string | null) => void;
  onToggleLock: () => void;
}) {
  const t = useTranslations("Outfits");
  const slides = useMemo<(WardrobeItem | null)[]>(
    () => [null, ...candidates],
    [candidates],
  );
  const shownId = pendingId === undefined ? selectedId : pendingId;
  const target = Math.max(
    0,
    slides.findIndex((slide) => (slide?.id ?? null) === shownId),
  );
  const slideKey = slides.map((slide) => slide?.id ?? "").join(",");
  const [startIndex] = useState(target);
  const [viewport, api] = useEmblaCarousel({
    align: "center",
    containScroll: false,
    startIndex,
    watchDrag: !locked,
  });
  const [index, setIndex] = useState(target);
  const pickRef = useRef(onPick);
  const slidesRef = useRef(slides);
  useEffect(() => {
    pickRef.current = onPick;
    slidesRef.current = slides;
  });

  useEffect(() => {
    if (!api) return;
    const select = () => setIndex(api.selectedScrollSnap());
    const settle = () => {
      const slide = slidesRef.current[api.selectedScrollSnap()];
      pickRef.current(slide?.id ?? null);
    };
    api.on("select", select).on("settle", settle);
    return () => {
      api.off("select", select).off("settle", settle);
    };
  }, [api]);

  // Follows choices made elsewhere: a declined replacement, a conflict that
  // removed this row's item, or a reopened outfit. Only reacts when the
  // choice or the set of slides changes, never mid-swipe.
  useEffect(() => {
    if (!api) return;
    api.reInit();
    if (api.selectedScrollSnap() !== target) api.scrollTo(target, true);
  }, [api, target, slideKey]);

  const current = slides[index] ?? null;
  // Arrows and taps are discrete choices, applied at once so a quick "Next"
  // cannot outrun the scroll animation. Swipes apply when they settle.
  const goTo = (position: number) => {
    if (!api || position < 0 || position >= slides.length) return;
    api.scrollTo(position);
    onPick(slides[position]?.id ?? null);
  };

  return (
    <div
      className="grid gap-3"
      data-row={row}
      data-testid={`outfit-row-${row}`}
    >
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-base font-medium" id={`outfit-row-${row}-label`}>
          {label}
        </h4>
        <p
          aria-live="polite"
          className="text-muted-foreground truncate text-sm"
        >
          {current
            ? itemName(current)
            : optional
              ? t("nothing")
              : t("notChosen")}
        </p>
      </div>
      {candidates.length === 0 ? (
        <p className="text-muted-foreground border-border rounded-lg border border-dashed p-4 text-sm">
          {t("noItems")}
        </p>
      ) : (
        <div className="flex items-center gap-2">
          <Button
            aria-label={t("previousItem", { row: label })}
            className="size-11 shrink-0"
            disabled={locked || index === 0}
            onClick={() => goTo(index - 1)}
            size="icon"
            type="button"
            variant="outline"
          >
            <ChevronLeft aria-hidden />
          </Button>
          <div
            aria-labelledby={`outfit-row-${row}-label`}
            aria-roledescription="carousel"
            className="min-w-0 flex-1 overflow-hidden"
            ref={viewport}
            role="group"
          >
            <div className="flex touch-pan-y">
              {slides.map((slide, position) => {
                const near = Math.abs(position - index) <= 2;
                const active = position === index;
                return (
                  <div
                    aria-hidden={!active}
                    className="min-w-0 shrink-0 grow-0 basis-1/3 px-1 sm:basis-1/4"
                    key={slide?.id ?? "none"}
                  >
                    <button
                      aria-label={
                        slide
                          ? `${itemName(slide)}. ${t(locked ? "unlock" : "lock", { row: label })}`
                          : undefined
                      }
                      aria-pressed={slide ? locked : undefined}
                      className={cn(
                        "focus-visible:ring-ring/50 relative block aspect-square w-full overflow-hidden rounded-lg border outline-none focus-visible:ring-3",
                        active
                          ? "border-primary bg-card shadow-[0_6px_16px_-10px_rgb(60_40_20/0.45)]"
                          : "border-border bg-muted/60 opacity-60",
                        !slide && "cursor-default",
                      )}
                      data-testid={
                        slide ? `outfit-slide-${slide.id}` : "outfit-slide-none"
                      }
                      onClick={() => {
                        if (!active) {
                          if (!locked) goTo(position);
                          return;
                        }
                        if (slide && selectedId === slide.id) onToggleLock();
                      }}
                      tabIndex={active ? 0 : -1}
                      type="button"
                    >
                      {slide ? (
                        <WardrobeImage
                          alt=""
                          className="size-full bg-transparent p-1.5"
                          eager={near}
                          errorLabel={t("unavailableItem")}
                          fit="contain"
                          path={slide.imageThumb}
                        />
                      ) : (
                        <span className="text-muted-foreground flex size-full items-center justify-center p-2 text-center text-xs">
                          {optional ? t("nothing") : t("notChosen")}
                        </span>
                      )}
                      {active && slide && locked && (
                        <span className="bg-primary text-primary-foreground absolute top-1.5 right-1.5 flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.7rem] font-medium">
                          <Lock aria-hidden className="size-3" />
                          {t("locked")}
                        </span>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
          <Button
            aria-label={t("nextItem", { row: label })}
            className="size-11 shrink-0"
            disabled={locked || index >= slides.length - 1}
            onClick={() => goTo(index + 1)}
            size="icon"
            type="button"
            variant="outline"
          >
            <ChevronRight aria-hidden />
          </Button>
          <Button
            aria-label={t(locked ? "unlock" : "lock", { row: label })}
            aria-pressed={locked}
            className="size-11 shrink-0"
            disabled={!selectedId}
            onClick={onToggleLock}
            size="icon"
            type="button"
            variant={locked ? "default" : "ghost"}
          >
            {locked ? <Lock aria-hidden /> : <LockOpen aria-hidden />}
          </Button>
        </div>
      )}
    </div>
  );
}

const roleKeys: Partial<Record<string, RowId>> = {
  "upper:1": "base",
  "whole:1": "base",
  "upper:2": "mid",
  "upper:3": "outer",
  "lower:1": "lower",
  "lower:0": "hosiery",
  "feet:0": "feet",
};

function OutfitPreview({
  slots,
  missing,
  settings,
  itemMap,
  itemName,
  exportComposition,
  fileName,
  adjustOf,
  adjustDraft,
  adjustStatus,
  onAdjustDraft,
  onCommitAdjust,
}: {
  slots: OutfitSlot[];
  missing: SavedSlot[];
  settings: CreatorProfile["mannequin"];
  itemMap: ReadonlyMap<string, WardrobeItem>;
  itemName: (item: WardrobeItem) => string;
  exportComposition: (
    formats: OutfitExportFormat[],
  ) => Promise<OutfitExportResult>;
  fileName: string;
  adjustOf: (slot: OutfitSlot) => PieceAdjust;
  adjustDraft: AdjustDraft | null;
  adjustStatus: "idle" | "saving" | "error";
  onAdjustDraft: (draft: AdjustDraft | null) => void;
  onCommitAdjust: () => Promise<boolean>;
}) {
  const t = useTranslations("Outfits");
  const colorNames = useTranslations("WardrobeColors");
  const [showLayers, setShowLayers] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<OutfitExportErrorCode | null>(
    null,
  );
  const anchors = useMemo(
    () => calculateMannequin(settings).anchors,
    [settings],
  );
  const ordered = orderOutfitLayers(slots);
  const placed = layoutOutfitPieces(slots, anchors, adjustOf);
  const [adjusting, setAdjusting] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const selected = adjustDraft?.itemId ?? null;

  const draftFor = (slot: OutfitSlot): AdjustDraft => ({
    itemId: slot.itemId,
    adjust: adjustOf(slot),
    scope: parsePieceAdjust(slot.transform) ? "outfit" : "item",
  });
  const select = (slot: OutfitSlot) => {
    if (selected === slot.itemId) return;
    if (!adjustDraft) {
      onAdjustDraft(draftFor(slot));
      return;
    }
    // The previous piece is committed before the next one is picked, so its
    // change is never dropped.
    void onCommitAdjust().then((saved) => {
      if (saved) onAdjustDraft(draftFor(slot));
    });
  };
  const change = (update: (adjust: PieceAdjust) => PieceAdjust) => {
    if (!adjustDraft) return;
    onAdjustDraft({
      ...adjustDraft,
      adjust: clampAdjust(update(adjustDraft.adjust)),
    });
  };
  const finish = async () => {
    if (await onCommitAdjust()) setAdjusting(false);
  };

  const gestureCentre = (points: Iterable<{ x: number; y: number }>) => {
    const list = [...points];
    const x = list.reduce((sum, point) => sum + point.x, 0) / list.length;
    const y = list.reduce((sum, point) => sum + point.y, 0) / list.length;
    const spread =
      list.length > 1
        ? Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y)
        : 0;
    return { x, y, spread };
  };
  // Each change in the number of fingers restarts the gesture from the
  // current adjustment, so lifting one finger of a pinch does not jump.
  const restartGesture = (current: Gesture) => {
    current.start = current.latest;
    current.origin = gestureCentre(current.pointers.values());
  };
  const piecePointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
    slot: OutfitSlot,
    anchor: AnchorBox,
  ) => {
    if (!adjusting || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    // Touching another piece first saves the current one; dragging starts
    // with the next touch.
    if (adjustDraft && adjustDraft.itemId !== slot.itemId) {
      select(slot);
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    if (gesture.current?.itemId !== slot.itemId) {
      const draft = adjustDraft ?? draftFor(slot);
      if (!adjustDraft) onAdjustDraft(draft);
      gesture.current = {
        itemId: slot.itemId,
        scope: draft.scope,
        anchor,
        pointers: new Map(),
        start: draft.adjust,
        latest: draft.adjust,
        origin: { x: 0, y: 0, spread: 0 },
      };
    }
    gesture.current.pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    restartGesture(gesture.current);
  };
  const piecePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    const rect = surface.current?.getBoundingClientRect();
    if (!current || !rect || !current.pointers.has(event.pointerId)) return;
    current.pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    const now = gestureCentre(current.pointers.values());
    const boxWidth =
      (current.anchor.width / mannequinViewBox.width) * rect.width;
    const boxHeight =
      (current.anchor.height / mannequinViewBox.height) * rect.height;
    const next = clampAdjust({
      x: current.start.x + (now.x - current.origin.x) / boxWidth,
      y: current.start.y + (now.y - current.origin.y) / boxHeight,
      scale:
        now.spread && current.origin.spread
          ? current.start.scale * (now.spread / current.origin.spread)
          : current.start.scale,
    });
    current.latest = next;
    onAdjustDraft({
      itemId: current.itemId,
      adjust: next,
      scope: adjustDraft?.scope ?? current.scope,
    });
  };
  const piecePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current?.pointers.delete(event.pointerId)) return;
    if (current.pointers.size) restartGesture(current);
    else gesture.current = null;
  };
  const pieceKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>,
    slot: OutfitSlot,
  ) => {
    if (!adjusting) return;
    const step = event.shiftKey ? moveStep * 5 : moveStep;
    const moves: Record<string, (adjust: PieceAdjust) => PieceAdjust> = {
      ArrowLeft: (adjust) => ({ ...adjust, x: adjust.x - step }),
      ArrowRight: (adjust) => ({ ...adjust, x: adjust.x + step }),
      ArrowUp: (adjust) => ({ ...adjust, y: adjust.y - step }),
      ArrowDown: (adjust) => ({ ...adjust, y: adjust.y + step }),
      "+": (adjust) => ({ ...adjust, scale: adjust.scale + scaleStep }),
      "=": (adjust) => ({ ...adjust, scale: adjust.scale + scaleStep }),
      "-": (adjust) => ({ ...adjust, scale: adjust.scale - scaleStep }),
    };
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      select(slot);
      return;
    }
    if (event.key === "Escape" && selected === slot.itemId) {
      event.preventDefault();
      onAdjustDraft(null);
      return;
    }
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    if (selected !== slot.itemId) {
      select(slot);
      return;
    }
    change(move);
  };

  const downloadPng = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const { png } = await exportComposition(["png"]);
      if (!png) throw new OutfitExportError("export-failed");
      const url = URL.createObjectURL(png);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${fileName.replace(/[\\/:*?"<>|]+/g, "-").trim() || "outfit"}.png`;
      link.click();
      // Safari reads the file after the click handler returns.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      setExportError(
        error instanceof OutfitExportError ? error.code : "export-failed",
      );
    } finally {
      setExporting(false);
    }
  };
  const palette = useMemo(() => {
    const weights = new Map<string, number>();
    for (const slot of slots) {
      for (const color of itemMap.get(slot.itemId)?.colors ?? []) {
        weights.set(
          color.paletteKey,
          (weights.get(color.paletteKey) ?? 0) + color.percentage,
        );
      }
    }
    return [...weights.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .flatMap(([key]) => {
        const entry = wardrobeColorPalette.find((color) => color.key === key);
        return entry ? [entry] : [];
      });
  }, [itemMap, slots]);

  const covered = (slot: OutfitSlot) =>
    (slot.zone === "upper" &&
      slots.some(
        (other) => other.zone === "upper" && other.layerIndex > slot.layerIndex,
      )) ||
    (slot.zone === "whole" &&
      slots.some((other) => other.zone === "upper" && other.layerIndex > 1)) ||
    (slot.zone === "lower" &&
      slot.layerIndex === 0 &&
      slots.some(
        (other) =>
          (other.zone === "lower" && other.layerIndex === 1) ||
          other.zone === "whole",
      ));

  return (
    <div className="grid gap-4 lg:sticky lg:top-6">
      <div
        aria-label={t("preview")}
        className={cn(
          "bg-muted/50 border-border relative mx-auto aspect-[240/600] w-full max-w-[16rem] overflow-hidden rounded-xl border",
          adjusting && "touch-none",
        )}
        data-testid="outfit-preview"
        ref={surface}
        role={adjusting ? "group" : "img"}
      >
        <Mannequin
          className="absolute inset-0 size-full"
          label={t("mannequin")}
          settings={settings}
        />
        <AnimatePresence>
          {placed.map(({ slot, box, anchor }) => {
            const item = itemMap.get(slot.itemId);
            if (!item) return null;
            const active = selected === slot.itemId;
            return (
              <motion.div
                animate={{ opacity: 1, scale: 1 }}
                aria-label={
                  adjusting
                    ? t("adjustPiece", { item: itemName(item) })
                    : undefined
                }
                aria-pressed={adjusting ? active : undefined}
                className={cn(
                  "absolute",
                  adjusting &&
                    "focus-visible:outline-ring cursor-grab rounded-sm outline-offset-2 focus-visible:outline-2 active:cursor-grabbing",
                  active && "outline-primary outline-2 outline-dashed",
                )}
                data-testid={`outfit-piece-${item.id}`}
                onKeyDown={(event) => pieceKeyDown(event, slot)}
                onLostPointerCapture={piecePointerUp}
                onPointerCancel={piecePointerUp}
                onPointerDown={(event) => piecePointerDown(event, slot, anchor)}
                onPointerMove={piecePointerMove}
                onPointerUp={piecePointerUp}
                role={adjusting ? "button" : undefined}
                tabIndex={adjusting ? 0 : undefined}
                exit={{ opacity: 0, scale: 0.96 }}
                initial={{ opacity: 0, scale: 0.96 }}
                key={slot.itemId}
                style={{
                  left: `${(box.x / mannequinViewBox.width) * 100}%`,
                  top: `${(box.y / mannequinViewBox.height) * 100}%`,
                  width: `${(box.width / mannequinViewBox.width) * 100}%`,
                  height: `${(box.height / mannequinViewBox.height) * 100}%`,
                }}
                transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
              >
                <WardrobeImage
                  alt={adjusting ? "" : itemName(item)}
                  className="pointer-events-none size-full bg-transparent select-none"
                  eager
                  errorLabel={t("unavailableItem")}
                  fit="contain"
                  path={item.imageCutout}
                />
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      <div className="grid gap-2">
        <h4 className="text-sm font-medium">{t("palette")}</h4>
        {palette.length ? (
          <ul className="flex flex-wrap gap-2" data-testid="outfit-palette">
            {palette.map((color) => (
              <li
                className="border-border flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-1 text-xs"
                key={color.key}
              >
                <span
                  aria-hidden
                  className="size-4 rounded-full border border-black/10"
                  style={{ backgroundColor: color.hex }}
                />
                {colorNames(color.key)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">{t("paletteEmpty")}</p>
        )}
      </div>

      <div className="grid justify-items-start gap-2">
        <Button
          disabled={!slots.length || exporting}
          onClick={downloadPng}
          type="button"
          variant="outline"
        >
          {exporting ? (
            <LoaderCircle aria-hidden className="animate-spin" />
          ) : (
            <Download aria-hidden />
          )}
          {exporting ? t("exporting") : t("exportPng")}
        </Button>
        {exportError && (
          <p className="text-destructive text-sm" role="alert">
            {t(`exportErrors.${exportError}`)}
          </p>
        )}
      </div>

      <AdjustPanel
        adjusting={adjusting}
        draft={adjustDraft}
        itemMap={itemMap}
        itemName={itemName}
        onChange={change}
        onDone={finish}
        onScope={(scope) =>
          adjustDraft && onAdjustDraft({ ...adjustDraft, scope })
        }
        onSelect={select}
        onStart={() => setAdjusting(true)}
        ordered={ordered}
        status={adjustStatus}
      />

      <div className="grid gap-2">
        <Button
          aria-expanded={showLayers}
          className="justify-self-start"
          disabled={!slots.length && !missing.length}
          onClick={() => setShowLayers((value) => !value)}
          type="button"
          variant="outline"
        >
          <Layers aria-hidden />
          {showLayers ? t("hideLayers") : t("showLayers")}
        </Button>
        {showLayers && (
          <div className="grid gap-2">
            <h4 className="text-muted-foreground text-xs font-medium">
              {t("layersTitle")}
            </h4>
            <ol className="grid gap-1.5" data-testid="outfit-layers">
              {ordered.map((slot) => {
                const item = itemMap.get(slot.itemId);
                const role = roleKeys[`${slot.zone}:${slot.layerIndex}`];
                return (
                  <li
                    className="flex items-center gap-3 text-sm"
                    key={slot.itemId}
                  >
                    {item && (
                      <WardrobeImage
                        alt=""
                        className="size-9 shrink-0 rounded-md"
                        errorLabel=""
                        path={item.imageThumb}
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {item ? itemName(item) : ""}
                    </span>
                    <span className="text-muted-foreground shrink-0 text-xs">
                      {role
                        ? t(`steps.${role}`)
                        : t(`zones.${slot.zone as AccessoryZone}`)}
                      {covered(slot) ? ` · ${t("covered")}` : ""}
                    </span>
                  </li>
                );
              })}
              {missing.map((slot, index) => (
                <li
                  className="text-destructive flex items-center gap-2 text-sm"
                  key={`missing-${index}`}
                >
                  <TriangleAlert aria-hidden className="size-4" />
                  {t("unavailableItem")}
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}

function AdjustPanel({
  adjusting,
  draft,
  ordered,
  itemMap,
  itemName,
  status,
  onStart,
  onSelect,
  onChange,
  onScope,
  onDone,
}: {
  adjusting: boolean;
  draft: AdjustDraft | null;
  ordered: OutfitSlot[];
  itemMap: ReadonlyMap<string, WardrobeItem>;
  itemName: (item: WardrobeItem) => string;
  status: "idle" | "saving" | "error";
  onStart: () => void;
  onSelect: (slot: OutfitSlot) => void;
  onChange: (update: (adjust: PieceAdjust) => PieceAdjust) => void;
  onScope: (scope: AdjustDraft["scope"]) => void;
  onDone: () => Promise<void>;
}) {
  const t = useTranslations("Outfits");
  if (!adjusting) {
    return (
      <Button
        className="justify-self-start"
        disabled={!ordered.length}
        onClick={onStart}
        type="button"
        variant="outline"
      >
        <Move aria-hidden />
        {t("adjust")}
      </Button>
    );
  }
  const item = draft ? itemMap.get(draft.itemId) : undefined;
  const name = item ? itemName(item) : "";
  const move = (dx: number, dy: number) =>
    onChange((adjust) => ({
      ...adjust,
      x: adjust.x + dx * moveStep,
      y: adjust.y + dy * moveStep,
    }));
  const resize = (direction: number) =>
    onChange((adjust) => ({
      ...adjust,
      scale: adjust.scale + direction * scaleStep,
    }));
  const scopeOption =
    "border-border has-checked:border-primary has-checked:bg-primary/10 has-focus-visible:ring-ring/50 flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm has-focus-visible:ring-3";

  return (
    <section
      aria-labelledby="outfit-adjust-title"
      className="border-border grid gap-4 rounded-xl border p-4"
      data-testid="outfit-adjust"
    >
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-sm font-medium" id="outfit-adjust-title">
          {t("adjustTitle")}
        </h4>
        <Button
          disabled={status === "saving"}
          onClick={() => void onDone()}
          size="sm"
          type="button"
        >
          {status === "saving" ? (
            <LoaderCircle aria-hidden className="animate-spin" />
          ) : (
            <Check aria-hidden />
          )}
          {t("adjustDone")}
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">{t("adjustHint")}</p>

      <ul aria-label={t("adjustChoose")} className="flex flex-wrap gap-1.5">
        {ordered.map((slot) => {
          const candidate = itemMap.get(slot.itemId);
          if (!candidate) return null;
          const active = draft?.itemId === slot.itemId;
          return (
            <li key={slot.itemId}>
              <button
                aria-pressed={active}
                className={cn(
                  "border-border hover:bg-muted focus-visible:ring-ring/50 flex min-h-11 items-center gap-2 rounded-full border py-1 pr-3 pl-1 text-sm transition-colors outline-none focus-visible:ring-3",
                  active && "border-primary bg-primary/10",
                )}
                onClick={() => onSelect(slot)}
                type="button"
              >
                <WardrobeImage
                  alt=""
                  className="size-8 shrink-0 rounded-full"
                  errorLabel=""
                  path={candidate.imageThumb}
                />
                <span className="max-w-[10rem] truncate">
                  {itemName(candidate)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {draft && item ? (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <div
              aria-label={t("adjustMoveGroup", { item: name })}
              className="grid grid-cols-3 gap-1"
              role="group"
            >
              <span />
              <Button
                aria-label={t("moveUp")}
                onClick={() => move(0, -1)}
                size="icon"
                type="button"
                variant="outline"
              >
                <ArrowUp aria-hidden />
              </Button>
              <span />
              <Button
                aria-label={t("moveLeft")}
                onClick={() => move(-1, 0)}
                size="icon"
                type="button"
                variant="outline"
              >
                <ArrowLeft aria-hidden />
              </Button>
              <Button
                aria-label={t("resetPosition")}
                onClick={() => onChange(() => identityAdjust)}
                size="icon"
                type="button"
                variant="ghost"
              >
                <RotateCcw aria-hidden />
              </Button>
              <Button
                aria-label={t("moveRight")}
                onClick={() => move(1, 0)}
                size="icon"
                type="button"
                variant="outline"
              >
                <ArrowRight aria-hidden />
              </Button>
              <span />
              <Button
                aria-label={t("moveDown")}
                onClick={() => move(0, 1)}
                size="icon"
                type="button"
                variant="outline"
              >
                <ArrowDown aria-hidden />
              </Button>
              <span />
            </div>
            <div
              aria-label={t("adjustSizeGroup", { item: name })}
              className="flex items-center gap-1"
              role="group"
            >
              <Button
                aria-label={t("smaller")}
                onClick={() => resize(-1)}
                size="icon"
                type="button"
                variant="outline"
              >
                <Minus aria-hidden />
              </Button>
              <output
                aria-live="polite"
                className="w-14 text-center text-sm tabular-nums"
                data-testid="outfit-adjust-scale"
              >
                {Math.round(draft.adjust.scale * 100)}%
              </output>
              <Button
                aria-label={t("larger")}
                onClick={() => resize(1)}
                size="icon"
                type="button"
                variant="outline"
              >
                <Plus aria-hidden />
              </Button>
            </div>
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">
              {t("adjustScope")}
            </legend>
            <label className={scopeOption}>
              <input
                checked={draft.scope === "item"}
                className="accent-primary"
                name="outfit-adjust-scope"
                onChange={() => onScope("item")}
                type="radio"
              />
              {t("adjustScopeItem")}
            </label>
            <label className={scopeOption}>
              <input
                checked={draft.scope === "outfit"}
                className="accent-primary"
                name="outfit-adjust-scope"
                onChange={() => onScope("outfit")}
                type="radio"
              />
              {t("adjustScopeOutfit")}
            </label>
          </fieldset>
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">{t("adjustPick")}</p>
      )}
      {status === "error" && (
        <p className="text-destructive text-sm" role="alert">
          {t("adjustError")}
        </p>
      )}
    </section>
  );
}

function AccessoryStep({
  items,
  slots,
  itemMap,
  itemName,
  categoryOf,
  onChange,
  onBack,
  onSave,
}: {
  items: WardrobeItem[];
  slots: OutfitSlot[];
  itemMap: ReadonlyMap<string, WardrobeItem>;
  itemName: (item: WardrobeItem) => string;
  categoryOf: (itemId: string) => OutfitCategory | undefined;
  onChange: (slots: OutfitSlot[]) => void;
  onBack: () => void;
  onSave: () => void;
}) {
  const t = useTranslations("Outfits");
  const [zone, setZone] = useState<AccessoryZone | null>(null);
  const hasAccessories = slots.some((slot) =>
    (accessoryZones as readonly string[]).includes(slot.zone),
  );
  const candidates = zone
    ? accessoryCandidates(zone, items, slots, categoryOf)
    : [];
  return (
    <div className="grid gap-5" data-testid="outfit-accessories">
      <div className="grid gap-1">
        <h4 className="text-lg font-medium">{t("accessoriesTitle")}</h4>
        <p className="text-muted-foreground text-sm">{t("accessoriesHint")}</p>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2">
        {accessoryZones.map((accessoryZone) => {
          const chosen = slots.filter((slot) => slot.zone === accessoryZone);
          const full = !canAddAccessory(accessoryZone, slots);
          const zoneLabel = t(`zones.${accessoryZone}`);
          return (
            <li
              className="border-border grid gap-2 rounded-lg border p-3"
              data-testid={`outfit-zone-${accessoryZone}`}
              key={accessoryZone}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{zoneLabel}</span>
                <Button
                  aria-label={t("addAccessory", { zone: zoneLabel })}
                  className="size-11"
                  disabled={full}
                  onClick={() => setZone(accessoryZone)}
                  size="icon"
                  type="button"
                  variant="outline"
                >
                  <Plus aria-hidden />
                </Button>
              </div>
              {chosen.length > 0 && (
                <ul className="flex flex-wrap gap-2">
                  {chosen.map((slot) => {
                    const item = itemMap.get(slot.itemId);
                    const name = item ? itemName(item) : "";
                    return (
                      <li
                        className="bg-muted flex items-center gap-2 rounded-full py-1 pr-1 pl-1 text-xs"
                        key={slot.itemId}
                      >
                        {item && (
                          <WardrobeImage
                            alt=""
                            className="size-7 rounded-full"
                            errorLabel=""
                            path={item.imageThumb}
                          />
                        )}
                        <span className="max-w-[9rem] truncate">{name}</span>
                        <button
                          aria-label={t("removeAccessory", { item: name })}
                          className="hover:bg-background focus-visible:ring-ring/50 flex size-8 items-center justify-center rounded-full outline-none focus-visible:ring-3"
                          onClick={() =>
                            onChange(removeSlot(slot.itemId, slots))
                          }
                          type="button"
                        >
                          <X aria-hidden className="size-3.5" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {full && (
                <p className="text-muted-foreground text-xs">
                  {t("accessoryLimit", {
                    count: defaultAccessoryLimits[accessoryZone],
                  })}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <div className="border-border flex flex-wrap gap-3 border-t pt-5">
        <Button onClick={onBack} type="button" variant="outline">
          <ChevronLeft aria-hidden />
          {t("backToClothes")}
        </Button>
        <Button onClick={onSave} type="button">
          {hasAccessories ? t("save") : t("skipAccessories")}
        </Button>
      </div>
      <BottomSheet
        onOpenChange={(open) => !open && setZone(null)}
        open={zone !== null}
        title={
          zone ? t("accessorySheetTitle", { zone: t(`zones.${zone}`) }) : ""
        }
      >
        {candidates.length ? (
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {candidates.map((item) => (
              <li key={item.id}>
                <button
                  className="border-border hover:border-primary focus-visible:ring-ring/50 grid w-full gap-1 rounded-lg border p-1.5 text-left outline-none focus-visible:ring-3"
                  data-testid={`accessory-option-${item.id}`}
                  onClick={() => {
                    if (!zone) return;
                    const next = addAccessory(zone, item.id, slots);
                    if (next) onChange(next);
                    setZone(null);
                  }}
                  type="button"
                >
                  <WardrobeImage
                    alt=""
                    className="aspect-square w-full rounded-md bg-transparent"
                    eager
                    errorLabel={t("unavailableItem")}
                    fit="contain"
                    path={item.imageThumb}
                  />
                  <span className="truncate text-xs">{itemName(item)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">{t("noAccessories")}</p>
        )}
      </BottomSheet>
    </div>
  );
}

function BottomSheet({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  const t = useTranslations("Outfits");
  return (
    <Dialog.Root onOpenChange={onOpenChange} open={open}>
      <Dialog.Portal>
        <Dialog.Overlay className="data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          className="bg-card data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom-8 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 fixed inset-x-0 bottom-0 z-50 mx-auto grid max-h-[80dvh] w-full max-w-2xl gap-4 overflow-y-auto rounded-t-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[0_-12px_32px_-16px_rgb(60_40_20/0.35)] outline-none sm:p-6"
        >
          <div className="flex items-center justify-between gap-3">
            <Dialog.Title className="text-lg font-medium">{title}</Dialog.Title>
            <Dialog.Close asChild>
              <Button
                aria-label={t("cancel")}
                className="size-11"
                size="icon"
                type="button"
                variant="ghost"
              >
                <X aria-hidden />
              </Button>
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function SaveDialog({
  open,
  onOpenChange,
  initial,
  slots,
  itemMap,
  online,
  queueable,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial?: SavedOutfit;
  slots: OutfitSlot[];
  itemMap: ReadonlyMap<string, WardrobeItem>;
  online: boolean;
  queueable: boolean;
  onSave: (details: {
    name: string;
    occasions: Occasion[];
    seasons: Season[];
    isFavorite: boolean;
  }) => Promise<void>;
}) {
  const t = useTranslations("Outfits");
  const wardrobe = useTranslations("Wardrobe");
  return (
    <BottomSheet onOpenChange={onOpenChange} open={open} title={t("saveTitle")}>
      {open && (
        <SaveForm
          derived={deriveSeasons(slots, (id) => itemMap.get(id)?.seasons)}
          initial={initial}
          occasionLabel={(value) => wardrobe(`occasionValues.${value}`)}
          onCancel={() => onOpenChange(false)}
          onSave={onSave}
          online={online}
          queueable={queueable}
          seasonLabel={(value) => wardrobe(`seasonValues.${value}`)}
        />
      )}
    </BottomSheet>
  );
}

function SaveForm({
  initial,
  derived,
  online,
  queueable,
  occasionLabel,
  seasonLabel,
  onCancel,
  onSave,
}: {
  initial?: SavedOutfit;
  derived: Season[];
  online: boolean;
  queueable: boolean;
  occasionLabel: (value: Occasion) => string;
  seasonLabel: (value: Season) => string;
  onCancel: () => void;
  onSave: (details: {
    name: string;
    occasions: Occasion[];
    seasons: Season[];
    isFavorite: boolean;
  }) => Promise<void>;
}) {
  const t = useTranslations("Outfits");
  const [name, setName] = useState(initial?.name ?? "");
  const [chosenOccasions, setOccasions] = useState<Occasion[]>(
    initial?.occasions ?? [],
  );
  const [chosenSeasons, setSeasons] = useState<Season[]>(
    initial?.seasons.length ? initial.seasons : derived,
  );
  const [favorite, setFavorite] = useState(initial?.isFavorite ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"save" | "invalid" | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!chosenSeasons.length || (!online && !queueable)) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        name,
        occasions: chosenOccasions,
        seasons: chosenSeasons,
        isFavorite: favorite,
      });
    } catch (caught) {
      setError(caught instanceof InvalidOutfitError ? "invalid" : "save");
    } finally {
      setBusy(false);
    }
  };

  const toggle = <T extends string>(list: T[], value: T) =>
    list.includes(value)
      ? list.filter((entry) => entry !== value)
      : [...list, value];

  const chip =
    "border-border has-checked:border-primary has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:ring-ring/50 flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm has-focus-visible:ring-3";

  return (
    <form className="grid gap-5" onSubmit={(event) => void submit(event)}>
      <label className="grid gap-2 text-sm font-medium">
        {t("name")}
        <input
          className={fieldClass}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          value={name}
        />
      </label>
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">{t("occasions")}</legend>
        <div className="flex flex-wrap gap-2">
          {occasionValues.map((value) => (
            <label className={chip} key={value}>
              <input
                checked={chosenOccasions.includes(value)}
                className="sr-only"
                onChange={() => setOccasions((list) => toggle(list, value))}
                type="checkbox"
              />
              {occasionLabel(value)}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t("seasons")}</legend>
        <p className="text-muted-foreground mb-1 text-xs">
          {t("seasonDerived")}
        </p>
        <div className="flex flex-wrap gap-2">
          {seasonValues.map((value) => (
            <label className={chip} key={value}>
              <input
                checked={chosenSeasons.includes(value)}
                className="sr-only"
                onChange={() => setSeasons((list) => toggle(list, value))}
                type="checkbox"
              />
              {seasonLabel(value)}
            </label>
          ))}
        </div>
        {!chosenSeasons.length && (
          <p className="text-destructive text-sm" role="alert">
            {t("seasonRequired")}
          </p>
        )}
      </fieldset>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium">
        <input
          checked={favorite}
          className="accent-primary size-5"
          onChange={(event) => setFavorite(event.target.checked)}
          type="checkbox"
        />
        <Heart aria-hidden className="size-4" />
        {t("favorite")}
      </label>
      {!online && (
        <p className="text-muted-foreground text-sm" role="status">
          {t(queueable ? "saveOfflineQueued" : "saveOffline")}
        </p>
      )}
      {error && (
        <p className="text-destructive text-sm" role="alert">
          {t(error === "invalid" ? "invalidOutfit" : "saveError")}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onCancel} type="button" variant="outline">
          {t("cancel")}
        </Button>
        <Button
          disabled={busy || (!online && !queueable) || !chosenSeasons.length}
          type="submit"
        >
          {busy && <LoaderCircle aria-hidden className="animate-spin" />}
          {busy ? t("saving") : t("save")}
        </Button>
      </div>
    </form>
  );
}
