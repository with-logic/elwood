/**
 * The signal survey's content check (C-E2E-56, PRD §12): every string a recording took from a CLI
 * or from Elwood must be an identifier, a placeholder, an ordinal or a length, and a title only
 * fixed parts. An MCP tool name (`mcp__…`) counts as content: it names the account's connectors.
 * Inside a tool's input or output only placeholders, ordinals and a `type` or `status` pass, and
 * every key must be an identifier or a `<key:N>` placeholder (always one under `answers`). Inside
 * an account block every value, number or flag included, must be `<account>`. An id kept verbatim
 * and a word describing the account also fail. Scripted steps are the survey's own words and are
 * not checked. A leak is reported by where it is and how long it is, never by what it says.
 */

import type { SurveyEntry } from "./recorder.ts";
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
} from "./shapes.ts";
import { fixedTitlePart } from "./terminal-signals.ts";

/** The kitty keyboard protocol's push, set and pop operators. */
const keyboardOp = /^[<=>]$/;
const connectorTool = /^mcp__/;
const titleLength = /^<text:\d+>$/;
const keyPlaceholder = /^(?:<key:\d+>|id#\d+)$/;

type Place = { readonly key: string; readonly payload: boolean; readonly account: boolean };

/** Whether a string a recording kept could not carry content, given where it sits. */
function fineString(value: string, name: string, { key, payload }: Place): boolean {
  if (name === "title" && key === "text") {
    return value.split(" | ").every((part) => fixedTitlePart.test(part) || titleLength.test(part));
  }
  const kept = payload ? kindKey.test(key) : keptValueKey.test(key);
  if (!kept) return placeholder.test(value);
  const word = identifierLike.test(value) || placeholder.test(value) || keyboardOp.test(value);
  return word && !connectorTool.test(value) && !idValue.test(value);
}

/** Where each string that could carry content sits, as `source:name:key (N chars)`. */
export function contentLeaks(entries: readonly SurveyEntry[]): string[] {
  const leaks: string[] = [];
  for (const entry of entries) {
    if (entry.source === "step") continue;
    const where = (key: string, size: number): string =>
      `${entry.source}:${entry.name}:${key} (${size} chars)`;
    const visit = (value: unknown, at: Place): void => {
      const place = { ...at, account: at.account || accountKey.test(at.key) };
      if (place.account && value !== null && typeof value !== "object") {
        if (value !== accountValue) leaks.push(where(place.key, String(value).length));
      } else if (typeof value === "string") {
        if (!fineString(value, entry.name, place)) leaks.push(where(place.key, value.length));
      } else if (typeof value === "object" && value !== null) {
        const keyedByContent = contentKeyed.test(place.key);
        for (const [field, inner] of Object.entries(value)) {
          const named = Array.isArray(value) || keyPlaceholder.test(field);
          const textKey = keyedByContent || !identifierLike.test(field) || idValue.test(field);
          if (!named && textKey) leaks.push(where(`<key of ${place.key}>`, field.length));
          visit(inner, {
            key: Array.isArray(value) ? place.key : field,
            payload: place.payload || payloadKey.test(field),
            account: place.account,
          });
        }
      }
    };
    visit(entry.detail, { key: "", payload: false, account: false });
  }
  return leaks;
}
