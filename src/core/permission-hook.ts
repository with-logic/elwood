/** Contain hook-driven permission notifications under the existing bridge boundary (PRD §5.3/§6). */
import type { ElwoodAgentKind } from "./activity/index.ts";
import type { HookObservation } from "./hook-observation.ts";
import type { NativePermissionRequests } from "./native-permission.ts";

export function observePermissionHook(
  requests: NativePermissionRequests | undefined,
  agent: ElwoodAgentKind,
  event: Readonly<Record<string, unknown>>,
  observation: HookObservation,
) {
  let settle: ReturnType<NativePermissionRequests["beginHook"]>;
  observation.run("lifecycle", () => {
    settle = requests?.beginHook(agent, event);
  });
  return (result: unknown, sameSubmission?: () => boolean) =>
    observation.run("lifecycle", () => settle?.(result, sameSubmission?.() ?? true));
}

/** Capture a physical generation before either ending hook runs host callbacks. */
export function captureEndingSubmission(
  hookName: string,
  completion: { captureSubmissionGeneration(): () => boolean } | undefined,
) {
  if (hookName === "Stop" || hookName === "StopFailure")
    return completion?.captureSubmissionGeneration();
  return undefined;
}
