export type SyncMutationResult =
  | { status: "applied"; mutationId: string }
  | { status: "retry"; mutationId: string; reason: string }
  | { status: "rejected"; mutationId: string; reason: string }
  | {
      status: "conflict";
      mutationId: string;
      local: unknown;
      remote: unknown;
    };

const overlapMs = 5 * 60 * 1000;
const reconcileIntervalMs = 24 * 60 * 60 * 1000;

function parseTimestamp(value: string) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new Error("Invalid sync timestamp.");
  return timestamp;
}

export function incrementalSince(cursor: string): string {
  return new Date(parseTimestamp(cursor) - overlapMs).toISOString();
}

export function needsReconciliation({
  now,
  lastReconciledAt,
  lastSyncedAt,
  tombstoneRetentionMs,
}: {
  now: string;
  lastReconciledAt: string | null;
  lastSyncedAt: string | null;
  tombstoneRetentionMs: number;
}): boolean {
  if (!Number.isFinite(tombstoneRetentionMs) || tombstoneRetentionMs <= 0) {
    throw new Error("Tombstone retention must be a positive duration.");
  }
  const current = parseTimestamp(now);
  if (!lastReconciledAt || !lastSyncedAt) return true;

  const lastReconciliation = parseTimestamp(lastReconciledAt);
  const lastSync = parseTimestamp(lastSyncedAt);
  if (lastReconciliation > current || lastSync > current) return true;

  return (
    current - lastReconciliation >= reconcileIntervalMs ||
    current - lastSync >= tombstoneRetentionMs
  );
}
