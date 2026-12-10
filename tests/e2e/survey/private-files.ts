/**
 * Owner-only output for the signal survey's raw recordings and screens (C-E2E-56, PRD §12), which
 * hold session content. The root a variable names is resolved through any symlinks, from its
 * deepest existing folder when it does not exist yet, and refused inside the repository both
 * before it is created and after. Under it, each target gets one directory that
 * must be a real directory (not a symlink) the user owns, set to mode 0700. Files are opened
 * without following a symlink, checked to be regular files the user owns, set to 0600 and only
 * then truncated and written. Every path component written comes from a validated target.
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
  writeSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
/** One path component: no separator, and not `.` or `..`. */
export const pathComponent = /^[A-Za-z0-9][\w.+-]{0,99}$/;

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
function assertOutsideRepository(path: string, variable: string): void {
  const fromRepository = relative(realpathSync(repositoryRoot), canonical(path));
  const outside =
    fromRepository === ".." || fromRepository.startsWith(`..${sep}`) || isAbsolute(fromRepository);
  if (!outside)
    throw new Error(`${variable} must be outside the repository: it holds session content.`);
}

/** Throws unless `path` is a directory, not a symlink, owned by this user. */
function assertOwnDirectory(path: string, variable: string): void {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.())
    throw new Error(`${variable} holds an entry that is not a directory this user owns.`);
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
  assertOutsideRepository(root, variable);
  const dir = join(realpathSync(root), subdir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertOwnDirectory(dir, variable);
  chmodSync(dir, 0o700);
  return dir;
}

/** Writes `text` to `<dir>/<name>` owner-only, never through a symlink or into another's file. */
export function writePrivateFile(dir: string, name: string, text: string): void {
  assertComponent(name, "file name");
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW;
  const fd = openSync(join(dir, name), flags, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.())
      throw new Error("The survey output file is not a regular file this user owns.");
    fchmodSync(fd, 0o600);
    ftruncateSync(fd, 0);
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}
