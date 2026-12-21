---
"craig-cli": patch
---

Preserve large pastes in Ghostty and xterm sessions by waiting for terminal request acknowledgements before sending subsequent requests. This prevents a burst of pasted characters from exceeding the control service's request limit and disconnecting the terminal.

Keep UTF-8 characters intact across input reads so pasting Unicode text cannot stall the outer terminal key parser.

Preserve emoji and other supplementary Unicode characters in xterm terminal input.
