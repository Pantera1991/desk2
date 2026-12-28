# Where these skills come from

- Author: Emil Kowalski, https://emilkowal.ski
- Source: https://github.com/emilkowalski/skills
- Commit: 3ee2f065beba5b627beba0217d79d17b9c2a8423 (2026-12-27)
- License: MIT, the full text is in the LICENSE file beside this one

Desk ships these files with the app and never downloads them. Desk changed them:

- Removed the fixed first reply that names the author, and the link to the author's site at the end of each skill. `improve-animations` keeps its list of six ways, without the sentence about the author.
- Removed commands that install packages (`fix-layout-shift`, `animate-expo`). The agent names what is missing and asks the user.
- Removed advice to take curves from other sites (`emil-design-eng`, `improve-animations`) and one link to a product page (`improve-animations`).
- Removed references to skills that Desk does not ship: `pick-ui-library` (`emil-design-eng`, `gestures`) and `prototype` (`break-ui`). `gestures` asks the user before it adds a library.

To take a newer version: read every file again, repeat these changes, and update the commit above and in `accounts/skills_hub/builtin.rs`.
