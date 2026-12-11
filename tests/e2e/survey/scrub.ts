/**
 * Turns a raw signal-survey recording into its content-free fixture (C-E2E-56, PRD §12). The
 * recorder keeps what it saw as it was, except for context records and activities, which it
 * reduces before anything is saved (see `recorder.ts`); everything else is removed here, so a
 * scrubber fix is a re-run over saved raw recordings, not another pass against the real CLIs.
 * Ids are numbered in the order they were recorded, so a fixture can show that a Stop names a
 * turn no hook started. A title change that reads the same once scrubbed is dropped. Every name
 * but a step's is shaped too (`nameShape`); a step's name and detail are the survey's own words,
 * which the content check holds to the listed steps and to identifiers (`content-free.ts`).
 */

import type { SurveyEntry } from "./entry.ts";
import { nameShape, Ordinals, recordDetail, shapeOf } from "./shapes.ts";
import { titleText } from "./terminal-signals.ts";

type Fields = Readonly<Record<string, unknown>>;

/** One entry's content-free detail; a scripted step's stays for the content check to hold. */
function scrubDetail(entry: SurveyEntry, ids: Ordinals): unknown {
  switch (entry.source) {
    case "step":
      return entry.detail;
    case "log":
      return recordDetail(entry.name, entry.detail, ids);
    case "terminal": {
      if (entry.name !== "title") return entry.detail;
      const { title, ...rest } = entry.detail as Fields;
      return { ...rest, text: titleText(String(title)) };
    }
    default:
      return shapeOf(entry.detail, ids);
  }
}

/** The fixture for a raw recording given in the order it was recorded, sorted by time. */
export function scrub(raw: readonly SurveyEntry[]): SurveyEntry[] {
  const ids = new Ordinals();
  const entries = raw.map((entry): SurveyEntry => {
    const name = entry.source === "step" ? entry.name : nameShape(entry.name);
    const detail = entry.detail === undefined ? {} : { detail: scrubDetail(entry, ids) };
    const { atMs, source } = entry;
    if (source !== "log") return { atMs, source, name, ...detail };
    const timing = entry.timedAtRead === true ? { timedAtRead: true as const } : {};
    return { atMs, source, name, ...detail, ...timing };
  });
  let lastTitle = "";
  return entries
    .sort((a, b) => a.atMs - b.atMs)
    .filter((entry) => {
      if (entry.source !== "terminal" || entry.name !== "title") return true;
      const { replayed: _replayed, ...title } = entry.detail as Fields;
      const key = JSON.stringify(title);
      if (key === lastTitle) return false;
      lastTitle = key;
      return true;
    });
}
