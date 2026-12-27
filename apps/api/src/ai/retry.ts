// Gemini answers 503 (model overloaded) or 500 now and then; the same call a
// few seconds later usually works. Other errors (bad request, quota, safety)
// won't change on retry, so they're thrown at once.
const RETRYABLE_STATUS = new Set([500, 503]);

export async function withModelRetry<T>(
  call: () => Promise<T>,
  {
    delaysMs = [2000, 5000],
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  }: { delaysMs?: number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status;
      if (attempt >= delaysMs.length || typeof status !== "number" || !RETRYABLE_STATUS.has(status)) throw err;
      console.warn("[extract] model call failed, retrying", { status, attempt: attempt + 1 });
      await sleep(delaysMs[attempt]!);
    }
  }
}
