"use client";

import { useCallback } from "react";
import type { WardrobeItem } from "@/features/wardrobe/item-draft";
import { useWardrobeImageBlob } from "@/features/wardrobe/wardrobe-image";
import type { OutfitSlot } from "./outfit-builder";
import {
  compositionBackground,
  layoutOutfitPieces,
} from "./outfit-composition";
import { exportOutfit } from "./outfit-export";
import {
  OutfitExportError,
  type OutfitExportFormat,
} from "./outfit-export-render";
import {
  calculateMannequin,
  mannequinShapes,
  type MannequinSettings,
} from "./mannequin-geometry";

export function useOutfitExport(
  settings: MannequinSettings,
  slots: readonly OutfitSlot[],
  itemMap: ReadonlyMap<string, WardrobeItem>,
) {
  const imageBlob = useWardrobeImageBlob();
  return useCallback(
    async (formats: OutfitExportFormat[]) => {
      const figure = calculateMannequin(settings);
      const pieces = layoutOutfitPieces(slots, figure.anchors).flatMap(
        ({ slot, box }) => {
          const item = itemMap.get(slot.itemId);
          return item ? [{ box, path: item.imageCutout }] : [];
        },
      );
      let images: Blob[];
      try {
        images = await Promise.all(pieces.map(({ path }) => imageBlob(path)));
      } catch {
        throw new OutfitExportError("image-unavailable");
      }
      return exportOutfit({
        scene: {
          background: compositionBackground,
          mannequin: mannequinShapes(figure),
          boxes: pieces.map(({ box }) => box),
        },
        images,
        formats,
      });
    },
    [imageBlob, itemMap, settings, slots],
  );
}
