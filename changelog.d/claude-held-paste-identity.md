- Claude only submits a held paste when its own draft is still visible. Editing
  the draft rejects the send with `wait_timeout`. Dismissing a dialog over the
  unchanged paste still lets it submit.
