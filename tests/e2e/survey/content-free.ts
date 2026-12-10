/**
 * The signal survey's content check (C-E2E-56, PRD §12): every string a recording took from a CLI
 * or from Elwood must be an identifier, a placeholder, an ordinal or a length, and a title only
 * fixed parts. An MCP tool name (`mcp__…`) counts as content: it names the account's connectors.
 * Inside a tool's input or output only placeholders, ordinals and a `type` or `status` pass, and
 * every key must be an identifier or a `<key:N>` placeholder (always one under `answers`). An id
 * kept verbatim and a word describing the account also fail.
 * Scripted steps are the survey's own words and are not checked. A leak is reported by where it is
 * and how long it is, never by what it says.
 */

import type { SurveyEntry } from "./recorder.ts";
import {
  contentKeyed,
  identifierLike,
  idValue,
  keptValueKey,
  kindKey,
  payloadKey,
} from "./shapes.ts";

// The last alternative is the kitty keyboard protocol's push, set and pop operators.
const allowed = /^(?:[A-Za-z][\w.:-]{0,59}|id#\d+|<[a-z-]+(?::\d+)?>|<\+\d+>|[<=>])$/;
const connectorTool = /^mcp__/;
const titlePart = /^(?:<[a-z-]+(?::\d+)?>|\[ [!.] \] Action Required|Claude Code)$/;
const placeholder = /^(?:id#\d+|<[a-z-]+(?::\d+)?>|<\+\d+>)$/;
const keyPlaceholder = /^(?:<key:\d+>|id#\d+)$/;

/** Whether a string a recording kept could not carry content, given where it sits. */
function fineString(value: string, name: string, key: string, payload: boolean): boolean {
  if (name === "title" && key === "text") {
    return value.split(" | ").every((part) => titlePart.test(part));
  }
  const kept = payload ? kindKey.test(key) : keptValueKey.test(key);
  if (!kept) return placeholder.test(value);
  return allowed.test(value) && !connectorTool.test(value) && !idValue.test(value);
}

/** Where each string that could carry content sits, as `source:name:key (N chars)`. */
export function contentLeaks(entries: readonly SurveyEntry[]): string[] {
  const leaks: string[] = [];
  for (const entry of entries) {
    if (entry.source === "step") continue;
    const where = (key: string, size: number): string =>
      `${entry.source}:${entry.name}:${key} (${size} chars)`;
    const visit = (value: unknown, key: string, payload: boolean): void => {
      if (typeof value === "string") {
        if (!fineString(value, entry.name, key, payload)) leaks.push(where(key, value.length));
      } else if (typeof value === "object" && value !== null) {
        const keyedByContent = contentKeyed.test(key);
        for (const [field, inner] of Object.entries(value)) {
          const named = Array.isArray(value) || keyPlaceholder.test(field);
          const textKey = keyedByContent || !identifierLike.test(field) || idValue.test(field);
          if (!named && textKey) {
            leaks.push(where(`<key of ${key}>`, field.length));
          }
          visit(inner, Array.isArray(value) ? key : field, payload || payloadKey.test(field));
        }
      }
    };
    visit(entry.detail, "", false);
  }
  return leaks;
}
