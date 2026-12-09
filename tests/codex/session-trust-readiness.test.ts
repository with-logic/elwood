/** Native Codex trust gates hold queued input independently of attention (C-API-28). */

import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { startCodex } from "../../src/index.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { asScreen } from "../helpers/model-pickers.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { nativePath } from "./launch-trust-frames.ts";

/** Codex 0.154.0's directory gate, drawn for the session's own launch folder `cwd`. */
const codexDirectoryTrustFrame = (cwd: string) => {
  const frame = readFileSync(
    new URL("../fixtures/codex-0.154.0/directory.txt", import.meta.url),
    "utf8",
  );
  const capturePath = "/private/tmp/elwood-native-codex-CAPTURE/project";
  if (!frame.includes(capturePath)) throw new Error(`directory.txt does not name ${capturePath}`);
  return frame.replace(capturePath, nativePath(cwd));
};
/** Codex 0.154.0's hook gate, which names no folder. */
const codexHooksTrustFrame = () =>
  readFileSync(new URL("../fixtures/codex-0.154.0/hooks.txt", import.meta.url), "utf8");

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

// The number is typed once per appearance. The directory gate's caret sits on its
// affirmative, so it retries with Enter alone; the hook gate's does not, and with no
// output after the answer nothing shows it was ignored, so it is not typed again.
test.each([
  [true, codexDirectoryTrustFrame, "1\r", "\r"],
  [false, codexHooksTrustFrame, "2\r", undefined],
] as const)("C-TRUST-01 Codex native trust replacing an update holds readiness after ignored numbered writes (%s)", async (autotrust, frame, answer, retry) => {
  installFakes({ supportsHookTrustBypass: false });
  const cwd = tempDir();
  const session = await startCodex({ cwd, autotrust });
  try {
    const attention: string[] = [];
    const answered: string[] = [];
    const warnings: string[] = [];
    session.on("warning", (event) => warnings.push(event.code));
    session.on("activity", (event) => {
      if (event.kind === "attention") attention.push(event.label);
      if (event.kind === "startup_prompt") answered.push(event.label);
    });
    const queued = session.sendMessage("hello");
    // Observe teardown cancellation after a failed assertion; the later await still propagates errors.
    void queued.catch(() => undefined);
    vi.useFakeTimers();
    ptys[0]!.emitData(asScreen("Update available! 0.151.0 -> 0.152.0"));
    await vi.advanceTimersByTimeAsync(50);
    expect(session.status).toBe("blocked");
    attention.length = 0;
    ptys[0]!.emitData(asScreen(frame(cwd)));
    await vi.advanceTimersByTimeAsync(500);
    // The prior update owns the existing block until native clearance; trust
    // automation must not create a new human-attention episode meanwhile.
    expect(attention).toEqual([]);
    ptys[0]!.emitData(asScreen("Repainting choices…"));
    await vi.advanceTimersByTimeAsync(500);
    expect(attention).toEqual([]);
    expect(session.status).toBe("blocked");
    ptys[0]!.emitData(
      asScreen("Do you trust the newly requested capability?\n1. Yes\n2. No\nEnter to confirm"),
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(attention).toEqual(["codex-unknown_gate-prompt"]);
    ptys[0]!.emitData(asScreen(frame(cwd)));
    await vi.advanceTimersByTimeAsync(10_500);
    // Both appearances of the gate get the number once; only Enter ever repeats it.
    expect(ptys[0]!.writes.filter((input) => input !== retry)).toEqual([answer, answer]);
    expect(ptys[0]!.writes.includes("\r")).toBe(retry !== undefined);
    expect(answered).toEqual([]);
    expect(warnings).toEqual([]);
    expect(session.status).not.toBe("ready");
    expect(session.status).toBe("blocked");
    expect(attention).toContain(`codex-${autotrust ? "workspace_trust" : "hook_trust"}-prompt`);
    ptys[0]!.emitData(`\u001b[2J\u001b[H${codexTty(codexComposer)}`);
    await vi.advanceTimersByTimeAsync(500);
    await queued;
    expect(ptys[0]!.writes).toContain("\u001b[200~hello\u001b[201~");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
