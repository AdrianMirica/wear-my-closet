import type messages from "@/i18n/messages/en.json";

type CategoryCode = keyof typeof messages.WardrobeTaxonomy.categories;
type Season = "spring" | "summer" | "autumn" | "winter";
type Warmth = 1 | 2 | 3 | 4 | 5;

const allSeasons = ["spring", "summer", "autumn", "winter"] as const;
const warmSeasons = ["spring", "summer"] as const;
const coolSeasons = ["autumn", "winter"] as const;
const mildSeasons = ["spring", "autumn"] as const;

type SeasonValues = {
  seasons: readonly Season[];
  warmth: Warmth;
};

const categoryRules: Partial<Record<CategoryCode, SeasonValues>> = {
  coat: { seasons: coolSeasons, warmth: 5 },
  parka: { seasons: coolSeasons, warmth: 5 },
  "puffer-jacket": { seasons: coolSeasons, warmth: 5 },
  shorts: { seasons: warmSeasons, warmth: 1 },
  sandals: { seasons: warmSeasons, warmth: 1 },
  "trench-coat": { seasons: mildSeasons, warmth: 3 },
};

export function inferItemSeason({
  category,
  materials = [],
  sleeveLength,
}: {
  category: CategoryCode;
  materials?: readonly string[];
  sleeveLength?: "sleeveless" | "short" | "long";
}): SeasonValues & { needsConfirmation: boolean } {
  const fixed = categoryRules[category];
  if (fixed) return { ...fixed, needsConfirmation: false };

  const hasWarmFiber =
    materials.includes("wool") || materials.includes("cashmere");
  if (
    hasWarmFiber &&
    (category === "sweater" ||
      category === "cardigan" ||
      category === "knit-vest")
  ) {
    return { seasons: coolSeasons, warmth: 4, needsConfirmation: false };
  }
  if (
    (category === "shirt" || category === "blouse") &&
    materials.includes("linen")
  ) {
    return { seasons: warmSeasons, warmth: 1, needsConfirmation: false };
  }
  if (category === "t-shirt" && materials.includes("cotton")) {
    return { seasons: allSeasons, warmth: 2, needsConfirmation: false };
  }
  if (
    (category === "shirt" || category === "blouse" || category === "top") &&
    (sleeveLength === "short" || sleeveLength === "sleeveless")
  ) {
    return { seasons: warmSeasons, warmth: 2, needsConfirmation: true };
  }
  return { seasons: mildSeasons, warmth: 3, needsConfirmation: true };
}
