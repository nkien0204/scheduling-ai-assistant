import { useEffect, useState } from "react";

// A clock tick for components that need to re-render as time passes
// (a live countdown, a "today" marker), without re-fetching anything.
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
