import { describe, expect, it } from "vitest";

import { formatByteCount } from "../../src/lib/formatByteCount";

describe("formatByteCount", () => {
  it("formats bytes using binary units", () => {
    expect(formatByteCount(0)).toBe("0 B");
    expect(formatByteCount(1024)).toBe("1 KiB");
    expect(formatByteCount(1536)).toBe("1.5 KiB");
  });

  it("uses the requested locale for numbers", () => {
    expect(formatByteCount(1536, "ro-RO")).toBe("1,5 KiB");
  });

  it("rejects negative and non-finite values", () => {
    expect(() => formatByteCount(-1)).toThrow(RangeError);
    expect(() => formatByteCount(Number.NaN)).toThrow(RangeError);
    expect(() => formatByteCount(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
