/** Install and verify real CLI releases in a disposable prefix for the PRD §12 canary. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, createReadStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const releases = "https://downloads.claude.ai/claude-code-releases";
const triple = /^\d+\.\d+\.\d+$/u;

function platformKey() {
  const { platform, arch } = process;
  if (!(["darwin", "linux"].includes(platform) && ["arm64", "x64"].includes(arch)))
    throw new Error("Unsupported CLI platform.");
  const musl = platform === "linux" && !process.report.getReport().header.glibcVersionRuntime;
  return `${platform}-${arch}${musl ? "-musl" : ""}`;
}

async function installClaude(dir, options, requested) {
  const curl = (...args) =>
    execute(
      "curl",
      [
        "-q",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--fail",
        "--silent",
        "--location",
        "--max-time",
        "150",
        ...args,
      ],
      options,
    );
  const version = requested ?? (await curl(`${releases}/latest`)).stdout.trim();
  if (!triple.test(version)) throw new Error("Invalid Claude release version.");
  const manifest = JSON.parse((await curl(`${releases}/${version}/manifest.json`)).stdout);
  const platform = platformKey();
  const checksum = manifest.platforms?.[platform]?.checksum;
  if (
    manifest.version !== version ||
    typeof checksum !== "string" ||
    !/^[a-f0-9]{64}$/u.test(checksum)
  )
    throw new Error("Invalid Claude release manifest.");
  const binary = join(dir, "claude");
  await curl("--output", binary, `${releases}/${version}/${platform}/claude`);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(binary)) hash.update(chunk);
  if (hash.digest("hex") !== checksum) throw new Error("Claude release checksum mismatch.");
  chmodSync(binary, 0o700);
  return { binary, expected: version };
}

async function installCodex(dir, options, requested) {
  await execute(
    "npm",
    [
      "install",
      "--prefix",
      dir,
      "--registry=https://registry.npmjs.org",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      "--no-save",
      `@openai/codex@${requested ?? "latest"}`,
    ],
    options,
  );
  return { binary: join(dir, "node_modules", ".bin", "codex"), expected: requested };
}

/** Only verified numeric versions may leave the child process in logs or Actions outputs. */
export async function install(agent, root) {
  const dir = join(root, agent);
  mkdirSync(dir, { mode: 0o700 });
  const env = {
    HOME: dir,
    PATH: process.env.PATH,
    DISABLE_AUTOUPDATER: "1",
    CODEX_HOME: join(dir, "codex-home"),
    CLAUDE_CONFIG_DIR: join(dir, "claude-config"),
  };
  const options = { cwd: dir, env, timeout: 180_000 };
  const requested = process.env[`ELWOOD_CANARY_${agent.toUpperCase()}_VERSION`];
  if (requested !== undefined && !triple.test(requested))
    throw new Error("Invalid requested version.");
  const { binary, expected } =
    agent === "claude"
      ? await installClaude(dir, options, requested)
      : await installCodex(dir, options, requested);
  const { stdout } = await execute(binary, ["--version"], { ...options, timeout: 60_000 });
  const matched =
    agent === "claude"
      ? /^(\d+\.\d+\.\d+)(?: \(Claude Code\))?$/u
      : /^(?:codex-cli )?(\d+\.\d+\.\d+)$/u;
  const version = matched.exec(stdout.trim())?.[1];
  if (!version || (expected && expected !== version)) throw new Error("CLI version mismatch.");
  return { binary, version };
}
