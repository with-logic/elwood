/**
 * A test seam that drops the bytes of every paste the backstop's release sends, and of its
 * Enters, so a real CLI never receives that input, as when a screen Elwood did not recognize
 * swallows it (PRD §5.3, C-API-77, C-E2E-45).
 */
let dropped = false;

export function setBackstopInputDroppedForTests(next: boolean): void {
  dropped = next;
}

export function resetBackstopInputSeamForTests(): void {
  dropped = false;
}

export function backstopInputDroppedForTests(): boolean {
  return dropped;
}
