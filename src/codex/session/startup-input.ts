/** Remember unconfirmed raw Enters while waiting for first readiness (C-CODEX-30). */
import { bracketedPasteEnd, bracketedPasteStart } from "../../core/input/constants.ts";

const carriageReturn = 13;
const escapeCode = 27;

export class CodexStartupInput {
  private inPaste = false;
  private markerProgress = 0;
  pendingEnters = 0;
  receivedInput = false;

  observe(input: string | Uint8Array, dialogVisible: boolean): void {
    this.receivedInput = true;
    for (let index = 0; index < input.length; index++) {
      const code = typeof input === "string" ? input.charCodeAt(index) : input[index];
      const marker = this.inPaste ? bracketedPasteEnd : bracketedPasteStart;
      if (code !== marker.charCodeAt(this.markerProgress)) {
        this.markerProgress = code === escapeCode ? 1 : 0;
        if (code === carriageReturn && !this.inPaste && !dialogVisible) this.pendingEnters++;
      } else if (++this.markerProgress === marker.length) {
        this.inPaste = !this.inPaste;
        this.markerProgress = 0;
      }
    }
  }

  confirmRawStart(): void {
    if (this.pendingEnters > 0) this.pendingEnters--;
  }
}
