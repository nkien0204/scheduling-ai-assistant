// Manual eval of F3 extraction against the real Gemini API, using the fixed
// fixture set in ../src/ai/extraction-fixtures.ts (business-requirements.md
// §F3). This is NOT a vitest test and is never run by `npm test` or CI — it
// makes one real, paid Gemini API call per fixture case (27 cases as of
// writing), so it costs real money and must be run manually by whoever holds
// the real GEMINI_API_KEY. No agent may run this (CLAUDE.md: secrets live in
// env vars that only the person running the command loads).
//
// Run it yourself from the repo root:
//   npm run eval:extraction -w apps/api
// It reads GEMINI_API_KEY and GEMINI_MODEL from the repo root .env (see
// .env.example) via tsx's --env-file flag, same convention as the "dev" script.
//
// What this does and doesn't cover:
// - Exercises the real extractScheduleActions() call (prompt, schema,
//   forced function-calling) and the real normalizeAction() validation —
//   the same two layers apply-extraction.ts runs in production.
// - Simulates the schedule_items/candidate-scoping DB state in memory
//   (per private/group scope) well enough for the update/cancel/scope
//   fixtures, without a real Supabase project. State progresses from each
//   case's ACTUAL model output, not its expected one, so a wrong early
//   case can cascade into later failures — that's shown, not hidden.
// - Does NOT exercise webhook-level message de-duplication (the
//   raw_messages unique-key check in webhooks.ts): the "duplicate-delivery"
//   fixture tests that layer, not extraction, so it's reported as skipped
//   rather than silently dropped or falsely scored.
// - "ask" fixtures only check that the model asked at all, not its exact
//   reason text (model phrasing varies) — the actual reason is printed for
//   a human to judge.
// - "query" fixtures (schedule Q&A, CLAUDE.md rule 9's confirmed exception)
//   only check that the model recognized the question and resolved the
//   right single day — not the actual cross-scope item list that answer
//   would contain in production, which needs a real Supabase project (see
//   apply-extraction.test.ts's "query" describe block for that coverage).

import { GoogleGenAI } from "@google/genai";
import { DEFAULT_TIME_ZONE } from "@scheduling/shared";
import { ExtractionFailedError, extractScheduleActions, type CandidateItem } from "../src/ai/extract.js";
import { normalizeAction, type NormalizedAction, type ScheduleItemType } from "../src/ai/extraction-schema.js";
import {
  getZonedNowParts,
  resolveDateExpression,
  utcIsoToZonedParts,
  zonedTimeToUtcIso,
} from "../src/schedule/resolve-datetime.js";
import { ANCHOR_NOW, extractionCases, type ExtractionCase } from "../src/ai/extraction-fixtures.js";

// Matches the bot display name used by the group-sourced fixtures and
// CLAUDE.md's Zalo note — real group messages carry this prefix and
// webhooks.ts strips it before extraction; this script does the same so the
// eval sees exactly what production would send to the model.
const BOT_DISPLAY_NAME = "Bot Trợ lí lịch trình";

function stripBotMention(text: string, botDisplayName: string): string {
  const trimmed = text.trim();
  const prefix = `@${botDisplayName}`;
  if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
    return trimmed.slice(prefix.length).trim();
  }
  return trimmed;
}

type StoredItem = {
  ref: string;
  title: string;
  type: ScheduleItemType;
  startIso: string;
  endIso: string;
  location: string | null;
};

type AppliedSummary =
  | { kind: "created"; ref: string; title: string; type: ScheduleItemType; startIso: string; endIso: string; location: string | null }
  | { kind: "updated"; ref: string; startIso: string; endIso: string }
  | { kind: "cancelled"; ref: string }
  | { kind: "answered"; dateLabel: string }
  | { kind: "asked"; reason: string };

function scopeKeyFor(c: ExtractionCase): string {
  return c.source === "group" ? `group:${c.groupId}` : "private";
}

function candidatesFor(itemsByScope: Map<string, Map<string, StoredItem>>, scope: string): CandidateItem[] {
  const items = itemsByScope.get(scope);
  if (!items) return [];
  return [...items.values()].map((i) => ({ ref: i.ref, title: i.title, startIso: i.startIso, endIso: i.endIso, location: i.location }));
}

// Mirrors apply-extraction.ts's own loop over normalized actions, but against
// the in-memory `itemsByScope` map instead of schedule_items — this script
// has no real Supabase project to talk to (see the file header).
function applyActions(
  itemsByScope: Map<string, Map<string, StoredItem>>,
  scope: string,
  c: ExtractionCase,
  normalized: NormalizedAction[],
): AppliedSummary[] {
  let scopeItems = itemsByScope.get(scope);
  if (!scopeItems) {
    scopeItems = new Map<string, StoredItem>();
    itemsByScope.set(scope, scopeItems);
  }
  const anchorNow = new Date(ANCHOR_NOW);
  const summaries: AppliedSummary[] = [];
  let createIndex = 0;

  for (const action of normalized) {
    if (action.action === "ask") {
      summaries.push({ kind: "asked", reason: action.reason });
      continue;
    }

    if (action.action === "create") {
      const dateParts = resolveDateExpression(action.date, getZonedNowParts(anchorNow, DEFAULT_TIME_ZONE));
      const startIso = zonedTimeToUtcIso(dateParts, action.startTime, DEFAULT_TIME_ZONE);
      const endIso = zonedTimeToUtcIso(dateParts, action.endTime, DEFAULT_TIME_ZONE);
      // Fixtures without a refId are never referenced by a later case, so a
      // synthetic per-case ref is enough to keep them in the candidate pool.
      const ref = c.refId ?? `${c.id}#${createIndex++}`;
      scopeItems.set(ref, { ref, title: action.title, type: action.type, startIso, endIso, location: action.location });
      summaries.push({ kind: "created", ref, title: action.title, type: action.type, startIso, endIso, location: action.location });
      continue;
    }

    if (action.action === "cancel") {
      scopeItems.delete(action.targetItemRef);
      summaries.push({ kind: "cancelled", ref: action.targetItemRef });
      continue;
    }

    if (action.action === "query") {
      // The real "query" action answers from the full cross-scope schedule
      // via a live Supabase query (apply-extraction.ts's
      // answerScheduleQuery) — this script has no real DB to answer from
      // (see the file header), so it only checks which date the model
      // resolved the question to (compare()'s "query" case), not the
      // actual item list; that part is covered by
      // apply-extraction.test.ts's "query" describe block instead.
      const dateParts = resolveDateExpression(action.date, getZonedNowParts(anchorNow, DEFAULT_TIME_ZONE));
      const dateLabel = `${dateParts.year}-${pad2(dateParts.month)}-${pad2(dateParts.day)}`;
      summaries.push({ kind: "answered", dateLabel });
      continue;
    }

    // update
    const existing = scopeItems.get(action.targetItemRef);
    if (!existing) continue; // normalizeAction already validated the ref against this scope's candidates
    const existingStart = utcIsoToZonedParts(existing.startIso, DEFAULT_TIME_ZONE);
    const existingEnd = utcIsoToZonedParts(existing.endIso, DEFAULT_TIME_ZONE);
    const dateParts = action.date
      ? resolveDateExpression(action.date, getZonedNowParts(anchorNow, DEFAULT_TIME_ZONE))
      : existingStart.date;
    const startTime = action.startTime ?? existingStart.time;
    const endTime = action.endTime ?? existingEnd.time;
    const startIso = zonedTimeToUtcIso(dateParts, startTime, DEFAULT_TIME_ZONE);
    const endIso = zonedTimeToUtcIso(dateParts, endTime, DEFAULT_TIME_ZONE);
    existing.startIso = startIso;
    existing.endIso = endIso;
    summaries.push({ kind: "updated", ref: action.targetItemRef, startIso, endIso });
  }

  return summaries;
}

function isoEqual(a: string, b: string): boolean {
  return new Date(a).getTime() === new Date(b).getTime();
}

function pad2(n: number): string {
  return n.toString().padStart(2, "0");
}

function compare(c: ExtractionCase, summaries: AppliedSummary[]): { pass: boolean; detail: string } {
  const expected = c.expected;

  switch (expected.kind) {
    case "items": {
      const created = summaries.filter((s): s is Extract<AppliedSummary, { kind: "created" }> => s.kind === "created");
      if (created.length !== expected.items.length) {
        return { pass: false, detail: `expected ${expected.items.length} created item(s), got ${created.length}` };
      }
      const problems: string[] = [];
      const remaining = [...created];
      for (const exp of expected.items) {
        const idx = remaining.findIndex((a) => a.title === exp.title);
        if (idx === -1) {
          problems.push(`no created item titled "${exp.title}"`);
          continue;
        }
        const actual = remaining.splice(idx, 1)[0]!;
        if (!isoEqual(actual.startIso, exp.start)) problems.push(`"${exp.title}": start ${actual.startIso} != expected ${exp.start}`);
        if (!isoEqual(actual.endIso, exp.end)) problems.push(`"${exp.title}": end ${actual.endIso} != expected ${exp.end}`);
        if (actual.location !== exp.location) {
          problems.push(`"${exp.title}": location ${JSON.stringify(actual.location)} != expected ${JSON.stringify(exp.location)}`);
        }
        if (actual.type !== exp.type) problems.push(`"${exp.title}": type ${actual.type} != expected ${exp.type}`);
      }
      return problems.length === 0 ? { pass: true, detail: "ok" } : { pass: false, detail: problems.join("; ") };
    }

    case "update": {
      const updated = summaries.find(
        (s): s is Extract<AppliedSummary, { kind: "updated" }> => s.kind === "updated" && s.ref === expected.updatesRefId,
      );
      if (!updated) return { pass: false, detail: `expected an update to ref "${expected.updatesRefId}"` };
      const problems: string[] = [];
      if (expected.patch.start && !isoEqual(updated.startIso, expected.patch.start)) {
        problems.push(`start ${updated.startIso} != expected ${expected.patch.start}`);
      }
      if (expected.patch.end && !isoEqual(updated.endIso, expected.patch.end)) {
        problems.push(`end ${updated.endIso} != expected ${expected.patch.end}`);
      }
      return problems.length === 0 ? { pass: true, detail: "ok" } : { pass: false, detail: problems.join("; ") };
    }

    case "cancel": {
      const cancelled = summaries.some((s) => s.kind === "cancelled" && s.ref === expected.updatesRefId);
      return cancelled ? { pass: true, detail: "ok" } : { pass: false, detail: `expected a cancel of ref "${expected.updatesRefId}"` };
    }

    case "query": {
      const answered = summaries.find((s): s is Extract<AppliedSummary, { kind: "answered" }> => s.kind === "answered");
      if (!answered) return { pass: false, detail: `expected a 'query' resolving to ${expected.date}` };
      return answered.dateLabel === expected.date
        ? { pass: true, detail: "ok (date resolution only — see file header for what this eval doesn't check)" }
        : { pass: false, detail: `resolved to ${answered.dateLabel} != expected ${expected.date}` };
    }

    case "ask": {
      const asked = summaries.filter((s): s is Extract<AppliedSummary, { kind: "asked" }> => s.kind === "asked");
      return asked.length > 0
        ? { pass: true, detail: `ok (model's reason: "${asked[0]!.reason}")` }
        : { pass: false, detail: "expected an 'ask', model did not ask" };
    }

    case "none": {
      return summaries.length === 0 ? { pass: true, detail: "ok" } : { pass: false, detail: `expected no actions, got ${summaries.length}` };
    }

    case "duplicate":
      // Handled before compare() is ever called for this case — see main().
      throw new Error("unreachable: duplicate cases are skipped, not compared");
  }
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL;
  if (!apiKey) {
    throw new Error(
      "Missing GEMINI_API_KEY. Run this with `npm run eval:extraction -w apps/api` from the repo root, with your real .env in place (see .env.example).",
    );
  }
  if (!model) {
    throw new Error("Missing GEMINI_MODEL. Set it in the repo root .env (see .env.example).");
  }

  const client = new GoogleGenAI({});
  const itemsByScope = new Map<string, Map<string, StoredItem>>();

  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const c of extractionCases) {
    if (c.expected.kind === "duplicate") {
      skipped++;
      console.log(`SKIP  ${c.id} — tests webhook-level de-dup (raw_messages unique key), not extraction; not exercised by this eval.`);
      continue;
    }

    const scope = scopeKeyFor(c);
    const candidates = candidatesFor(itemsByScope, scope);
    const candidateRefs = new Set(candidates.map((x) => x.ref));
    const text = c.source === "group" ? stripBotMention(c.text, BOT_DISPLAY_NAME) : c.text;

    let normalized: NormalizedAction[];
    try {
      const result = await extractScheduleActions({
        client,
        model,
        text,
        anchorNow: new Date(ANCHOR_NOW),
        timeZone: DEFAULT_TIME_ZONE,
        candidates,
      });
      normalized = result.actions.map((raw) => normalizeAction(raw, candidateRefs));
    } catch (err) {
      if (err instanceof ExtractionFailedError) {
        normalized = [{ action: "ask", reason: err.reason }];
      } else {
        throw err;
      }
    }

    const summaries = applyActions(itemsByScope, scope, c, normalized);
    const { pass, detail } = compare(c, summaries);

    if (pass) {
      passed++;
      console.log(`PASS  ${c.id} — ${detail}`);
    } else {
      failed++;
      console.log(`FAIL  ${c.id} — ${detail}`);
      console.log(`      actual: ${JSON.stringify(normalized)}`);
    }
  }

  console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped (of ${extractionCases.length} fixture cases)`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error("Eval crashed:", err);
  process.exitCode = 1;
});
