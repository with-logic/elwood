/**
 * A test seam that hides every configured composer from the startup gate, so a real CLI looks
 * like a release whose composer Elwood does not recognize: readiness then waits for a hook or
 * the backstop's release (PRD §5.3, C-API-76, C-E2E-42).
 */
let hidden = false;

export function setConfiguredComposerHiddenForTests(next: boolean): void {
  hidden = next;
}

export function resetConfiguredComposerSeamForTests(): void {
  hidden = false;
}

/** The adapter's configured-composer evidence, unless a test hides it. */
export function configuredUnlessHidden<Args extends readonly unknown[]>(
  configured: (frame: string, ...args: Args) => boolean,
): (frame: string, ...args: Args) => boolean {
  return (frame, ...args) => !hidden && configured(frame, ...args);
}
