- Claude and Codex sessions become ready when the CLI turns on bracketed
  paste and goes quiet, even if Elwood does not recognize the composer's
  footer words. A footer with a new model, effort or mode name now warns
  once with `screen_unrecognized` (`check: "startup_composer"`) instead of
  holding the session in `starting`. Dialogs, numbered option lists, boot
  screens and the Codex effort wait still hold.
