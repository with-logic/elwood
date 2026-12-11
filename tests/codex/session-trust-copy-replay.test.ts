/** Replay changed folder access, directory consent and hooks review menus in Codex (C-TRUST-01/02, C-ATTN-15). */
import { assertType, test } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { changedCopy, verifyDrift } from "../helpers/trust-screen-drift.ts";
import { backstopMs, start } from "./backstop-harness.ts";
import { folderAccess175 } from "./launch-trust-frames.ts";

const cases = [
  {
    name: "Folder access action",
    frame: (cwd: string) => folderAccess175(100, cwd),
    from: "Trust and continue",
    to: "Open this folder",
    label: "workspace_trust",
  },
  {
    name: "hooks review action",
    frame: () => capturedFrame("codex-0.164.0/trust/hooks-no-hook-bypass"),
    from: "Trust all and continue",
    to: "Use reviewed choices",
    label: "hook_trust",
  },
] as const;
test.each(cases)("C-TRUST-01 C-ATTN-15 a changed $name leaves the menu with the caller", async ({
  frame,
  from,
  to,
  label,
}) => {
  const h = await start({ autotrust: true, initialSize: { cols: 100, rows: 40 } });
  await verifyDrift(
    h,
    tty(changedCopy(frame(h.cwd), from, to).trimEnd()),
    codexTty(codexComposer),
    label,
    backstopMs,
  );
});

test("C-TRUST-01 the Codex replay rejects Claude-only trust labels", () => {
  assertType<(h: Awaited<ReturnType<typeof start>>) => Promise<void>>((h) => {
    // @ts-expect-error Codex sessions cannot emit Claude skill-trust warnings.
    return verifyDrift(h, "", "", "skill_trust", backstopMs);
  });
});
