/** Distinguish raw caller intervention from a successful terminal write (PRD §5.3, C-API-56). */
import { runContained } from "../../core/contained.ts";
import { observeInputWrite } from "../../terminal/forwarded-input.ts";
import type { XtermTerminal } from "../../terminal/headless.ts";

type Confirm = (singleEscape: boolean) => unknown;
type Listener = (onWrite: (confirm: Confirm) => void) => void;
const listeners = new WeakMap<object, Set<Listener>>();

/**
 * Revoke automation before forwarding. A listener that needs physical write evidence
 * may register a confirmation for this attempt. No raw input content reaches listeners.
 */
export function onCallerInput(
  terminal: { readonly xterm: object },
  listener: Listener,
): () => void {
  const active = listeners.get(terminal.xterm);
  active?.add(listener);
  return () => {
    active?.delete(listener);
  };
}

export function bindCallerInput(xterm: XtermTerminal) {
  const active = new Set<Listener>();
  listeners.set(xterm, active);
  return <T>(dispatch: () => T): T => {
    const confirmations: Confirm[] = [];
    const onWrite = (confirm: Confirm) => confirmations.push(confirm);
    for (const listener of active) listener(onWrite);
    if (!confirmations.length) return dispatch();
    return observeInputWrite(
      xterm,
      (input) => () => {
        const singleEscape =
          typeof input === "string" ? input === "\x1b" : input.length === 1 && input[0] === 27;
        for (const confirm of confirmations) {
          runContained(() => void Promise.resolve(confirm(singleEscape)).catch(() => undefined));
        }
      },
      dispatch,
    );
  };
}
