/** Assemble consumer-facing notes in the release PR, before its commit is tagged or packed. */
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const file = "CHANGELOG.md";
const dir = "changelog.d";
const receipt = join(dir, ".tmp-elwood-release-in-progress.json");
function readRelease() {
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
  const unreleasedNotes = changelog.slice(start, end).trim();
  const matchesVersion = latest?.[1] === version;
  const hasReleaseDate = Boolean(latest?.[2]);
  const unreleasedIsEmpty = unreleasedNotes.length === 0;
  const isPrepared = matchesVersion && hasReleaseDate && unreleasedIsEmpty;
  return { version, changelog, headings, start, end, unreleasedNotes, isPrepared };
}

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
  const raw = readFileSync(path);
  let bullet;
  try {
    bullet = new TextDecoder("utf-8", { fatal: true }).decode(raw).trimEnd();
  } catch (cause) {
    throw new Error(`Invalid UTF-8 fragment: ${path}`, { cause });
  }
  const [first, ...continuation] = bullet.split(/\r?\n/u);
  if (
    !/^- \S/u.test(first) ||
    continuation.some((line) => !/^ {2,}\S/u.test(line) || /^\s*(?:[-+*]|\d+[.)])\s/u.test(line))
  )
    throw new Error(`Expected one Markdown bullet in ${path} with indented continuation lines.`);
  return { path, bullet, hash: digest(raw) };
}

function syncDirectory(path) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function replace(path, text) {
  const temp = join(dirname(path), `.tmp-elwood-${randomUUID()}`);
  try {
    writeFileSync(temp, text, { flag: "wx", flush: true });
    renameSync(temp, path);
    syncDirectory(dirname(path));
  } finally {
    rmSync(temp, { force: true });
  }
}

const digest = (text) => createHash("sha256").update(text).digest("hex");

// If interrupted after replacing the changelog, remove only the files recorded in
// that write. Fresh files, including identical notes under new names, stay pending.
function finishCleanup(consumed) {
  // A retry may have interrupted the changelog rename before its directory sync.
  syncDirectory(dirname(file));
  for (const path of fragmentFiles()) {
    if (!Object.hasOwn(consumed, path)) continue;
    if (digest(readFileSync(path)) !== consumed[path])
      throw new Error(`Fragment changed during release preparation: ${path}`);
    rmSync(path);
  }
  syncDirectory(dir);
  rmSync(receipt);
  syncDirectory(dir);
}

function prepare({ version, changelog, headings, start, end, unreleasedNotes, isPrepared }) {
  if (existsSync(receipt)) {
    const pending = JSON.parse(readFileSync(receipt, "utf8"));
    const current = digest(changelog);
    if (pending.after === current) finishCleanup(pending.consumed);
    else if (pending.before !== current)
      throw new Error(
        "Restore CHANGELOG.md and changelog.d/ from the updated origin/main as described in CONTRIBUTING.md, then rerun npm run changelog:release.",
      );
  }
  const files = fragmentFiles();
  if (isPrepared && !files.length) return;
  if (headings.some((heading) => heading[1] === version))
    throw new Error(
      `Version ${version} already has a section. Reassemble the release PR from the current main changelog and fragments.`,
    );
  const date = new Date().toISOString().slice(0, 10);
  const notes = files.map(readNote);
  const body = [unreleasedNotes, ...notes.map((note) => note.bullet)].filter(Boolean).join("\n\n");
  const sections = [changelog.slice(0, start), `## [${version}] - ${date}`, body];
  const history = changelog.slice(end);
  const output = `${sections.filter(Boolean).join("\n\n")}${history ? "\n\n" : "\n"}${history}`;
  const consumed = Object.fromEntries(notes.map((note) => [note.path, note.hash]));
  replace(receipt, JSON.stringify({ before: digest(changelog), after: digest(output), consumed }));
  replace(file, output);
  finishCleanup(consumed);
}

const args = process.argv.slice(2);
if (args.length === 0) {
  // SQLite holds an OS lock across processes and releases it even if the owner dies.
  const { DatabaseSync } = await import("node:sqlite");
  const lock = new DatabaseSync(".tmp-elwood-changelog-lock.sqlite");
  try {
    lock.exec("PRAGMA busy_timeout = 5000");
    lock.exec("BEGIN EXCLUSIVE");
    prepare(readRelease());
  } finally {
    lock.close();
  }
} else if (args.length === 1 && args[0] === "--check") {
  const { isPrepared, version } = readRelease();
  if (!isPrepared || fragmentFiles().length || existsSync(receipt))
    throw new Error(`Run npm run changelog:release for ${version} and commit the assembled notes.`);
} else throw new Error("Usage: node scripts/release-changelog.mjs [--check]");
