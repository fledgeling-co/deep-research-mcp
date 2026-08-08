# DOS-macos-shell — menu bar and window, co-equal

**Surface:** macos
**Pipeline:** native / device-gated
**Priority:** P0
**Source:** owner ask ("Equal"), design/mocks/html/dossier-macos-mock.html

## What

A Dock app with a real `NavigationSplitView` window and standard menus, **and** a
fully functional `MenuBarExtra` — not a shortcut to the window. A "keep running
when the window is closed" setting lets it behave as a pure agent. The popover
answers "what is happening right now": fleet, live runs, balances, budgets.

## Why

The owner asked for both surfaces as equals. The app must always be running to
accept remote jobs, which argues for an agent; but keys, budgets and report
reading are window work. Window-primary is the only shape that hosts proper menus
while still offering a real menu bar surface.

## Acceptance sketch

- Closing the window does not stop an in-flight run or unpair the device.
- The popover renders fleet, runs and budgets without opening the window.
- The menu bar icon is a template image and inverts on a dark menu bar.
- Reduce Transparency and Increase Contrast both drop vibrancy to flat.
- The UI cannot corrupt an in-flight run (lifeline file-contract pattern).

## Open questions

- Whether the app ships a Dock-icon-hiding option, and what that does to menus.
