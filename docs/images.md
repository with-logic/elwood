# Attaching images

Purpose: how to attach image content to a turn, what is validated, and how
each adapter ingests it.

`send`, `stream`, `sendPrompt`, `sendMessage`, and `sendGuidance` accept an
optional `images` list so a submission can carry image content alongside its
text, the equivalent of pasting or dragging an image into the CLI. It is an
attached-content model, not interleaving: images have no position within the
text, but the list is ordered (array order sets chip order). Elwood attaches
them as part of the same queued turn, before the text is submitted. The CLI
exposes the same thing as a repeatable `--image <path>` flag.

```ts
await session.sendMessage("What's wrong with this screenshot?", {
  images: [
    { path: "/abs/path/to/shot.png" },  // an existing image file
    { data: pngBytes, format: "png" },   // or in-memory bytes
  ],
});
```

## Validation and limits

`ImageInput` is exactly `{ path }` or `{ data, format }` where `format` is
`"png" | "jpeg" | "gif" | "webp"`; extra keys are rejected. Inputs are
validated before anything reaches the composer:

- At most 16 images per submission.
- At most 25 MiB per image and 50 MiB per submission, counting path inputs
  and byte inputs alike.
- At most 200 MiB of cloned image bytes held across all queued, not yet
  attached submissions in one session.

A violation rejects the call with `invalid_image`. Malformed or over-limit
input rejects synchronously, before the submission takes a queue slot. Path
readability is checked at dispatch, so a file made unreadable after the call
still rejects. A `{ data }` buffer is cloned at the call, so mutating it
afterwards does not change what is attached. Byte inputs are written to a
short-lived temp file that is removed once the submission is attached.

## Confirmation

By default each image write waits for a verified native composer. On an unfamiliar
screen Elwood warns after two minutes. By default the held send rejects with
`wait_timeout` after ten minutes. Hosts can opt into an indefinite hold and
can still send raw keys. [Sending input](api.md#sending-input)

With `sendPrompt(text, { images, inputTarget: "unchecked" })`, Elwood can paste images
onto an unfamiliar screen. It still waits for the chip count to increase in
the native composer. If the composer is unknown at paste time, all visible
prompt-line chips count toward the baseline. Old prompts can then mask
a new chip, and a hidden draft can reappear with an existing chip.

The check counts `[Image #N]` chips on the prompt row. It cannot identify
individual images, and a wrapped chip can go undetected. The first unchecked
paste may find chips in a recognized composer after a previous Enter.
If the composer visibly clears after that paste, Elwood can count from zero
unless the caller has sent raw input since Enter. Raw input after clearance
but before confirmation restores the original comparison baseline. A repaint
alone cannot reset the baseline. For later images the verified count must
exceed both the count at paste time and the number of earlier pastes in this send.

Other sends count chips on all visible prompt rows. A repaint that adds
a chip to an old prompt can be mistaken for a new attachment on those paths.
If the chip is not confirmed within
10 s, or the clipboard cannot be read or written, the call rejects with
`image_attach_failed` and no text is submitted. If you take over a `send`
or `stream` draft with raw input after the first image paste and before
Enter, Elwood stops that operation's remaining image pastes, caption and
Enter. After pending cleanup, the input error `wait_timeout` takes
precedence over an attachment error. If the session terminates
mid-attach the call rejects with `session_not_running`, like any queued
operation. An attach rejection leaves queue readiness unchanged.
A later send still needs confirmation that any staged draft was cleared.
If no fresh empty composer appears after cleanup, the later send can fail
with `wait_timeout` before it writes. A ready status alone cannot confirm cleanup.

On an unchecked chip timeout, `details.baselineSource` reports which
evidence Elwood used in the last verified comparison. The source can be
the composer (`composer`), visible markers (`visible`) or clearance
(`cleared`). The minimum for later images applies separately.
`details.maxComposerChips` gives the highest verified count during the wait.
If no count was available, the source describes the initial sample and
the maximum is `null`.

## Adapter mechanics

Each CLI ingests images through its own native path, so behavior differs.

**Claude** reads a pasted absolute image path itself. Elwood bracketed-pastes
each path (the same delivery a terminal produces on drag-and-drop), Claude
encodes the file, and an `[Image #N]` chip appears. The mechanism is
platform-neutral, but Elwood itself currently supports macOS only: both
adapters reject at startup with `unsupported_platform` elsewhere.

**Codex** ingests an interactive image only from the OS clipboard (Ctrl+V).
Elwood snapshots your clipboard once, writes each image onto the macOS
pasteboard, sends Ctrl+V, waits for the `[Image #N]` chip, and then restores
your prior clipboard. A process-wide lock serializes each uninterrupted
segment. If another screen replaces the composer between writes, Elwood
restores the original text and releases the lock while waiting. It reuses
that original snapshot on resume. Clipboard restoration is best-effort and
covers text contents.
