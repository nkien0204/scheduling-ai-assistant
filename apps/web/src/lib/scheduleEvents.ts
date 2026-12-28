import { useEffect } from "react";

const SCHEDULE_CHANGED = "schedule-changed";

// Lets the chat tell whichever page is open to reload its schedule.
export function announceScheduleChange() {
  window.dispatchEvent(new Event(SCHEDULE_CHANGED));
}

export function useScheduleChange(onChange: () => void) {
  useEffect(() => {
    window.addEventListener(SCHEDULE_CHANGED, onChange);
    return () => window.removeEventListener(SCHEDULE_CHANGED, onChange);
  }, [onChange]);
}
