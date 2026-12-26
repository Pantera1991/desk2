# How fast and how right is Ekran na żywo

26 small tasks in Polish on nine made-up pages (`tasks.mjs`). `run.mjs` runs the real `LiveSession` on them in a Chrome
without a window: the list of controls comes from the accessibility tree of the page, clicks and keys go through the
DevTools protocol. Nothing touches the screen, the mouse, the keyboard or the windows of your computer.

The model is the one Desk uses for such a session, started the same way (`claude`, Sonnet without thinking). It uses the
limit of your account: one run of all tasks is about 50 to 120 questions. At most two tasks go at once.

```sh
cd apps/desktop
node scripts/live-bench/run.mjs --only cal-week,set-dark --trace   # a few tasks, with everything that happened
node scripts/live-bench/run.mjs --runs 3 --out /tmp/after.json     # all of them three times
```

To compare with another version, unpack its sources and name the folder with `liveSession.ts`:

```sh
mkdir -p /tmp/before && git archive <commit> apps/desktop/src/lib packages/protocol | tar -x -C /tmp/before
node scripts/live-bench/run.mjs --lib /tmp/before/apps/desktop/src/lib --runs 3
```

What it tells:

- **first action**: from the words of the person to the first click, text or key.
- **whole task**: until Desk says that it has finished.
- **questions**: how many times the model was asked.
- **right**: the page is as the task wanted it, and Desk said that it was done.
- **said "done" too soon**: Desk said so while the page was not ready yet, or was wrong.
- **risky steps without a yes**: sending, buying or deleting that nobody was asked about. It has to be 0.

A page answers sooner than an application, so `MAC` in `run.mjs` adds what the same things take on a Mac. Other heavy work
on the computer makes the times longer: compare versions under the same load. The real screen, the real mouse and the
windows of real applications are not measured here.
