- Once a Claude turn has text or a tool call, it now ends when Claude records an
  interrupt or an API error, or when its `Stop` hook is accepted, not as soon as the
  screen looks finished. If none comes within 5 seconds, the screen ends the turn with a
  `turn_end_unrecorded` warning, which can now name Claude. An Escape before Claude has
  written anything still makes the session `ready` at once. `interrupt()` no longer
  repeats its Escape while a finished Claude screen waits.
