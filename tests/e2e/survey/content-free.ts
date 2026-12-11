/**
 * The signal survey's content check (C-E2E-56, PRD §12): every string a recording kept must be an
 * identifier, a placeholder, an ordinal or a length, and a title only fixed parts. An MCP tool
 * name (`mcp__…`) counts as content: it names the account's connectors. Inside a tool's input or
 * output only placeholders, ordinals and a `type` or `status` pass, and every key must be an
 * identifier or a `<key:N>` placeholder (always one under `answers`). Inside an account block
 * every value, `null` included, must be `<account>`. An id kept verbatim also fails. An entry's
 * source must be listed, and its name must be safe words part by part (`shapes.ts`). A scripted
 * step must be one the survey lists, with a detail of flags, counts and identifiers only. An
 * entry may have no field but its own (`entryFields`), and only a log entry a `timedAtRead`. A leak
 * is reported by where it is and how long it is, never by what it says: an entry whose source or
 * name leaks is reported as `<entry>:<name>`.
 */

import { entryFields, type SurveyEntry, surveySources, surveySteps } from "./entry.ts";
import {
  accountKey,
  accountValue,
  contentKeyed,
  identifierLike,
  idValue,
  keptValueKey,
  kindKey,
  payloadKey,
  placeholder,
  safeWord,
} from "./shapes.ts";
import { fixedTitlePart } from "./terminal-signals.ts";

/** The kitty keyboard protocol's push, set and pop operators. */
const keyboardOp = /^[<=>]$/;
const titleLength = /^<text:\d+>$/;
const keyPlaceholder = /^(?:<key:\d+>|id#\d+)$/;

type Place = { readonly key: string; readonly payload: boolean; readonly account: boolean };

/** Whether a string a recording kept could not carry content, given where it sits. */
function fineString(value: string, entry: SurveyEntry, { key, payload }: Place): boolean {
  if (entry.source === "terminal" && entry.name === "title" && key === "text") {
    return value.split(" | ").every((part) => fixedTitlePart.test(part) || titleLength.test(part));
  }
  const kept = payload ? kindKey.test(key) : keptValueKey.test(key);
  if (!kept) return placeholder.test(value);
  return safeWord(value) || placeholder.test(value) || keyboardOp.test(value);
}

/** Whether an entry's source is listed and its name safe; a step's must be a listed step. */
function fineName({ source, name }: SurveyEntry): boolean {
  if (!surveySources.some((known) => known === source)) return false;
  if (source === "step") return surveySteps.some((step) => step === name);
  return name.split("/").every((part) => safeWord(part) || placeholder.test(part));
}

/** A value's length as written: a string's own, anything else's as JSON. */
const size = (value: unknown): number =>
  typeof value === "string" ? value.length : JSON.stringify(value ?? null).length;

/** Where a step's detail is not flags, counts and identifiers, as `key (N chars)`. */
function stepLeaks(detail: unknown): string[] {
  if (detail === undefined) return [];
  if (typeof detail !== "object" || detail === null || Array.isArray(detail))
    return [`<detail> (${size(detail)} chars)`];
  return Object.entries(detail).flatMap(([key, value]) => {
    if (!identifierLike.test(key)) return [`<key> (${key.length} chars)`];
    if (typeof value === "number" || typeof value === "boolean") return [];
    if (typeof value === "string" && identifierLike.test(value)) return [];
    return [`${key} (${size(value)} chars)`];
  });
}

/** Where each string in a detail that could carry content sits, as `key (N chars)`. */
function detailLeaks(entry: SurveyEntry): string[] {
  const leaks: string[] = [];
  const visit = (value: unknown, at: Place): void => {
    const place = { ...at, account: at.account || accountKey.test(at.key) };
    if (place.account && (value === null || typeof value !== "object")) {
      if (value !== accountValue) leaks.push(`${place.key} (${String(value).length} chars)`);
    } else if (typeof value === "string") {
      if (!fineString(value, entry, place)) leaks.push(`${place.key} (${value.length} chars)`);
    } else if (typeof value === "object" && value !== null) {
      const keyedByContent = contentKeyed.test(place.key);
      for (const [field, inner] of Object.entries(value)) {
        const named = Array.isArray(value) || keyPlaceholder.test(field);
        const textKey = keyedByContent || !identifierLike.test(field) || idValue.test(field);
        if (!named && textKey) leaks.push(`<key of ${place.key}> (${field.length} chars)`);
        visit(inner, {
          key: Array.isArray(value) ? place.key : field,
          payload: place.payload || payloadKey.test(field),
          account: place.account,
        });
      }
    }
  };
  visit(entry.detail, { key: "", payload: false, account: false });
  return leaks;
}

/** Where each string that could carry content sits, as `source:name:key (N chars)`. */
export function contentLeaks(entries: readonly SurveyEntry[]): string[] {
  return entries.flatMap((entry) => {
    const named = fineName(entry);
    const where = named ? `${entry.source}:${entry.name}` : "<entry>:<name>";
    const nameLeak = named ? [] : [`${where} (${entry.name.length} chars)`];
    const leaks = entry.source === "step" ? stepLeaks(entry.detail) : detailLeaks(entry);
    const fields = Object.entries(entry)
      .filter(
        ([field]) => !entryFields.has(field) || (field === "timedAtRead" && entry.source !== "log"),
      )
      .map(([field, value]) => `<field> (${field.length + size(value)} chars)`);
    return [...nameLeak, ...[...leaks, ...fields].map((leak) => `${where}:${leak}`)];
  });
}
