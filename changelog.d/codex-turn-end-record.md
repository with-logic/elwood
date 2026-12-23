- A Codex turn now ends when Codex records its end or its `Stop` hook is accepted,
  not as soon as the screen looks finished. A brief idle-looking frame while Codex is
  still working no longer reports `ready`, except where a dialog has just closed. If no end is recorded within 5 seconds, the
  screen ends the turn as before, with one new `turn_end_unrecorded` warning. A
  session whose Codex log Elwood is not reading still ends its turns from the screen
  at once.
