export const wardrobeColorPalette = [
  { key: "black", hex: "#171717", samples: ["#000000", "#303030"] },
  { key: "gray", hex: "#808080", samples: ["#505050", "#b0b0b0"] },
  { key: "white", hex: "#f5f5f5", samples: ["#ffffff", "#e0e0e0"] },
  { key: "beige", hex: "#d6c3a5", samples: ["#e8dbc1", "#baa384"] },
  { key: "brown", hex: "#79513d", samples: ["#663d25", "#a46e45"] },
  { key: "red", hex: "#cf3438", samples: ["#f00000", "#800c10", "#ed7777"] },
  { key: "orange", hex: "#eb8a32", samples: ["#f88000", "#b85f1e"] },
  { key: "yellow", hex: "#f5d442", samples: ["#ffff00", "#d9b500"] },
  {
    key: "green",
    hex: "#438b48",
    samples: ["#00ee11", "#004d0c", "#34b850", "#b0dbad"],
  },
  { key: "teal", hex: "#298c89", samples: ["#008080", "#00c5c5", "#005456"] },
  { key: "blue", hex: "#3875c6", samples: ["#1010ee", "#8ab8e9", "#0054a4"] },
  { key: "denim", hex: "#5b7f9e", samples: ["#7594af"] },
  { key: "navy", hex: "#263655", samples: ["#000080", "#122443"] },
  { key: "purple", hex: "#8555a0", samples: ["#800080", "#b787d0"] },
  { key: "pink", hex: "#e58db0", samples: ["#ff80c0", "#fac1d4"] },
] as const;

export type WardrobeColorKey = (typeof wardrobeColorPalette)[number]["key"];
