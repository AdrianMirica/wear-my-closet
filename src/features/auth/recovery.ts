export type RecoveryReservation =
  | { status: "rejected" | "rate_limited" | "pending" }
  | {
      status: "reserved";
      userId: string;
      operationId: string;
      temporaryPassword: string;
    };

export type RecoveryResult =
  | { status: "rejected" | "rate_limited" | "pending" | "unavailable" }
  | { status: "completed"; temporaryPassword: string };

export interface RecoveryOperations {
  reserve(): Promise<RecoveryReservation>;
  updatePassword(
    userId: string,
    temporaryPassword: string,
  ): Promise<"confirmed" | "rejected" | "unknown">;
  finish(userId: string, operationId: string): Promise<void>;
}

export async function recoverPassword(
  operations: RecoveryOperations,
): Promise<RecoveryResult> {
  const reservation = await operations.reserve();
  if (reservation.status !== "reserved") return reservation;

  const outcome = await operations.updatePassword(
    reservation.userId,
    reservation.temporaryPassword,
  );
  if (outcome === "unknown") return { status: "pending" };

  await operations.finish(reservation.userId, reservation.operationId);
  if (outcome === "rejected") return { status: "unavailable" };
  return {
    status: "completed",
    temporaryPassword: reservation.temporaryPassword,
  };
}
