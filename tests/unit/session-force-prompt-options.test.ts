/** Validation keeps the existing session lifecycle and Stop-scope precedence (C-API-78). */
import { afterEach, expect, test } from "vitest";
import { withStopInput } from "../../src/core/stop-input.ts";
import { ElwoodError, type SendPromptOptions } from "../../src/index.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(resetAdapters);

// Simulate untyped JavaScript options, including an inherited key and a non-string.
const invalid = { inputTarget: "constructor" } as unknown as SendPromptOptions;
const invalidNumber = { inputTarget: 42 } as unknown as SendPromptOptions;

test("C-API-78 invalid runtime input targets reject before the facade starts or the raw session queues", async () => {
  const { facade, helper, cwd } = createFacadeFixture("claude");
  const expectInvalid = async (sent: Promise<void>) => {
    const rejection = expect(sent).rejects;
    await rejection.toBeInstanceOf(ElwoodError);
    await rejection.toMatchObject({ code: "invalid_input_target" });
  };
  await expectInvalid(facade.sendPrompt("before lazy launch", invalid));
  expect(helper.ptys).toHaveLength(0);

  const session = await facade.start();
  const pty = helper.ptys[0]!;
  try {
    await expectInvalid(session.sendPrompt("before readiness", invalid));
    pty.emitData(emptyComposer("claude"));
    await session.terminal.settled();
    await nativeHooks("claude", session, cwd, pty).ready();
    expect(session.status).toBe("ready");
    await expectInvalid(session.sendPrompt("after readiness", invalidNumber));
    expect(pty.writes).toEqual([]);
  } finally {
    await facade.teardown();
  }
});

test("C-API-78 Stop expiry and terminal state take precedence over malformed target options", async () => {
  const { facade, helper } = createFacadeFixture("claude");
  const session = await facade.start();
  const release = Promise.withResolvers<void>();
  let late: Promise<unknown> | undefined;
  try {
    await withStopInput({ hookName: "Stop", session }, () => {
      late = release.promise
        .then(() => session.sendPrompt("expired Stop", invalid))
        .catch((error: unknown) => error);
      return Promise.resolve();
    });
    release.resolve();
    expect(await late).toMatchObject({ code: "wait_timeout", details: { dispatchStage: "none" } });
    expect(helper.ptys[0]?.writes).toEqual([]);

    await facade.close();
    await expect(session.sendPrompt("closed session", invalid)).rejects.toMatchObject({
      code: "session_not_running",
    });
  } finally {
    await facade.teardown();
  }
});
