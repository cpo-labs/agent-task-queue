---
title: Write down one date format
acceptance:
  - docs/dates.md names exactly one format and shows an example
  - It says which time zone applies
verify:
  - test -s docs/dates.md
---

Logs, exports and file names use different date formats. Pick one and
document it in `docs/dates.md`. Keep it to a few lines.

The format has to suit the people who read the exports, so ask if you cannot
tell from the project which one they need.
