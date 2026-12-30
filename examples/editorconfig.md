---
title: Add an .editorconfig
acceptance:
  - .editorconfig exists in the project root and starts with root = true
  - It sets UTF-8, LF line endings and a final newline for all files
verify:
  - grep -q '^root = true' .editorconfig
  - grep -q '^insert_final_newline = true' .editorconfig
---

Editors in this project disagree about line endings. Add an `.editorconfig`
that settles it. Indentation is two spaces.
