/**
 * Reads Codex's update offer as a public `kind: "update"` dialog request: the banner and
 * the rows before the choices, the version pair, and the choices in native order
 * (PRD §5.13 "Codex update offers", C-ATTN-12).
 */
import { randomUUID } from "node:crypto";
import type { ElwoodUpdateDialogRequest } from "../../core/dialogs/types.ts";
import type { NumberedOption } from "../../core/terminal-options.ts";
import { updateDialogOptions, updateScreenBanner } from "./layout.ts";

/** The first choice row and everything after it. */
const choicesOnward = /^\s*[›>❯]?\s*\d+[.)]\s[\s\S]*/m;

export type CodexUpdateOffer = Pick<ElwoodUpdateDialogRequest, "text" | "versions"> & {
  readonly rows: readonly Pick<NumberedOption, "number" | "label">[];
};

/** The numbered offer that produced the public request and its opaque choice IDs. */
export type ListedCodexUpdate = {
  readonly request: ElwoodUpdateDialogRequest;
  readonly offer: CodexUpdateOffer;
  readonly key: string;
};

/** The offer on `frame`, or undefined unless its banner and one valid choice block are drawn. */
export function readCodexUpdateOffer(frame: string): CodexUpdateOffer | undefined {
  // Most frames show no banner, so the choice rows are parsed only under one.
  const banner = updateScreenBanner.exec(frame);
  if (!banner) return undefined;
  const options = updateDialogOptions(frame);
  if (!options?.length) return undefined;
  const text = frame.slice(banner.index).replace(choicesOnward, "").replace(/\s+/g, " ").trim();
  const [, installed, offered] = banner;
  return {
    text,
    ...(installed && offered ? { versions: { installed, offered } } : {}),
    rows: options.map(({ number, label }) => ({ number, label })),
  };
}

/** Identity of the full native offer, including its numbered rows and excluding cursor selection. */
export const codexUpdateOfferKey = (offer: CodexUpdateOffer): string => JSON.stringify(offer);

export function createCodexUpdateDialogRequest(
  elwoodSessionId: string,
  offer: CodexUpdateOffer,
): ElwoodUpdateDialogRequest {
  return Object.freeze({
    id: randomUUID(),
    elwoodSessionId,
    agent: "codex",
    kind: "update",
    label: "codex_update",
    ...(offer.versions ? { versions: Object.freeze({ ...offer.versions }) } : {}),
    text: offer.text,
    choices: Object.freeze(
      offer.rows.map(({ label }) => Object.freeze({ id: randomUUID(), label })),
    ),
  });
}
