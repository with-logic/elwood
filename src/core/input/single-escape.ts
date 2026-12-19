/** Identify one Escape key without matching the prefix of a longer terminal sequence (C-API-56). */
export function isSingleEscape(input: string | Uint8Array): boolean {
  return typeof input === "string" ? input === "\x1b" : input.length === 1 && input[0] === 27;
}
