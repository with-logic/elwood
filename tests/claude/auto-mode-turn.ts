/** A real Claude session over the fake PTY for Auto Mode offer delivery (C-ATTN-09, C-ATTN-10, PRD §5.3). */
import { vi } from "vitest";
import { offerScreen, workingText } from "../fixtures/offer-frames.ts";
import { createFacadeFixture, nativeHooks } from "../fixtures/owned-turn/session.ts";

/** A 140x40 auto-mode session in a turn; `onReady` observes every later `ready`. */
export async function inTurn(onReady?: () => void) {
  const fixture = createFacadeFixture("claude", { initialSize: { cols: 140, rows: 40 } });
  const live = await fixture.facade.start();
  const pty = fixture.helper.ptys[0]!;
  const hooks = nativeHooks("claude", live, fixture.cwd, pty);
  await hooks.ready();
  await live.waitForStatus((status) => status === "ready", 1_000);
  pty.emitData(offerScreen(workingText));
  await hooks.submit("turn-1", "first");
  await live.waitForStatus((status) => status === "running", 1_000);
  await live.terminal.settled();
  vi.useFakeTimers();
  if (onReady)
    live.on("status", ({ status }) => {
      if (status === "ready") onReady();
    });
  const teardown = () => {
    vi.useRealTimers();
    return fixture.facade.teardown();
  };
  return { teardown, live, pty, hooks };
}
