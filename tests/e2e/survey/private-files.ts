/**
 * Where the signal survey writes files (C-E2E-56, PRD §12), so a planted link or a shared folder
 * cannot redirect them:
 * - Raw recordings and screens hold session content. Their root is resolved through any
 *   symlinks (from its deepest existing folder when it does not exist yet) and refused inside the
 *   repository, before it is created and again before each write. Every folder above it must be
 *   owned by this user or root and writable by no one else unless sticky (as `/tmp` is), so no
 *   other user can swap it between the checks and the write. Each target gets one directory that
 *   must be a real directory this user owns, set to 0700.
 * - Fixtures go under their own root; each folder created under it must be a real directory
 *   this user owns, inside that root.
 * Every file is opened without following a symlink and without blocking (a FIFO would hang the
 * run), checked to be a regular file this user owns with a single link (a hard link would write
 * elsewhere), set to its mode, and only then truncated and written in full. Every path component
 * written comes from a validated target.
 */

import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathWithin } from "../../helpers/path-containment.ts";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
/** One path component: no separator, and not `.` or `..`. */
export const pathComponent = /^[A-Za-z0-9][\w.+-]{0,99}$/;
const ownUser = () => process.getuid?.();
const sticky = 0o1000;
const othersWrite = 0o022;

/** Throws unless `name` is a single safe path component. */
export function assertComponent(name: string, what: string): void {
  if (!pathComponent.test(name)) throw new Error(`The survey ${what} is not one plain file name.`);
}

/** `path` resolved through symlinks, from its deepest existing folder when it does not exist. */
function canonical(path: string): string {
  const absolute = resolve(path);
  let existing = absolute;
  while (!existsSync(existing)) existing = dirname(existing);
  return join(realpathSync(existing), relative(existing, absolute));
}

/** Throws unless `path`, resolved through symlinks, is outside the repository. */
function assertOutsideRepository(path: string, what: string): void {
  if (pathWithin(realpathSync(repositoryRoot), canonical(path)))
    throw new Error(`${what} must be outside the repository: it holds session content.`);
}

/** Throws when another user could rename or replace a folder above `path`. */
function assertSafeAncestors(path: string, what: string): void {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const stat = statSync(dir);
    const owner = stat.uid === 0 || stat.uid === ownUser();
    if (!owner || ((stat.mode & othersWrite) !== 0 && (stat.mode & sticky) === 0))
      throw new Error(`${what} is under a folder another user can change.`);
    if (dirname(dir) === dir) return;
  }
}

/** Throws unless `path` is a directory, not a symlink, owned by this user. */
function assertOwnDirectory(path: string, what: string): void {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== ownUser())
    throw new Error(`${what} holds an entry that is not a directory this user owns.`);
}

/**
 * The private directory `<root>/<subdir>` under the root `variable` names, created if missing, or
 * undefined when the variable is unset.
 */
export function privateDir(variable: string, subdir: string): string | undefined {
  const root = process.env[variable];
  if (root === undefined || root === "") return undefined;
  assertComponent(subdir, "target");
  assertOutsideRepository(root, variable);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const realRoot = realpathSync(root);
  assertOutsideRepository(realRoot, variable);
  assertSafeAncestors(realRoot, variable);
  const dir = join(realRoot, subdir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertOwnDirectory(dir, variable);
  chmodSync(dir, 0o700);
  return dir;
}

/** `<root>/<parts…>`, each part created if missing and checked to be this user's own directory. */
export function ownDirectoryUnder(root: string, parts: readonly string[]): string {
  mkdirSync(root, { recursive: true });
  const realRoot = realpathSync(root);
  let dir = realRoot;
  for (const part of parts) {
    assertComponent(part, "target");
    dir = join(dir, part);
    mkdirSync(dir, { recursive: true });
    assertOwnDirectory(dir, "The fixture root");
  }
  return dir;
}

/** Writes all of `text` to an open file, failing if the file stops taking bytes. */
function writeAll(fd: number, text: string): void {
  const bytes = Buffer.from(text);
  for (let written = 0; written < bytes.length; ) {
    const wrote = writeSync(fd, bytes, written, bytes.length - written);
    if (wrote <= 0) throw new Error("The survey output file stopped taking bytes.");
    written += wrote;
  }
}

/** Writes `text` to `<dir>/<name>` with `mode`, never through a link, a FIFO or another's file. */
export function writeOwnFile(dir: string, name: string, text: string, mode: number): void {
  assertComponent(name, "file name");
  const flags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(join(dir, name), flags, mode);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== ownUser() || stat.nlink !== 1)
      throw new Error(
        "The survey output file is not a regular, singly linked file this user owns.",
      );
    fchmodSync(fd, mode);
    ftruncateSync(fd, 0);
    writeAll(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** Writes session content owner-only into a `privateDir`, checking its root again first. */
export function writePrivateFile(dir: string, name: string, text: string): void {
  assertOutsideRepository(dir, "Survey output");
  assertOwnDirectory(dir, "Survey output");
  writeOwnFile(dir, name, text, 0o600);
}
