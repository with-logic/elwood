/**
 * Terminal events for the signal survey (C-E2E-56, PRD §12): the private modes a CLI sets or
 * resets (bracketed paste, focus reporting, the alternate screen, mouse reporting), the kitty
 * keyboard protocol, and the window title. Only changes are kept, so a fixture shows when bracketed
 * paste turned on, not every repaint. An escape sequence split across chunks is carried over to the
 * next chunk, up to 512 characters: a longer unfinished tail is no sequence this parser reads (a
 * title is far shorter), so it is dropped rather than held forever. A
 * title is recorded raw (its glyph class and its text with scratch paths redacted); `titleText`
 * makes it content-free when the recording is scrubbed, keeping only its ` | `-separated parts that
 * are the redactor's path placeholders or fixed CLI markers.
 */

type ModeName =
  | "mouse"
  | "mouse-drag"
  | "mouse-any"
  | "focus-reporting"
  | "mouse-sgr"
  | "alternate-screen"
  | "bracketed-paste";
type TitleGlyph = "braille-spinner" | "star-spinner" | "star" | "none";
/** The kitty keyboard protocol's push, set and pop operators. */
type KeyboardOp = ">" | "=" | "<";
const keyboardOps: readonly string[] = [">", "=", "<"] satisfies readonly KeyboardOp[];
const isKeyboardOp = (op: string): op is KeyboardOp => keyboardOps.includes(op);

/** One change, each name with its own detail. */
export type TerminalSignal =
  | { readonly name: ModeName; readonly detail: { readonly on: boolean } }
  | {
      readonly name: "kitty-keyboard";
      readonly detail: { readonly flags: number; readonly op: KeyboardOp };
    }
  | {
      readonly name: "title";
      readonly detail: { readonly glyph: TitleGlyph; readonly title: string };
    };

const modeNames: Readonly<Record<string, ModeName>> = {
  "1000": "mouse",
  "1002": "mouse-drag",
  "1003": "mouse-any",
  "1004": "focus-reporting",
  "1006": "mouse-sgr",
  "1049": "alternate-screen",
  "2004": "bracketed-paste",
};
const sequence =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences.
  /\u001b\[\?([\d;]+)([hl])|\u001b\[([>=<])(\d*)(?:;\d+)?u|\u001b\](?:0|2);([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences.
const complete = /^\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[^[\]])/;
const brailleSpinner = /^[⠀-⣿]/u;
const starSpinner = /^[✢✶✻✽]/u;
const maxCarry = 512;
/** Title parts kept as written: the redactor's path placeholders (`run.ts`), Codex's waiting
 * marker, Claude's own name. */
export const fixedTitlePart =
  /^(<(project|home|codex-home)>|\[ [!.] \] Action Required|Claude Code)$/;

/** A title's parts, content-free: fixed parts stay, any other part becomes its length. */
export function titleText(title: string): string {
  return title
    .split(" | ")
    .map((part) => part.trim())
    .map((part) => (fixedTitlePart.test(part) ? part : `<text:${part.length}>`))
    .join(" | ");
}

/** A title's leading glyph class, checked in this order. */
function titleGlyph(title: string): TitleGlyph {
  if (brailleSpinner.test(title)) return "braille-spinner";
  if (starSpinner.test(title)) return "star-spinner";
  if (title.startsWith("✳")) return "star";
  return "none";
}

/** A title's leading glyph class and its text with scratch paths redacted, still raw. */
function titleDetail(title: string, redact: (text: string) => string) {
  const glyph = titleGlyph(title);
  const rest = (glyph === "none" ? title : [...title].slice(1).join("")).trim();
  return { glyph, title: redact(rest) };
}

export class TerminalSignalParser {
  readonly #redact: (text: string) => string;
  readonly #modes = new Map<string, boolean>();
  #carry = "";
  #keyboard = "0";
  #title = "";

  constructor(redact: (text: string) => string) {
    this.#redact = redact;
  }

  /** The changes one chunk of output makes, in order. */
  push(data: string): TerminalSignal[] {
    const text = this.#carry + data;
    const lastEscape = text.lastIndexOf("\u001b");
    const tail = lastEscape < 0 ? "" : text.slice(lastEscape);
    const held = tail !== "" && !complete.test(tail) && tail.length < maxCarry;
    this.#carry = held ? tail : "";
    const body = held ? text.slice(0, lastEscape) : text;
    const signals: TerminalSignal[] = [];
    for (const match of body.matchAll(sequence)) {
      const [, modes, setOrReset, keyboardOp, flags, title] = match;
      if (modes !== undefined) signals.push(...this.#modeChanges(modes, setOrReset === "h"));
      else if (keyboardOp !== undefined && isKeyboardOp(keyboardOp))
        signals.push(...this.#keyboardChange(keyboardOp, flags));
      else if (title !== undefined) signals.push(...this.#titleChange(title));
    }
    return signals;
  }

  #modeChanges(modes: string, on: boolean): TerminalSignal[] {
    return modes.split(";").flatMap((mode) => {
      const name = modeNames[mode];
      if (name === undefined || this.#modes.get(mode) === on) return [];
      this.#modes.set(mode, on);
      return [{ name, detail: { on } }];
    });
  }

  #keyboardChange(op: KeyboardOp, flags: string | undefined): TerminalSignal[] {
    const next = op === "<" ? "0" : flags || "0";
    if (next === this.#keyboard) return [];
    this.#keyboard = next;
    return [{ name: "kitty-keyboard", detail: { flags: Number(next), op } }];
  }

  #titleChange(title: string): TerminalSignal[] {
    const detail = titleDetail(title, this.#redact);
    const key = `${detail.glyph}|${detail.title}`;
    if (key === this.#title) return [];
    this.#title = key;
    return [{ name: "title", detail }];
  }
}
