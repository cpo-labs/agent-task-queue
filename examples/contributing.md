---
title: Write a CONTRIBUTING.md
priority: 6
acceptance:
  - CONTRIBUTING.md has a section on setup and a section on tests
  - Every command in it exists in this project, or is marked as a placeholder
verify:
  - grep -q '^## Setup' CONTRIBUTING.md
  - grep -q '^## Tests' CONTRIBUTING.md
---

New contributors ask the same two questions: how to set up the project and how
to run the tests. Answer both in `CONTRIBUTING.md`, in less than a page.
