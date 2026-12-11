/** An unfamiliar first approval paint must hold ordinary input (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { paste, start } from "./backstop-harness.ts";
import { ready } from "./login-helpers.ts";

const permission = (name: "dialog" | "declined") =>
  readNativeInputFrame(
    new URL(`../fixtures/claude-2.1.310/permission-declined/${name}.json`, import.meta.url),
  );

test.each([
  "sendMessage",
  "sendPrompt",
] as const)("C-ATTN-02 changed Claude approval heading holds %s until native clearance", async (send) => {
  const dialog = permission("dialog");
  const { session, draw, writes } = await start({ initialSize: dialog });
  await ready(session.cwd, session);

  const drift = dialog.text.replace("Do you want to proceed?", "Approve this action?");
  expect(drift).not.toBe(dialog.text);
  await draw(nativeFrameOutput({ ...dialog, text: drift }));
  const before = writes().length;
  expect(session.status).toBe("ready");
  const queued = session[send]("after approval");
  void queued.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(writes().slice(before)).toEqual([]);
  await draw(nativeFrameOutput(permission("declined")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes().slice(before)).toEqual([paste("after approval"), "\r"]);
  await queued;
});

test("C-API-76 a changed live Claude dialog warns and expires once without late delivery", async () => {
  const dialog = permission("dialog");
  const h = await start({ initialSize: dialog });
  await h.draw(nativeFrameOutput(permission("declined")));
  await ready(h.session.cwd, h.session);
  const drift = dialog.text.replace("Do you want to proceed?", "Approve this action?");
  await h.draw(nativeFrameOutput({ ...dialog, text: drift }));
  const sent = h.session.sendMessage("expire on Claude live target");
  const settled = vi.fn();
  void sent.then(settled, settled);
  const expired = expect(sent).rejects.toMatchObject({ code: "wait_timeout" });
  vi.advanceTimersByTime(119_999);
  await vi.advanceTimersByTimeAsync(0);
  const targetWarnings = () =>
    h.warnings.filter(
      (warning) => warning.code === "screen_unrecognized" && warning.check === "input_target",
    );
  expect(targetWarnings()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(targetWarnings()).toHaveLength(1);
  vi.advanceTimersByTime(479_999);
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  await expired;
  await h.draw(nativeFrameOutput(permission("declined")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([]);
});
