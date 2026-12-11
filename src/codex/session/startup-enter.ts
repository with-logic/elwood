/** Track terminal-submitted turns during first readiness (PRD §7A.3, C-CODEX-30). */
import { bracketedPasteEnd, bracketedPasteStart } from "../../core/input/constants.ts";
import { onCallerInput } from "../../runtime/session/session-input.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";

const enterCode = 13;
const escapeCode = 27;

/** Subscribe to caller keys until close and return the current generation of Enters outside paste. */
export function trackRawStartupEnters(
  terminal: ElwoodTerminal,
  closing: AbortSignal,
  watching: () => boolean,
): () => number {
  let generation = 0;
  let inPaste = false;
  let matched = 0;
  // Keep only delimiter progress. Raw input and bracketed-paste markers can span writes.
  function observeCode(code: number | undefined): void {
    const marker = inPaste ? bracketedPasteEnd : bracketedPasteStart;
    if (code !== marker.charCodeAt(matched)) {
      matched = code === escapeCode ? 1 : 0;
      if (code === enterCode && !inPaste) generation++;
      return;
    }
    if (++matched === marker.length) {
      inPaste = !inPaste;
      matched = 0;
    }
  }
  const unsubscribe = onCallerInput(terminal, (data) => {
    if (watching()) {
      for (let i = 0; i < data.length; i++)
        observeCode(typeof data === "string" ? data.charCodeAt(i) : data[i]);
    }
  });
  closing.addEventListener("abort", unsubscribe, { once: true });
  return () => generation;
}
