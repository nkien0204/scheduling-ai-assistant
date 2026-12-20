import type { RawAction } from "../../ai/extraction-schema.js";

// All-null RawAction with one field set, matching the shape a (real or stubbed)
// model tool call would produce — every field must be present since the tool
// schema is strict (see ai/extract.ts's buildInputSchema).
export function rawAction(overrides: Partial<RawAction> & Pick<RawAction, "action">): RawAction {
  return {
    title: null,
    type: null,
    targetItemRef: null,
    dateKind: null,
    explicitYear: null,
    explicitMonth: null,
    explicitDay: null,
    relativeOffsetDays: null,
    weekdayIso: null,
    weekOffset: null,
    startHour: null,
    startMinute: null,
    endHour: null,
    endMinute: null,
    location: null,
    reason: null,
    ...overrides,
  };
}
