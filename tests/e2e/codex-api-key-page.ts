/**
 * Taking a real Codex that has no login to its API key page, which shows the `OPENAI_API_KEY`
 * its CLI receives unmasked, for the e2e tests of what Elwood's startup reports carry from that
 * page (C-E2E-49, C-E2E-53; PRD §5.4, C-ATTN-06, C-ATTN-11). No assertion message prints the
 * screen.
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: C-E2E-49 and C-E2E-53 share these checks.
import assert from "node:assert/strict";
import type { CodexSessionApi } from "../../src/index.ts";
import { observeSession, waitFor } from "./helpers.ts";
import type { PtyRecord } from "./pty-record.ts";
import { isTerminalProtocolReply } from "./terminal-protocol-reply.ts";

/** Sets `name` in this process's environment, or removes it, and returns the undo. */
export function setEnv(name: string, value: string | undefined): () => void {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  return () => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  };
}

/**
 * Take `session`, a Codex just started on a home with no login, by raw keys to its API key page,
 * and wait until the page shows `key`, before the readiness deadline. On 0.175.0 `3` opens Sign
 * in another way, and Enter its first choice, the API key page; on 0.171.0 `3` opened the API key
 * page itself (docs/cli-behavior.md). The key is in the page's field from its first frame, and
 * Enter there would save it, so nothing more is sent. `record` records the session's PTY.
 */
export async function openApiKeyPage(session: CodexSessionApi, record: PtyRecord, key: string) {
  const observed = observeSession(session);
  const screen = () => session.terminal.snapshot().text;
  const shown = () => screen().includes(key);
  const sent: string[] = [];
  const send = (keys: string) => {
    sent.push(keys);
    return session.sendKeys(keys);
  };
  // `waitFor` ends on the first value other than `undefined` (docs in helpers.ts).
  const painted = (check: () => boolean, label: string, timeoutMs: number) =>
    waitFor(() => (check() ? true : undefined), label, timeoutMs);
  await painted(() => screen().includes("Sign in with ChatGPT"), "the sign-in screen", 20_000);
  await send("3");
  await painted(
    () => shown() || screen().includes("Use an OpenAI API key"),
    "the sign-in choices or the API key page",
    5_000,
  );
  if (!shown()) await send("\r");
  await painted(shown, "the API key page showing the fake key", 5_000);
  const reports = () =>
    observed.activities.flatMap((event) => (event.kind === "unrecognized_startup" ? [event] : []));
  assert.deepEqual(reports(), [], "the API key page was up before the readiness deadline");
  return {
    /** The page still shows the key. */
    shown,
    /** The session's `unrecognized_startup` activities so far. */
    reports,
    /** Every activity the session published, as JSON. */
    activitiesJson: () => JSON.stringify(observed.activities),
    /** Only the test's own keys reached the page: Elwood wrote nothing to it. */
    assertOnlyTestKeysWritten: () => {
      const written = record.writes
        .map(({ data }) => data)
        .filter((data) => !isTerminalProtocolReply(data));
      assert.deepEqual(written, sent);
    },
  };
}
