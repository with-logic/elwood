/** Install and verify real CLI releases in a disposable prefix for the PRD §12 canary. */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, createWriteStream, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);
const releases = "https://downloads.claude.ai/claude-code-releases";
const triple = /^\d+\.\d+\.\d+$/u;

// Leave curl time to report its own timeout before the install command deadline.
const CURL_TIMEOUT_SECONDS = 150;
const INSTALL_COMMAND_TIMEOUT_MS = 180_000;
const VERSION_CHECK_TIMEOUT_MS = 60_000;
const VERSION_LIMIT_BYTES = 128;
const MANIFEST_LIMIT_BYTES = 256 * 1024;
// Published native binaries currently occupy about 300 MiB.
const BINARY_LIMIT_BYTES = 512 * 1024 * 1024;

function releaseArgs(url, byteLimit) {
  return [
    "-q",
    "--proto",
    "=https",
    "--proto-redir",
    "=https",
    "--fail",
    "--silent",
    "--location",
    "--max-time",
    String(CURL_TIMEOUT_SECONDS),
    "--max-filesize",
    String(byteLimit),
    url,
  ];
}

function platformKey() {
  const { platform, arch } = process;
  if (!(["darwin", "linux"].includes(platform) && ["arm64", "x64"].includes(arch)))
    throw new CanaryInstallError("unsupported CLI platform");
  const musl = platform === "linux" && !process.report.getReport().header.glibcVersionRuntime;
  return `${platform}-${arch}${musl ? "-musl" : ""}`;
}

async function downloadBinary(url, path, size, checksum, options) {
  const child = spawn("curl", releaseArgs(url, size), {
    ...options,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error("Claude download failed.")),
    );
  });
  const hash = createHash("sha256");
  let bytes = 0;
  const write = pipeline(
    child.stdout,
    async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.length;
        // Older curl releases enforce --max-filesize only for responses with a known length.
        if (bytes > size) throw new Error("Claude download exceeded the manifest size.");
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(path, { flags: "wx", mode: 0o600 }),
  );
  try {
    await Promise.all([exit, write]);
    if (bytes !== size || hash.digest("hex") !== checksum)
      throw new Error("Claude release size or checksum mismatch.");
    chmodSync(path, 0o700);
  } catch (error) {
    child.kill();
    await Promise.allSettled([exit, write]);
    rmSync(path, { force: true });
    throw error;
  }
}

// Only these operation labels cross the coordinator's output boundary. Subprocess errors
// can include their command, environment and output, so keep the original error private.
export class CanaryInstallError extends Error {}

async function installStep(label, operation) {
  try {
    return await operation();
  } catch {
    throw new CanaryInstallError(label);
  }
}

async function installClaude(dir, options, requested) {
  const fetchReleaseText = async (url, byteLimit) => {
    const { stdout } = await execute("curl", releaseArgs(url, byteLimit), {
      ...options,
      maxBuffer: byteLimit,
    });
    return stdout;
  };
  const version =
    requested ??
    (
      await installStep("Claude latest release lookup", () =>
        fetchReleaseText(`${releases}/latest`, VERSION_LIMIT_BYTES),
      )
    ).trim();
  if (!triple.test(version)) throw new CanaryInstallError("invalid Claude release version");
  const manifest = await installStep("Claude release manifest", async () =>
    JSON.parse(
      await fetchReleaseText(`${releases}/${version}/manifest.json`, MANIFEST_LIMIT_BYTES),
    ),
  );
  const platform = platformKey();
  const { checksum, size } = manifest?.platforms?.[platform] ?? {};
  if (
    manifest?.version !== version ||
    typeof checksum !== "string" ||
    !/^[a-f0-9]{64}$/u.test(checksum) ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > BINARY_LIMIT_BYTES
  )
    throw new CanaryInstallError("invalid Claude release manifest");
  const binary = join(dir, "claude");
  await installStep("Claude binary download or checksum", () =>
    downloadBinary(`${releases}/${version}/${platform}/claude`, binary, size, checksum, options),
  );
  return { binary, expected: version };
}

async function installCodex(dir, options, requested) {
  await installStep("Codex npm installation", () =>
    execute(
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
    ),
  );
  return { binary: join(dir, "node_modules", ".bin", "codex"), expected: requested };
}

/** Return the verified executable and its numeric version for the worker and its log. */
export async function install(agent, root) {
  if (agent !== "claude" && agent !== "codex") throw new CanaryInstallError("unsupported adapter");
  const dir = join(root, agent);
  mkdirSync(dir, { mode: 0o700 });
  const env = {
    HOME: dir,
    PATH: process.env.PATH,
    DISABLE_AUTOUPDATER: "1",
    CODEX_HOME: join(dir, "codex-home"),
    CLAUDE_CONFIG_DIR: join(dir, "claude-config"),
  };
  const options = { cwd: dir, env, timeout: INSTALL_COMMAND_TIMEOUT_MS };
  const requested = process.env[`ELWOOD_CANARY_${agent.toUpperCase()}_VERSION`];
  if (requested !== undefined && !triple.test(requested))
    throw new CanaryInstallError("invalid requested version");
  const { binary, expected } =
    agent === "claude"
      ? await installClaude(dir, options, requested)
      : await installCodex(dir, options, requested);
  const { stdout } = await installStep("CLI version probe", () =>
    execute(binary, ["--version"], {
      ...options,
      timeout: VERSION_CHECK_TIMEOUT_MS,
    }),
  );
  const matched =
    agent === "claude"
      ? /^(\d+\.\d+\.\d+)(?: \(Claude Code\))?$/u
      : /^(?:codex-cli )?(\d+\.\d+\.\d+)$/u;
  const version = matched.exec(stdout.trim())?.[1];
  if (!version || (expected && expected !== version))
    throw new CanaryInstallError("CLI version mismatch");
  return { binary, version };
}
