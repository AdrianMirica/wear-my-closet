import { describe, expect, it, vi } from "vitest";
import {
  recoverPassword,
  type RecoveryOperations,
  type RecoveryReservation,
} from "../../src/features/auth/recovery";

const reservation: RecoveryReservation = {
  status: "reserved",
  userId: "user",
  operationId: "operation",
  temporaryPassword: "temporary-password",
};

function operations(
  outcome: "confirmed" | "rejected" | "unknown",
): RecoveryOperations {
  return {
    reserve: vi.fn().mockResolvedValue(reservation),
    updatePassword: vi.fn().mockResolvedValue(outcome),
    finish: vi.fn().mockResolvedValue(undefined),
  };
}

describe("password recovery orchestration", () => {
  it("only returns a password after Auth and session revocation finish", async () => {
    const calls = operations("confirmed");
    const result = await recoverPassword(calls);
    expect(calls.updatePassword).toHaveBeenCalledWith(
      "user",
      "temporary-password",
    );
    expect(calls.finish).toHaveBeenCalledWith("user", "operation");
    expect(result).toEqual({
      status: "completed",
      temporaryPassword: "temporary-password",
    });
  });

  it("leaves an uncertain Auth update reserved and never exposes the password", async () => {
    const calls = operations("unknown");
    expect(await recoverPassword(calls)).toEqual({ status: "pending" });
    expect(calls.finish).not.toHaveBeenCalled();
  });

  it("releases a definitely rejected Auth update without reporting success", async () => {
    const calls = operations("rejected");
    expect(await recoverPassword(calls)).toEqual({ status: "unavailable" });
    expect(calls.finish).toHaveBeenCalledWith("user", "operation");
  });

  it("does not return a password when finalization fails", async () => {
    const calls = operations("confirmed");
    vi.mocked(calls.finish).mockRejectedValue(new Error("finish failed"));
    await expect(recoverPassword(calls)).rejects.toThrow("finish failed");
  });

  it.each(["rejected", "rate_limited", "pending"] as const)(
    "does not call Auth for a %s reservation",
    async (status) => {
      const calls = operations("confirmed");
      vi.mocked(calls.reserve).mockResolvedValue({ status });
      expect(await recoverPassword(calls)).toEqual({ status });
      expect(calls.updatePassword).not.toHaveBeenCalled();
      expect(calls.finish).not.toHaveBeenCalled();
    },
  );
});
