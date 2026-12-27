import { describe, expect, it, vi } from "vitest";
import { withModelRetry } from "./retry.js";

const apiError = (status: number) => Object.assign(new Error(`status ${status}`), { status });
const noSleep = async () => {};

describe("withModelRetry", () => {
  it("retries an overloaded model and returns the later answer", async () => {
    const call = vi.fn().mockRejectedValueOnce(apiError(503)).mockResolvedValueOnce("ok");
    await expect(withModelRetry(call, { sleep: noSleep })).resolves.toBe("ok");
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("gives up after the last delay", async () => {
    const call = vi.fn().mockRejectedValue(apiError(503));
    await expect(withModelRetry(call, { delaysMs: [1, 1], sleep: noSleep })).rejects.toThrow("status 503");
    expect(call).toHaveBeenCalledTimes(3);
  });

  it("doesn't retry errors a retry won't fix", async () => {
    for (const status of [400, 429]) {
      const call = vi.fn().mockRejectedValue(apiError(status));
      await expect(withModelRetry(call, { sleep: noSleep })).rejects.toThrow(`status ${status}`);
      expect(call).toHaveBeenCalledTimes(1);
    }
    const plain = vi.fn().mockRejectedValue(new Error("network down"));
    await expect(withModelRetry(plain, { sleep: noSleep })).rejects.toThrow("network down");
    expect(plain).toHaveBeenCalledTimes(1);
  });
});
