# Short-pane picker captures

Claude Code 2.1.345 produced these screens on macOS on December 11, 2026. Each session used a private Claude config directory and a 100-column terminal. The original list and set sequence completed with experimental Code Mode off and on. The fixture uses the Code Mode off recording.

Each walk in `short-pane-walks.json` records one session operation, its terminal height, and the keys Elwood wrote. The index after a key identifies the picker screen visible before the next key. A null index means there was no picker frame to replay. The recording retains each dialog’s vertical position, replacing preceding terminal history with empty lines and removing trailing cell padding. Identical frames share an index.

At 100×10, the custom model’s selected row and the effort control remain visible but the hint row is clipped. `short-pane-cut-10.txt` records that picker. `short-pane-closed-10.txt` contains the composer and footer after the cleanup Escape. The next message produced a UserPromptSubmit hook in both Code Mode settings.
