"use client";

import { CloudOff, Heart, LoaderCircle } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { WardrobeItem } from "@/features/wardrobe/item-draft";
import { WardrobeImage } from "@/features/wardrobe/wardrobe-image";
import { orderOutfitLayers, type OutfitSlot } from "./outfit-builder";
import type { SavedOutfit } from "./outfit-store";
import type { OutfitConflict, OutfitSyncState } from "./outfit-sync";

export function SavedOutfits({
  outfits,
  failed,
  states,
  conflicts,
  online,
  items,
  onOpen,
  onRetry,
  onResolve,
  onDiscard,
}: {
  // Null until the first sync, or the device cache, has provided the list.
  outfits: SavedOutfit[] | null;
  failed: boolean;
  states: ReadonlyMap<string, OutfitSyncState>;
  conflicts: readonly OutfitConflict[];
  online: boolean;
  items: WardrobeItem[];
  onOpen: (outfit: SavedOutfit) => void;
  onRetry: () => void;
  onResolve: (outfitId: string, keep: "local" | "remote") => void;
  onDiscard: (outfitId: string) => void;
}) {
  const t = useTranslations("Outfits");
  const wardrobe = useTranslations("Wardrobe");
  const format = useFormatter();

  if (!outfits) {
    return failed || !online ? (
      <div className="grid justify-items-start gap-3">
        <p className="text-destructive text-sm" role="alert">
          {t("savedLoadError")}
        </p>
        {online && (
          <Button onClick={onRetry} type="button" variant="outline">
            {wardrobe("retry")}
          </Button>
        )}
      </div>
    ) : (
      <p className="text-muted-foreground flex items-center gap-2 text-sm">
        <LoaderCircle aria-hidden className="size-4 animate-spin" />
        {t("savedOutfits")}
      </p>
    );
  }
  if (!outfits.length) {
    return <p className="text-muted-foreground text-sm">{t("savedEmpty")}</p>;
  }
  const conflictIds = new Set(conflicts.map((conflict) => conflict.outfitId));
  const itemMap = new Map(items.map((item) => [item.id, item]));
  return (
    <ul
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
      data-testid="saved-outfits"
    >
      {outfits.map((outfit) => {
        const present = outfit.slots.filter(
          (slot): slot is OutfitSlot => slot.itemId !== null,
        );
        const thumbs = orderOutfitLayers(present)
          .toReversed()
          .flatMap((slot) => itemMap.get(slot.itemId) ?? [])
          .slice(0, 4);
        const state = states.get(outfit.id);
        return (
          <li
            className="border-border bg-card grid gap-3 rounded-xl border p-4"
            data-sync-state={state}
            key={outfit.id}
          >
            {outfit.thumbnail ? (
              <div
                className="bg-background flex justify-center rounded-md"
                data-testid="outfit-thumbnail"
              >
                <WardrobeImage
                  alt={t("thumbnailAlt", {
                    name: outfit.name ?? t("untitled"),
                  })}
                  className="aspect-[2/5] h-40"
                  errorLabel=""
                  fit="contain"
                  path={outfit.thumbnail}
                />
              </div>
            ) : (
              <div className="grid grid-cols-4 gap-1.5">
                {thumbs.map((item) => (
                  <WardrobeImage
                    alt=""
                    className="aspect-square rounded-md"
                    errorLabel=""
                    key={item.id}
                    path={item.imageThumb}
                  />
                ))}
              </div>
            )}
            <div className="flex items-start justify-between gap-3">
              <div className="grid min-w-0 gap-0.5">
                <p className="truncate font-medium">
                  {outfit.name ?? t("untitled")}
                </p>
                <p className="text-muted-foreground text-xs tabular-nums">
                  {t("itemCount", { count: outfit.slots.length })}
                  {outfit.updatedAt &&
                    ` · ${format.dateTime(new Date(outfit.updatedAt), {
                      dateStyle: "medium",
                    })}`}
                </p>
              </div>
              {outfit.isFavorite && (
                <Heart
                  aria-label={t("favoriteLabel")}
                  className="fill-primary text-primary size-4 shrink-0"
                  role="img"
                />
              )}
            </div>
            {state === "pending" && (
              <p className="text-muted-foreground flex items-center gap-2 text-xs">
                <CloudOff aria-hidden className="size-3.5" />
                {t("waitingToSync")}
              </p>
            )}
            {state === "conflict" && conflictIds.has(outfit.id) && (
              <div className="grid gap-2 text-sm" role="alert">
                <p>{t("syncConflict")}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => onResolve(outfit.id, "local")}
                    type="button"
                    variant="outline"
                  >
                    {wardrobe("keepMine")}
                  </Button>
                  <Button
                    onClick={() => onResolve(outfit.id, "remote")}
                    type="button"
                    variant="outline"
                  >
                    {wardrobe("keepServer")}
                  </Button>
                </div>
              </div>
            )}
            {state === "rejected" && (
              <div className="grid gap-2 text-sm" role="alert">
                <p>{t("syncRejected")}</p>
                <Button
                  className="justify-self-start"
                  onClick={() => onDiscard(outfit.id)}
                  type="button"
                  variant="ghost"
                >
                  {t("discardChanges")}
                </Button>
              </div>
            )}
            <Button
              className="justify-self-start"
              onClick={() => onOpen(outfit)}
              type="button"
              variant="outline"
            >
              {t("open")}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
