/** Real zsh profile on a PTY before Codex 0.174.0's replayed composer (C-E2E-43, C-PTY-10). */
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  openSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { firstMessage, pasted, recordedHooks } from "../helpers/backstop-release-replay.ts";
import { replayTurnHooks } from "../helpers/backstop-turn-replay.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { ptys, tempDir } from "./helpers.ts";

const question = "Run the nightly cleanup before this shell starts? [y/N] ";
const forged = "0123456789abcdef0123456789abcdef";

test.skipIf(!existsSync("/bin/zsh"))(
  "C-E2E-43 a real login profile reads no held input before the Codex handoff",
  async () => {
    const home = tempDir();
    const deadline = join(home, "read-deadline");
    const answer = join(home, "answer");
    execFileSync("mkfifo", [deadline]);
    // zselect waits for actual terminal input or the test clock's 25-second deadline.
    writeFileSync(
      join(home, ".zprofile"),
      [
        "zmodload zsh/zselect || exit 1",
        'exec {clock}<>"$ZDOTDIR/read-deadline"',
        `printf '\\033]7766;elwood-launch\\a\\033]7766;elwood-launch;${forged}\\a'`,
        `print -nr -- '${question}'`,
        "zselect -r 0 $clock || exit 1",
        'answer=""',
        'if [[ " $reply " = *" 0 "* ]]; then IFS= read -r answer; fi',
        'print -r -- "$answer" > "$ZDOTDIR/answer"',
      ].join("\n"),
    );
    const turns = recordedHooks();
    const h = await start({
      hooks: turns.hooks,
      readinessBackstopMs: 10_000,
      autotrust: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      initialSize: { cols: 70, rows: 30 },
    });
    const pty = ptys[0]!;
    const fd = openSync(deadline, constants.O_RDWR | constants.O_NONBLOCK);
    const shell = nodePtyFactory({
      command: "/bin/zsh",
      args: ["-dilc", ":"],
      cwd: home,
      size: { cols: 100, rows: 30 },
      env: { HOME: home, ZDOTDIR: home, PATH: "/bin:/usr/bin", TERM: "xterm-256color" },
    });
    const asked = Promise.withResolvers<string>();
    let output = "";
    shell.onData((bytes) => {
      output += bytes;
      if (output.includes(question)) asked.resolve(output);
    });
    const exited = new Promise<number>((resolve) =>
      shell.onExit(({ exitCode }) => resolve(exitCode)),
    );
    const recordWrite = pty.write.bind(pty);
    const profileInput = vi.spyOn(pty, "write").mockImplementation((data) => {
      recordWrite(data);
      shell.write(data);
    });
    try {
      const sent = h.session.sendMessage(firstMessage);
      void sent.catch(() => {});
      const frame = await Promise.race([
        asked.promise,
        exited.then(() => {
          throw new Error("zsh exited before its question");
        }),
      ]);
      await h.paintStartupFile(frame);
      await vi.advanceTimersByTimeAsync(12_000);
      expect(h.warnings.map((w) => w.code)).toContain("initial_ready_backstop");
      expect(h.session.status).toBe("blocked");
      expect(pty.writes).toEqual([]);
      expect(existsSync(answer)).toBe(false);
      await vi.advanceTimersByTimeAsync(13_000);
      writeSync(fd, "deadline\n");
      expect(await exited).toBe(0);
      expect(readFileSync(answer, "utf8")).toBe("\n");
      profileInput.mockRestore();
      const idle = capturedFrame("codex-0.174.0/composer/idle-70").trimEnd();
      await h.paint(codexTty(idle));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(pty.writes).toEqual(pasted(firstMessage));
      await sent;
      await replayTurnHooks("codex", h.session, pty, firstMessage, 1);
      expect(turns.prompts).toEqual([firstMessage]);
      expect(turns.stops).toHaveLength(1);
    } finally {
      profileInput.mockRestore();
      closeSync(fd);
      shell.kill();
    }
  },
);
