const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

export function formatByteCount(bytes: number, locale = "en"): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new RangeError("Byte count must be a non-negative finite number.");
  }

  let value = bytes;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  const formattedValue = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
  }).format(value);

  return `${formattedValue} ${BYTE_UNITS[unitIndex]}`;
}
