"use client";

import { Heart, LoaderCircle } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import type { WardrobeItem } from "@/features/wardrobe/item-draft";
import { WardrobeImage } from "@/features/wardrobe/wardrobe-image";
import type { WardrobeCache } from "@/features/wardrobe/wardrobe-sync";
import { orderOutfitLayers, type OutfitSlot } from "./outfit-builder";
import { loadOutfits, type SavedOutfit } from "./outfit-store";

type Supabase = ReturnType<typeof createSupabaseBrowserClient>;

const outfitsQueryKey = ["saved-outfits"] as const;

export function SavedOutfits({
  supabase,
  cache,
  online,
  items,
  onOpen,
}: {
  supabase: Supabase;
  cache: WardrobeCache | null;
  online: boolean;
  items: WardrobeItem[];
  onOpen: (outfit: SavedOutfit) => void;
}) {
  const t = useTranslations("Outfits");
  const wardrobe = useTranslations("Wardrobe");
  const format = useFormatter();
  const [outfits, setOutfits] = useState<SavedOutfit[] | null>(
    () =>
      cache?.queryClient.getQueryData<SavedOutfit[]>(outfitsQueryKey) ?? null,
  );
  const [failed, setFailed] = useState(false);

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!online) return;
    let active = true;
    loadOutfits(supabase).then(
      (loaded) => {
        if (!active) return;
        cache?.queryClient.setQueryData(outfitsQueryKey, loaded);
        setOutfits(loaded);
        setFailed(false);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, cache, online, supabase]);

  const itemMap = new Map(items.map((item) => [item.id, item]));

  if (!outfits) {
    return failed || !online ? (
      <div className="grid justify-items-start gap-3">
        <p className="text-destructive text-sm" role="alert">
          {t("savedLoadError")}
        </p>
        {online && (
          <Button
            onClick={() => setAttempt((value) => value + 1)}
            type="button"
            variant="outline"
          >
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
        return (
          <li
            className="border-border bg-card grid gap-3 rounded-xl border p-4"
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
