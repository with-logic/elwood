/** Preserve e2e test and cleanup failures while running every cleanup step (PRD §12). */

export type CleanupStep = () => void | Promise<void>;

export async function runWithCleanup(
  body: CleanupStep,
  cleanups: readonly CleanupStep[],
): Promise<void> {
  const failures: unknown[] = [];
  for (const action of [body, ...cleanups]) {
    try {
      await action();
    } catch (error) {
      failures.push(...(error instanceof AggregateError ? error.errors : [error]));
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Test and cleanup steps failed");
}
