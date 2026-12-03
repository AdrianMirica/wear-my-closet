import type messages from "@/i18n/messages/en.json";

export type CategoryCode = keyof typeof messages.WardrobeTaxonomy.categories;
export type GroupCode = keyof typeof messages.WardrobeTaxonomy.groups;

export const groupCodes = [
  "tops",
  "shirts",
  "knitwear",
  "jackets",
  "coats",
  "trousers",
  "skirts",
  "dresses",
  "hosiery",
  "footwear",
  "bags",
  "accessories",
] as const satisfies readonly GroupCode[];

export const seasons = ["spring", "summer", "autumn", "winter"] as const;
export type Season = (typeof seasons)[number];

export const materials = [
  "cotton",
  "linen",
  "wool",
  "cashmere",
  "denim",
  "leather",
  "synthetic",
  "silk",
  "knit",
  "suede",
  "textile",
  "rubber",
] as const;
export type Material = (typeof materials)[number];

export const patterns = [
  "solid",
  "striped",
  "checked",
  "floral",
  "polka-dot",
  "animal-print",
  "graphic",
] as const;
export type Pattern = (typeof patterns)[number];

export const sleeveLengths = ["sleeveless", "short", "long"] as const;
export type SleeveLength = (typeof sleeveLengths)[number];

export const occasions = [
  "casual",
  "office",
  "event",
  "sport",
  "home",
  "travel",
] as const;
export type Occasion = (typeof occasions)[number];

export const statuses = [
  "available",
  "laundry",
  "lent",
  "repair",
  "donate",
] as const;
export type ItemStatus = (typeof statuses)[number];

export type Zone =
  | "upper"
  | "lower"
  | "whole"
  | "feet"
  | "head"
  | "face"
  | "neck"
  | "waist"
  | "hands"
  | "global";

export type Category = {
  id: string;
  code: CategoryCode | null;
  customName: string | null;
  templateId: string | null;
  group: GroupCode;
  zone: Zone;
  rules?: {
    allowedLayers: number[];
    covers: ("upper" | "lower")[];
    allowsHosiery: boolean;
  };
};

export function allowsSleeveLength(zone: Zone) {
  return zone === "upper" || zone === "whole";
}
