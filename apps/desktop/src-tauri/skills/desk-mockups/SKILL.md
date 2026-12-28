---
name: desk-mockups
description: Use before you draw a mockup ("makieta"), a wireframe or a visual proposal of a screen, and before you design a new screen or redesign an existing one, in any project. Gives the order of work, the layout and spacing references to open, and how to hand the mockup over for review. Not for fixing bugs, for code without a visible change, or for small edits of an accepted screen.
---

# Mockups of screens

## 1. The project comes first

Look in the repository for its design system, tokens, components and layout rules: a design or layout document, theme and token files, `AGENTS.md`, a similar screen that is already built. Use their values and parts. Where they answer a question, they win over everything below.

## 2. Open the references that fit

Open only those that fit the platform and the kind of screen, and read them before you draw. Take arrangement, grouping, alignment, spacing and target sizes from them. Do not copy their look, colours or brand.

- macOS or iPhone app: [Apple, Layout](https://developer.apple.com/design/human-interface-guidelines/layout)
- Android, or how to arrange a whole screen (list and detail, supporting pane, feed): [Material 3, Canonical layouts](https://m3.material.io/foundations/layout/canonical-examples/overview)
- Dense web panels and the grid of a page with navigation: [Ant Design, Layout](https://ant.design/docs/spec/layout)
- Dense forms and tables, breakpoints and sizes of touch targets: [Fluent 2, Layout](https://fluent2.microsoft.design/layout)
- What each step of a spacing scale is for: [Atlassian, Spacing](https://atlassian.design/foundations/spacing)
- A second scale to compare with, and spacing at breakpoints: [Carbon, Spacing](https://www.carbondesignsystem.com/building-blocks/foundations/spacing/overview)

The pages of Apple and Material need a browser that runs scripts. Without one, add `.md` to the address of Apple to get its text. If a page cannot be opened, say which one, do not guess what it says, and go on with the rest.

## 3. Rules to check the mockup against

- One spacing scale. If the project has none, use steps of 4 px, with 2 and 6 only inside controls. As a guide: 0-8 inside small parts, 12-24 inside cards and between groups, 32 and more for the layout of the page.
- The same relation has the same gap everywhere on the screen.
- Related things stand close together, groups stand apart. Try space first, then a line or a container.
- Shared edges: texts and controls that belong together start on one line. An indent means "belongs to the item above".
- The most important thing is near the top and the leading side. What is rarely needed is hidden until asked for.
- A supporting pane takes about a third of the width, the main content the rest.
- Touch targets are at least 44 x 44 on iOS and the web, 48 x 48 on Android.
- Look at it in a narrow and in a low window, and with larger text. Move, resize, reflow or hide parts. Nothing may be clipped or lie on something else.

## 4. Show it and wait

1. Draw real states, not only the good one: empty, long text, error, loading. Use believable content, never real personal data.
2. Save the mockup with the `save_artifact` tool of Desk as one self-contained HTML file. Without that tool, save the file in the project and say where it is.
3. Say in a few sentences what you decided, which references you used, and what is still open.
4. Do not build the screen before the mockup is accepted. After remarks, save a new version of the same artifact. A cancelled mockup is given up: do not build it, and do not draw it again unless the owner asks.
