import { describe, expect, it } from "vitest";
import {
  incrementalSince,
  needsReconciliation,
} from "../../src/lib/sync/contract";

describe("synchronization contract", () => {
  it("requests a five-minute overlap and rejects invalid cursors", () => {
    expect(incrementalSince("2026-01-01T00:02:30.000Z")).toBe(
      "2025-12-31T23:57:30.000Z",
    );
    expect(() => incrementalSince("not a timestamp")).toThrow();
  });

  it("requires reconciliation on first sync, after a day, or beyond retention", () => {
    const now = "2026-01-03T00:00:00.000Z";
    const recent = "2026-01-02T23:00:00.000Z";
    const options = {
      now,
      lastReconciledAt: recent,
      lastSyncedAt: recent,
      tombstoneRetentionMs: 2 * 60 * 60 * 1000,
    };

    expect(needsReconciliation(options)).toBe(false);
    expect(needsReconciliation({ ...options, lastSyncedAt: null })).toBe(true);
    expect(
      needsReconciliation({
        ...options,
        lastReconciledAt: "2026-01-02T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      needsReconciliation({
        ...options,
        lastSyncedAt: "2026-01-02T22:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      needsReconciliation({
        ...options,
        lastSyncedAt: "2026-01-04T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(() =>
      needsReconciliation({ ...options, tombstoneRetentionMs: 0 }),
    ).toThrow();
  });
});
