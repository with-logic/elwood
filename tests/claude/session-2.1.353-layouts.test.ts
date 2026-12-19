/** Claude 2.1.353 workspace and composer layouts (C-CLAUDE-10, C-ATTN-14). */
import { mkdirSync, realpathSync, renameSync, rmdirSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { tty } from "../fixtures/trust-composer.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

const shape = "─".repeat(96);
const screen = (lines: string[]) => `\x1b[2J\x1b[H\x1b[?25l\x1b[?2004h${tty(lines.join("\n"))}`;
const compactTrust = (path: string, selected = false) =>
  screen([
    shape,
    " Trust this folder?",
    "",
    ` ${path}`,
    "",
    " Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions",
    "",
    selected ? "   No, exit" : " ❯ No, exit",
    selected ? " ❯ Yes, I trust this folder" : "   Yes, I trust this folder",
    "",
    " enter to confirm · esc to cancel",
  ]);
const billingWarning = [
  "   Claude Code v2.1.353",
  "   Opus 5.5 · API Usage Billing",
  "",
  "⚠ Code Mode (experimental) isn't available: it isn't offered yet through a gateway or",
  "  proxy, or with Claude for Government. Starting with the ordinary tools.",
  "",
];
const composer = (placeholder: string, dim = true, banner = billingWarning) => {
  const cursor = placeholder.charAt(0) || " ";
  const tail = placeholder.slice(1);
  const colored = `\x1b[7m${cursor}\x1b[27m${dim ? "\x1b[2m" : ""}${tail}\x1b[0m`;
  return (
    screen([
      ...banner,
      shape,
      `❯\u00a0${colored}`,
      shape,
      "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
    ]) +
    "\x1b[" +
    (banner.length + 2) +
    ";3H"
  );
};
const navigate = "\x1b[H\x1b[B";

test("C-CLAUDE-10 Claude's compact trust menu only automates the checked launch path", async () => {
  const h = await start(
    { autotrust: true, initialSize: { cols: 140, rows: 40 } },
    { version: "2.1.353" },
  );
  await h.draw(compactTrust(`${realpathSync(h.session.cwd)}-other`));
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([]);
  const compact = compactTrust(realpathSync(h.session.cwd));
  await h.draw(screen([shape, " Trust this folder?"]));
  await h.draw(compact.replaceAll("\r\n\r\n", "\r\n"));
  expect(h.writes()).toEqual([]);
  await h.draw(
    compact.replace(
      "Files here can run code",
      "Files here can run code elsewhere.\r\n Files here can run code",
    ),
  );
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([]);
  await h.draw(compact);

  await vi.waitFor(() => expect(h.writes()).toEqual([navigate]), { interval: 10 });
  await h.draw(compactTrust(realpathSync(h.session.cwd), true));
  await vi.waitFor(() => expect(h.writes()).toEqual([navigate, `${navigate}\r`]), { interval: 10 });
  await h.draw(composer(""));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.session.status).toBe("ready");
  expect(h.warnings).not.toContainEqual(expect.objectContaining({ check: "dialog" }));
});

test("C-CLAUDE-10 a replaced launch directory with the same name cannot be trusted", async () => {
  const h = await start({ autotrust: true, initialSize: { cols: 140, rows: 40 } });
  const path = realpathSync(h.session.cwd);
  const moved = `${path}-old`;
  renameSync(path, moved);
  mkdirSync(path);
  try {
    await h.draw(compactTrust(path, true));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.writes()).toEqual([]);
  } finally {
    rmdirSync(path);
    renameSync(moved, path);
  }
});

test("C-ATTN-14 Claude's autocompact menu holds unchecked input through backstop", async () => {
  const h = await start({ initialSize: { cols: 140, rows: 40 } }, { version: "2.1.353" });
  const send = h.session.sendPrompt("hello", { inputTarget: "unchecked", startupWaitMs: 5000 });
  void send.catch(() => undefined);
  await h.draw(
    screen([
      shape,
      " Autocompact now defaults to 400k tokens",
      "",
      " ❯ Apply (all models)",
      "   Apply (Fable 5.2 only)",
      "   Keep 1M",
      "",
      " enter to confirm · esc to close",
    ]),
  );
  await vi.advanceTimersByTimeAsync(backstopMs + 500);
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  expect(h.reports().join("\n")).toContain("claude-autocompact-menu");
  await h.draw(composer(""));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("hello"), "\r"]);
  await send;
});

test.each([
  ["Send a message to try again", true],
  ["Send a message to try again", false],
  ['Try "how does <filepath> work?"', false],
] as const)("C-API-76 Claude recognizes a placeholder after a native hold (%s, hardware=%s)", async (placeholder, hardware) => {
  const h = await start({ initialSize: { cols: 140, rows: 40 } }, { version: "2.1.353" });
  await h.draw(compactTrust(realpathSync(h.session.cwd)));
  const sent = h.session.sendPrompt("retry", { inputTarget: "unchecked", startupWaitMs: 5000 });
  void sent.catch(() => undefined);
  await h.draw(composer(placeholder, false));
  await vi.advanceTimersByTimeAsync(6_000);
  expect(h.writes()).toEqual([]);
  await h.draw(hardware ? `${composer(placeholder)}\x1b[?25h` : composer(placeholder));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("retry"), "\r"]);
  await sent;
});
