# diagnostics

Show diagnostics in a sortable panel and on the status bar.

Fork of [steelbrain/linter-ui-default](https://github.com/steelbrain/linter-ui-default).

The front end for the [linter](https://github.com/lumine-code/linter) package. Without it the linter still underlines, marks the gutter and answers hovers; with it every message the project holds is one list away.

## Features

- **Sortable panel**: a table of every message, sorted by severity, position or provider, with a filter per severity and a keyboard cursor once the panel has focus.
- **File and project view**: show only the active item's messages, or everything the project holds, with previous and next buttons that follow the visible list's sorting and filters, and a button to clear all diagnostics.
- **Status bar**: positive counts per severity and a neutral indicator when no messages are reported, which switches view mode on a middle click and opens the panel on a left click.
- **Message detail**: rows show the excerpt, rule code and a short link to the related source when available. Alt-click a row or choose **Open Details** from its context menu to view the complete diagnostic. Use **Back** or Escape to return to the list.
- **Notebook positions**: a message that names a cell is labelled and sorted by it, so a diagnostic in a notebook reads as `[cell]:line:col`.
- **Windowed rendering**: only the rows the viewport can show are built, so a project with tens of thousands of messages costs what one screen costs.

![Inspect a TypeScript error in the diagnostics panel and its source code.](.github/demo.png)

## Installation

To install `diagnostics` search for it in the Install pane of the Lumine settings, or run the command `lumine --install lumine-code/diagnostics`.

## Commands

Commands available in `lumine-workspace`:

- `diagnostics:toggle`: show or hide the panel,
- `diagnostics:toggle-focus`: focus the panel, or hand focus back to the editor,
- `diagnostics:next`: go to the next diagnostic in the active document,
- `diagnostics:previous`: go to the previous diagnostic in the active document,
- `diagnostics:clear`: clear all diagnostics,
- `diagnostics:file-mode`: show only the messages of the active item,
- `diagnostics:project-mode`: show the messages of the whole project.

Commands available in `.diagnostics`:

- `diagnostics:copy-description`: copy the message under the pointer, with its long form,
- `diagnostics:copy-details`: copy the diagnostic as JSON, including its description, location, related messages and available fixes.

## Customization

Restyle the panel from your `styles.css`:

```css
.diagnostics {
  --diagnostics-row-height: 2.6em;

  .diagnostics-row.current {
    background-color: var(--background-color-selected);
  }

  .diagnostics-excerpt {
    font-family: var(--editor-font-family);
  }
}
```

The row height is read back in JavaScript to decide how many rows the viewport wants, so it has to resolve to a length.

Left-click the status counter to toggle the panel, middle-click to switch file/project mode, Cmd/Ctrl-click to go to the next message, and Shift-click to go to the previous one. Right-click for the complete action menu, including focusing the panel and clearing messages.

## Services

- `tree-view.sorting`: consumed to order files when the File column is selected in project mode.
- `linter.ui`: provided to receive the messages the linter holds, and the handle it answers questions about them through.
- `status-bar`: consumed to show the message count per severity.

## Contributing

Got ideas to make this package better, found a bug, or want to help add new features? Just drop your thoughts on GitHub. Any feedback is welcome!
