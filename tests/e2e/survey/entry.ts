/**
 * The signal survey's entry contract (C-E2E-56, PRD §12): the sources an entry can come from, the
 * scripted steps a scenario can record, and the guards that check a parsed line against them. A
 * raw recording, a fixture and the content check all use these lists, so a source or step name
 * not listed here cannot reach a fixture. An entry has only the fields below, and only a log
 * entry can be marked `timedAtRead`.
 */

export const surveySources = [
  "hook",
  "log",
  "terminal",
  "status",
  "warning",
  "dialog",
  "question",
  "delivery",
  "activity",
  "step",
] as const;
export type SurveySource = (typeof surveySources)[number];

/** Every step a scenario records: the survey's own words, so the only free text a fixture keeps. */
export const surveySteps = [
  "start",
  "stop",
  "resume",
  "send prompt",
  "prompt sent",
  "press Escape",
  "configured Codex startup",
  "enter /plan",
  "leave Plan mode",
  "press Shift+Tab (Plan mode)",
  "type /model with an argument",
  "accept model switch",
  "models used",
  "dialogs listed",
  "answer trust",
  "trust state before",
  "trust state after",
  "answer by keys",
  "timed out",
  "failed",
] as const;
export type SurveyStep = (typeof surveySteps)[number];

/** A step's detail: flags, counts and identifiers only. */
export type StepDetail = Readonly<Record<string, string | number | boolean>>;

type EntryFields = {
  /** Milliseconds since recording began (see `recorder.ts` for what each source's time means). */
  readonly atMs: number;
  readonly name: string;
  readonly detail?: unknown;
};

export type SurveyEntry =
  | (EntryFields & {
      readonly source: "log";
      /** A log record with no `timestamp` of its own, timed when the survey read it. */
      readonly timedAtRead?: true;
    })
  | (EntryFields & { readonly source: Exclude<SurveySource, "log">; readonly timedAtRead?: never });

/** The only fields an entry has. */
export const entryFields: ReadonlySet<string> = new Set([
  "atMs",
  "source",
  "name",
  "detail",
  "timedAtRead",
]);

type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null;

/** Whether a parsed line has a survey entry's fields, each of its own type, and no others. */
export function isSurveyEntry(value: unknown): value is SurveyEntry {
  if (!isFields(value)) return false;
  const { atMs, source, name, timedAtRead } = value;
  return (
    typeof atMs === "number" &&
    Number.isFinite(atMs) &&
    surveySources.some((known) => known === source) &&
    typeof name === "string" &&
    (timedAtRead === undefined || (timedAtRead === true && source === "log")) &&
    Object.keys(value).every((field) => entryFields.has(field))
  );
}

/** A survey entry as recorded: a title change carries its glyph class and raw title text. */
export function isRawSurveyEntry(value: unknown): value is SurveyEntry {
  if (!isSurveyEntry(value)) return false;
  if (value.source !== "terminal" || value.name !== "title") return true;
  const detail = value.detail;
  return (
    isFields(detail) && typeof detail["glyph"] === "string" && typeof detail["title"] === "string"
  );
}
