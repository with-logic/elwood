/** Tracks printable PTY output across VT sequences and render batches (PRD §5.3, C-PTY-09). */

type PaintState = "text" | "escape" | "intermediate" | "csi" | "osc" | "string" | "stringEnd";
const visible = /[^\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: ESC and C1 sequence introducers
const sequenceStart = /[\x1b\x90\x98\x9b\x9d\x9e\x9f]/u;
const bell = 0x07;
const cancel = 0x18;
const substitute = 0x1a;
const escapeByte = 0x1b;
const csi = 0x9b;
const stringTerminator = 0x9c;
const osc = 0x9d;
const c1ControlStrings = new Set([0x90, 0x98, 0x9e, 0x9f]); // DCS, SOS, PM, APC
const escapedControlStrings = new Set([0x50, 0x58, 0x5e, 0x5f]); // ESC P, X, ^, _

/** Only text delivered outside a control sequence can attest that a repaint drew glyphs. */
export class PtyPaint {
  private state: PaintState = "text";
  private osc = false;

  /** A new writer can begin a command here without completing its predecessor's sequence. */
  get atCommandBoundary(): boolean {
    return this.state === "text";
  }

  observe(data: string): boolean {
    if (this.state === "text" && !sequenceStart.test(data)) return visible.test(data);
    let painted = false;
    for (const char of data) if (this.observeChar(char)) painted = true;
    return painted;
  }

  private observeChar(char: string): boolean {
    const byte = char.charCodeAt(0);
    if (this.state === "osc" || this.state === "string" || this.state === "stringEnd") {
      this.inControlString(byte);
    } else if (byte === escapeByte) {
      this.state = "escape";
    } else if (byte === cancel || byte === substitute) {
      this.state = "text";
    } else if (this.state === "text") {
      if (byte === csi) this.state = "csi";
      else if (byte === osc) this.openString(true);
      else if (c1ControlStrings.has(byte)) this.openString(false);
      else return visible.test(char);
    } else {
      this.inSequence(byte);
    }
    return false;
  }

  private inSequence(byte: number): void {
    if (this.state === "csi") {
      if (byte >= 0x40 && byte <= 0x7e) this.state = "text";
    } else if (byte >= 0x20 && byte <= 0x2f) {
      this.state = "intermediate";
    } else if (byte >= 0x30 && byte <= 0x7e) {
      if (this.state === "escape") this.afterEscape(byte);
      else this.state = "text";
    }
  }

  private afterEscape(byte: number): void {
    if (byte === 0x5b)
      this.state = "csi"; // ESC [
    else if (byte === 0x5d)
      this.openString(true); // ESC ]
    else if (escapedControlStrings.has(byte)) this.openString(false);
    else this.state = "text";
  }

  private openString(osc: boolean): void {
    this.osc = osc;
    this.state = osc ? "osc" : "string";
  }

  private inControlString(byte: number): void {
    if (
      byte === stringTerminator ||
      byte === cancel ||
      byte === substitute ||
      (this.state === "stringEnd" && byte === 0x5c) ||
      (this.osc && byte === bell)
    ) {
      this.state = "text";
    } else if (byte === escapeByte) {
      this.state = "stringEnd";
    } else {
      this.state = this.osc ? "osc" : "string";
    }
  }
}
