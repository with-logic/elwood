/** Private files and the network sandbox for native Claude loopback tests (PRD §12). */
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { dirname, join } from "node:path";
import { homeGuardHomesKey } from "../../src/runtime/home-guard/index.ts";
import { shellQuote } from "../../src/runtime/shell.ts";

export const loopbackSandbox = "/usr/bin/sandbox-exec";

export function seedClaudeLoopbackHome(
  home: string,
  cwd: string,
  release: string,
  allowBashFixture = false,
): void {
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({
      theme: "dark",
      hasCompletedOnboarding: true,
      lastOnboardingVersion: release,
      projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    }),
    { mode: 0o600 },
  );
  if (allowBashFixture)
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ permissions: { allow: ["Bash"] } }),
      { mode: 0o600 },
    );
}

function localGatewayMarker(): string {
  // Claude selects the loopback gateway path by its audience. This marker is unsigned.
  const component = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return [
    component({ alg: "none" }),
    component({ aud: "claude-gateway" }),
    randomBytes(8).toString("hex"),
  ].join(".");
}

export async function prepareClaudeLoopbackGateway(
  gateway: Server,
  { root, home, bin, binary }: Readonly<Record<"root" | "home" | "bin" | "binary", string>>,
) {
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const address = gateway.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback TCP address");
  const jail = `(version 1) (allow default) (deny network*) (allow network-outbound (remote ip "localhost:${address.port}") (remote unix-socket (subpath ${JSON.stringify(root)})))`;
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh\nexec ${shellQuote(loopbackSandbox)} -p ${shellQuote(jail)} ${shellQuote(binary)} "$@"\n`,
    { mode: 0o700 },
  );
  const executablePath = `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`;
  const env = {
    HOME: home,
    CLAUDE_CONFIG_DIR: home,
    CLAUDE_CODE_TMPDIR: home,
    // The shared login-shell guard checks CODEX_HOME even for a Claude launch.
    CODEX_HOME: home,
    [homeGuardHomesKey]: process.env[homeGuardHomesKey],
    ZDOTDIR: home,
    PATH: executablePath,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
    ANTHROPIC_AUTH_TOKEN: localGatewayMarker(),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_MAX_RETRIES: "0",
    DISABLE_AUTOUPDATER: "1",
  };
  return { jail, env, executablePath };
}
