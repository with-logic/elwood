/**
 * Builds the per-submission image-attach task handed to the control queue. The
 * inputs are SNAPSHOTTED synchronously at the public boundary (byte buffers cloned
 * at the call, paths absolutized), so a caller who mutates its buffer after the
 * call cannot change what is attached — the clone does not wait for queue dispatch.
 * The submission is then enqueued synchronously in call order (preserving FIFO).
 * Inside the queued task, at dispatch, the async pass (path readability/size) runs,
 * then, once the session could take the attach's input, byte materialization and the
 * adapter attach — so a bad input rejects the op (never wedging the queue) and neither
 * pending nor held submissions accumulate temp-disk usage.
 * Implements PRD §5.3 (C-API-44).
 */

import { ElwoodError, elwoodError } from "../../core/errors.ts";
import { capturedImageSnapshot } from "../../core/images/capture.ts";
import type { ComposerImageChipCountReader } from "../../core/images/chip-wait.ts";
import type { QueuedImageBudget } from "../../core/images/queued-budget.ts";

export { QueuedImageBudget } from "../../core/images/queued-budget.ts";

import {
  type ImageSnapshot,
  materializeImages,
  snapshotImages,
  validateImagePaths,
} from "../../core/images/index.ts";
import type { ImageInput } from "../../core/images/types.ts";

/** An attach step run inside a queued op, before the text write. */
export type AttachTask = (signal: AbortSignal) => Promise<void>;

/** Queue callback with the submission's input guard and chip reader already bound. */
export type AttachDriver = (paths: readonly string[], signal: AbortSignal) => Promise<void>;

/** Drives an adapter's native attach for already-resolved absolute image paths. */
export type NativeAttachDriver = (
  paths: readonly string[],
  signal: AbortSignal,
  blocked: () => boolean,
  composer: ComposerImageChipCountReader | undefined,
) => Promise<void>;

/** Queues a submission through the control queue, optionally with an attach task. */
type QueueSend = (attach?: AttachTask) => Promise<void>;

/** Resolves once the session could take an attach's input, such as after a startup hold. */
export type AttachWritable = (signal: AbortSignal) => Promise<void>;

/**
 * Queues a text submission, optionally attaching `images`. With no images it is a
 * plain `send()`; the queue call happens synchronously so a later plain submission
 * cannot overtake an image submission in FIFO order. With images, the byte buffers
 * are cloned SYNCHRONOUSLY here (before the op is queued), so a caller that mutates
 * its buffer after the call cannot change what is attached. A synchronous snapshot
 * failure (bad shape, over-limit bytes) surfaces as a REJECTED promise, never a
 * synchronous throw out of the send API (C-API-44).
 */
export function enqueueSubmission(
  images: readonly ImageInput[] | undefined,
  driver: AttachDriver,
  send: QueueSend,
  budget?: QueuedImageBudget,
  writable?: AttachWritable,
): Promise<void> {
  // Fast-path ONLY a truly absent list. Any supplied value — including a non-array
  // like `""` or a zero-length array-like `{ length: 0 }` from an untyped caller —
  // must go through snapshotImages so it rejects with `invalid_image` rather than
  // slipping past validation as a no-image send (C-API-44).
  if (images === undefined) return send();
  let snapshot: ImageSnapshot;
  const captured = capturedImageSnapshot(images);
  // A facade already owns and budgets these private immutable copies.
  const reservation = captured === undefined ? budget : undefined;
  try {
    snapshot = captured ?? snapshotImages(images); // validates shape + clones bytes at the call
    reservation?.reserve(snapshot.inlineByteTotal); // reserve the clone bytes vs the session ceiling
  } catch (error) {
    return Promise.reject(error);
  }
  const bytes = snapshot.inlineByteTotal;
  if (snapshot.images.length === 0) {
    reservation?.release(bytes); // nothing to attach: give the reservation back
    return send();
  }
  // Release on EVERY settle path (attach done, reject, or the op never dispatching), so
  // the clone memory is always accounted back even when a session closes mid-queue.
  const done = send((signal) => runAttach(snapshot, driver, signal, writable));
  done.finally(() => reservation?.release(bytes)).catch(() => undefined);
  return done;
}

/**
 * Validate paths (async) → wait until writable → materialize → drive the adapter attach →
 * clean up temp files. A held attach keeps its bytes in the budgeted memory copy, not on disk.
 * Materialization watches the attach's abort signal, so an abort, as when the session
 * closes, removes the temp files at once, before `stop`, `kill`, or `teardown` resolves
 * (best-effort: the cleanup here retries a removal that failed then; §5.3, §8.4).
 */
async function runAttach(
  snapshot: ImageSnapshot,
  driver: AttachDriver,
  signal: AbortSignal,
  writable: AttachWritable | undefined,
): Promise<void> {
  const validated = await validateImagePaths(snapshot);
  await writable?.(signal);
  const materialized = await materializeImages(validated, signal);
  try {
    await driver(materialized.paths, signal);
  } catch (error) {
    if (!(error instanceof ElwoodError)) throw error;
    // Only a caller-supplied file can be checked or replaced after cleanup.
    const index = validated.findIndex(
      (image, i) => image.path === undefined && materialized.paths[i] === error.details["path"],
    );
    if (index < 0) throw error;
    const message = error.message.includes(materialized.paths[index]!)
      ? `Could not load image ${index + 1}. Check the image data and format.`
      : error.message;
    throw elwoodError(error.code, message);
  } finally {
    await materialized.cleanup().catch(() => undefined);
  }
}
