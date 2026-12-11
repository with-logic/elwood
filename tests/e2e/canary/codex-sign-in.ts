/** Native sign-in proof for PRD §12 and the C-E2E-49/53 startup-report replays. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CodexSessionApi, startCodex } from "../../../src/index.ts";
import { codexLaunches, runCodexTest } from "../codex-test-end.ts";
import { makeProject, sandboxedCodexHome } from "../scratch.ts";
import { waitFor } from "../wait-for.ts";

const dummyKey = "azk-elwood-fake-0123456789abcdef0123";

/** Navigate a signed-out profile-key session to the key field and stop before saving it. */
export async function verifySignedOutCodexKeyPage(): Promise<void> {
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(
    project,
    'check_for_update_on_startup = false\ncli_auth_credentials_store = "file"\n',
    { login: false },
  );
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    writeFileSync(join(sandbox.home, ".zshrc"), `export OPENAI_API_KEY='${dummyKey}'\n`, {
      mode: 0o600,
    });
    const restoreProfile = setEnv("ZDOTDIR", sandbox.home);
    const restoreKey = setEnv("OPENAI_API_KEY", undefined);
    try {
      const active = await launches.track(
        startCodex({
          cwd: project.cwd,
          stateDir: project.stateDir,
          initialSize: { cols: 40, rows: 40 },
        }),
      );
      session = active;
      const screen = () => active.terminal.snapshot().text;
      await waitFor(() => screen().includes("Sign in with ChatGPT"), "signed-out welcome", 20_000);
      await active.sendKeys("3");
      // Enter on the key field would save it. Send Enter only on the highlighted menu choice.
      await waitFor(
        () => /^\s*>\s*1\. Use an OpenAI API key\s*$/m.test(screen()),
        "API key menu choice",
        5_000,
      );
      await active.sendKeys("\r");
      await waitFor(
        () => screen().includes(`│${dummyKey}`),
        "whole dummy value in the key field",
        5_000,
      );
    } finally {
      restoreKey();
      restoreProfile();
    }
  });
}

function setEnv(name: string, value: string | undefined): () => void {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  return () => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  };
}
