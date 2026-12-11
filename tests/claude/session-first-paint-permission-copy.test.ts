/** An unfamiliar first approval paint must hold ordinary input (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { paste, start } from "./backstop-harness.ts";
import { ready } from "./login-helpers.ts";

const permission = (name: string) =>
  readNativeInputFrame(
    new URL(`../fixtures/claude-2.1.310/permission-declined/${name}.json`, import.meta.url),
  );

test("C-ATTN-02 changed Claude approval heading on the first paint must hold input until native clearance", async () => {
  const dialog = permission("dialog");
  const { session, draw, writes } = await start({ initialSize: dialog });
  await ready(session.cwd, session);

  const drift = dialog.text.replace("Do you want to proceed?", "Approve this action?");
  expect(drift).not.toBe(dialog.text);
  await draw(nativeFrameOutput({ ...dialog, text: drift }));
  const before = writes().length;
  const queued = session.sendMessage("after approval");
  void queued.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(writes().slice(before)).toEqual([]);
  await draw(nativeFrameOutput(permission("declined")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes().slice(before)).toEqual([paste("after approval"), "\r"]);
  await queued;
});
