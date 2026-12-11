#!/usr/bin/env node
/** Offline CLI installer fixture for the PRD §12 canary. */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: This executable fixture asserts its process boundary.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
const url = process.argv.at(-1);
const modeFile = new URL("./download-mode", import.meta.url);
const mode = existsSync(modeFile) ? readFileSync(modeFile, "utf8") : "normal";
const content = "#!/bin/sh\necho '2.0.1 (Claude Code)'\n";
const hash = createHash("sha256").update(content).digest("hex");
const sizes = {
  "invalid-size": 1024 ** 3,
  "long-body": content.length - 1,
  "short-body": content.length + 1,
};
const size = sizes[mode] ?? content.length;
const variants = ["linux", "darwin"].flatMap((os) =>
  ["arm64", "x64"].flatMap((arch) =>
    ["", "-musl"].map((suffix) => [`${os}-${arch}${suffix}`, { checksum: hash, size }]),
  ),
);
assert.ok(url.startsWith("https://downloads.claude.ai/claude-code-releases/"));
if (url.endsWith("/latest")) {
  process.stdout.write(`2.0.1${mode === "large-version" ? " ".repeat(4096) : ""}`);
} else if (url.endsWith("manifest.json")) {
  const manifest = JSON.stringify({ version: "2.0.1", platforms: Object.fromEntries(variants) });
  process.stdout.write(manifest + (mode === "large-manifest" ? " ".repeat(600_000) : ""));
} else {
  const corrupt = existsSync(new URL("./corrupt", import.meta.url));
  const body = corrupt ? "X".repeat(content.length) : content;
  process.stdout.write(body);
}
