/** Assemble consumer-facing notes in the release PR, before its commit is tagged or packed. */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const file = "CHANGELOG.md";
const dir = "changelog.d";
const receipt = join(dir, ".tmp-elwood-release-in-progress.json");
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
if (
  typeof version !== "string" ||
  !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.+-]+)?$/u.test(version)
)
  throw new Error("Expected a release version in package.json.");
const changelog = readFileSync(file, "utf8");
const headings = [...changelog.matchAll(/^## \[([^\]\r\n]+)\](?: - (\d{4}-\d{2}-\d{2}))?$/gmu)];
const [unreleased, latest] = headings;
if (unreleased?.[1] !== "Unreleased") throw new Error("Missing Unreleased section.");
const start = unreleased.index + unreleased[0].length;
const end = latest?.index ?? changelog.length;
const legacy = changelog.slice(start, end).trim();
const prepared = latest?.[1] === version && Boolean(latest[2]) && !legacy;

function fragmentFiles() {
  return readdirSync(dir, { withFileTypes: true })
    .filter(({ name }) => name !== "README.md" && name.endsWith(".md"))
    .map((entry) => {
      if (!entry.isFile()) throw new Error(`Expected a regular fragment file: ${entry.name}`);
      return join(dir, entry.name);
    })
    .sort();
}

function readNote(path) {
  const raw = readFileSync(path, "utf8");
  const bullet = raw.trimEnd();
  const [first, ...continuation] = bullet.split(/\r?\n/u);
  if (
    !/^- \S/u.test(first) ||
    continuation.some((line) => !/^ {2,}\S/u.test(line) || /^\s*(?:[-+*]|\d+[.)])\s/u.test(line))
  )
    throw new Error(`Expected one Markdown bullet in ${path} with indented continuation lines.`);
  return { path, bullet, hash: digest(raw) };
}

function replace(path, text) {
  const temp = join(dirname(path), `.tmp-elwood-${randomUUID()}`);
  try {
    writeFileSync(temp, text, { flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

const digest = (text) => createHash("sha256").update(text).digest("hex");

// If interrupted after replacing the changelog, remove only the files recorded in
// that write. Fresh files, including identical notes under new names, stay pending.
function finishCleanup(consumed) {
  for (const path of fragmentFiles()) {
    if (!Object.hasOwn(consumed, path)) continue;
    if (digest(readFileSync(path)) !== consumed[path])
      throw new Error(`Fragment changed during release preparation: ${path}`);
    rmSync(path);
  }
  rmSync(receipt);
}

function prepare() {
  if (existsSync(receipt)) {
    const pending = JSON.parse(readFileSync(receipt, "utf8"));
    const current = digest(changelog);
    if (pending.after === current) finishCleanup(pending.consumed);
    else if (pending.before !== current)
      throw new Error(
        "Changelog changed during release preparation. Restore the release inputs and retry.",
      );
  }
  const files = fragmentFiles();
  if (prepared && !files.length) return;
  if (headings.some((heading) => heading[1] === version))
    throw new Error(
      `Version ${version} already has a section. Reassemble the release PR from the current main changelog and fragments.`,
    );
  const date = new Date().toISOString().slice(0, 10);
  const notes = files.map(readNote);
  const body = [legacy, ...notes.map((note) => note.bullet)].filter(Boolean).join("\n\n");
  const sections = [changelog.slice(0, start), `## [${version}] - ${date}`, body];
  const output = `${sections.filter(Boolean).join("\n\n")}${latest ? "\n\n" : "\n"}${changelog.slice(end)}`;
  const consumed = Object.fromEntries(notes.map((note) => [note.path, note.hash]));
  replace(receipt, JSON.stringify({ before: digest(changelog), after: digest(output), consumed }));
  replace(file, output);
  finishCleanup(consumed);
}

const args = process.argv.slice(2);
if (args.length === 0) prepare();
else if (args.length === 1 && args[0] === "--check") {
  if (!prepared || fragmentFiles().length || existsSync(receipt))
    throw new Error(`Run npm run changelog:release for ${version} and commit the assembled notes.`);
} else throw new Error("Usage: node scripts/release-changelog.mjs [--check]");
