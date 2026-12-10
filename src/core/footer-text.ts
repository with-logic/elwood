/**
 * A native dialog's footer row compared with the footer Elwood knows, in any letter case
 * (PRD §5.4, C-TRUST-03). Claude Code 2.1.341 writes in lower case the footers its earlier
 * releases capitalized, such as `enter to confirm · esc to cancel`; the words are what
 * identify a footer, not their case. Blanks around the row are ignored, as a frame pads it.
 * Not the generic footer grammar (`footerRow` in `trust/dialog.ts`): this compares one row
 * with one footer Elwood names.
 */
export function matchesFooter(row: string | undefined, footer: string): boolean {
  return row?.trim().toLowerCase() === footer.toLowerCase();
}
