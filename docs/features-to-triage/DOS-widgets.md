# DOS-widgets — Live Activities and widgets

**Surface:** ios | macos
**Pipeline:** native / device-gated
**Priority:** P1
**Source:** owner ask

## What

The run state, outside the app.

**iPhone**
- **Live Activity** for a run in flight: elapsed time, member states, and the
  pulsing dot, on the Lock Screen and in the Dynamic Island (compact, minimal and
  expanded presentations). Already drawn in
  `design/mocks/html/dossier-ios-mock.html`.
- **Home Screen and Lock Screen widgets** in the small, medium and accessory
  families: what is running, the tightest budget's position, and the most recent
  report's title and one-line summary.
- **Control Center control** (iOS 18+) to start a research run from anywhere.
- **StandBy** presentation for a run in flight, since a 4–60 minute job is
  exactly the thing you leave a phone propped up watching.

**Mac**
- **Notification Centre and Desktop widgets** in the same families, sharing the
  iOS timeline code.
- The **menu bar icon itself** is the Mac's Live Activity equivalent: it breathes
  slowly while a run is live and is the only animated thing in the product
  (DESIGN.md §5). The popover is the expanded presentation.

## Why

A run lasts 4–60 minutes. The whole point of dispatching one is that you stop
watching it, which makes the app the wrong place for its status — the user is by
definition somewhere else. A Live Activity and a widget are how a long job
reports without being opened, and they are the surfaces that make the product
feel present on a phone rather than being one more app to remember.

The budget position belongs here for the same reason: a warning that arrives only
inside the app arrives after the money is gone.

## Acceptance sketch

- A Live Activity starts when a run starts and ends when it settles — including
  when it fails, stalls, or is refused for budget. A stuck-forever Live Activity
  is the failure mode to design against.
- The Dynamic Island compact presentation is legible at its real size and shows
  elapsed time, not a percentage (DESIGN.md §5).
- Widgets render correctly in light, dark, and tinted rendering modes, and the
  accessory family works on the Lock Screen.
- A widget with no runs and no reports shows a useful empty state, not a blank.
- Widget timeline refreshes stay inside the system budget, and the widget states
  when its data is stale rather than showing a stale number as current.
- Mac and iPhone widgets are driven by shared timeline code, not two
  implementations that drift.
- Tapping any surface deep-links to the right screen — the run, the budget, or
  the report.

## Open questions

- Whether the Live Activity is driven by push (ActivityKit remote updates, needed
  when the run is executing on another Mac or in the cloud) or by local updates
  only. Remote is almost certainly required, since the common case is a run
  dispatched *from* the phone to something else.
- Whether a budget-warning widget is its own family or a mode of the run widget.
- How much of the run's terminal output, if any, belongs in a widget — the dark
  terminal block is the app's one dark object and probably does not travel.
