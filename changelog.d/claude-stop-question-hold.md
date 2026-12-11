- Hold queued Claude input while an owning Stop decides how to finish a dismissed question. If an ordinary message already owns the composer, a competing
  `sendPrompt()` in the owning Stop callback immediately rejects with `wait_timeout`.
  The original paste stays in place, and the caller can retry after delivery.
