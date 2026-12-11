/** Descriptor ownership and identity checks shared by Codex rollout readers (§7A.3, C-STATE-15). */
import { type BigIntStats, closeSync, constants, fstatSync, openSync } from "node:fs";

const groupOrOtherWriteBits = 0o022n;
export type FileIdentity = Readonly<Pick<BigIntStats, "dev" | "ino">>;

export function requireOwnedRollout(stat: BigIntStats): void {
  const ownedByCurrentUser = Number(stat.uid) === process.getuid?.();
  const writableByOthers = (stat.mode & groupOrOtherWriteBits) !== 0n;
  if (!(stat.isFile() && ownedByCurrentUser) || writableByOthers) throw staleRollout();
}

export function requireRolloutIdentity(stat: BigIntStats, identity: FileIdentity): void {
  if (stat.dev !== identity.dev || stat.ino !== identity.ino) throw staleRollout();
}

type RolloutRead = number | undefined | (object & { readonly then?: never });

/** The callback borrows a verified descriptor synchronously. It closes before this call returns. */
export function withOwnedRollout<T extends RolloutRead>(
  path: string,
  use: (fd: number, stat: BigIntStats) => T,
): T {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd, { bigint: true });
    requireOwnedRollout(stat);
    return use(fd, stat);
  } finally {
    closeSync(fd);
  }
}

export function staleRollout(): Error {
  return Object.assign(new Error("The verified Codex rollout is no longer available."), {
    code: "ESTALE",
  });
}
