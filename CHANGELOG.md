# Changelog

All notable changes to this project are documented in this file.

## [0.2.0] - 2026-12-22

### Added

- Use the same color shortcuts in notes and the PDF reader. Select text to add an underline or highlight, or select an existing annotation to change its color and switch between underlining and highlighting.
- Clear PDF underlines, highlights, or both with the corresponding clear shortcuts.

### Changed

- The PDF selection popup shows a colored A for each underline color. Holding Ctrl (Cmd on macOS) shows the corresponding highlight swatches.
- Selected note text shows its text and highlight colors as they change.
- Preferences now group both shortcuts for each color in one row and provide a single reset button.

### Fixed

- PDF color shortcuts can apply annotations again. The reader now receives valid JavaScript when it creates or updates an annotation.

## [0.2.0-beta.7] - 2026-10-26

### Fixed

- Selected-annotation shortcuts now update type and color in a single `updateAnnotations` call (no conversion step, no delayed second write), fixing the "type changes but color does not" and the frozen-shortcuts state
- PDF clear actions collect every annotation of the target type under the selection or selected annotation, so overlapping layers are removed in one press

### Changed

- Settings intro reduced to one sentence covering both notes and the PDF reader

## [0.2.0-beta.6] - 2026-10-26

### Added

- PDF clear actions: `Alt+D` deletes underlines, `Ctrl+Alt+D` deletes highlights, `Ctrl+Alt+Shift+D` deletes both (on selected annotations or annotations intersecting the selection)

### Fixed

- Annotation type conversion no longer swallows the color update: conversion is done per annotation and the color update is deferred one tick
- Clear shortcuts now also work in the PDF reader

### Changed

- Settings: removed the separate "PDF reader" section; notes + PDF usage hints merged into the single intro paragraph at the top

## [0.2.0-beta.5] - 2026-10-26

### Fixed

- Applying a color shortcut to an already-annotated selection now honors the modifier: `Alt` converts the annotation to underline (then colors it), `Ctrl+Alt` converts to highlight

### Changed

- Settings help texts shortened for both notes and PDF; added a dedicated PDF behavior explanation
- AGENTS.md updated to the final feature set and the Zotero internal-API dependency list

## [0.2.0-beta.4] - 2026-10-26

### Changed

- Color shortcuts now work while the sidebar annotation input box has focus, so Tab refocusing is no longer needed (Tab handling removed)
- Selection popup: the mode indicator is merged into the first (color) row; the second row is a single gray hint line, with tighter spacing
- Settings keymap section switched to a real table with centered headers and inputs; single reset button kept

### Fixed

- Diagnostics PDF reader count now reflects currently open readers instead of a stale attachment count

## [0.2.0-beta.3] - 2026-10-25

### Added

- Selection popup redesign: the two native highlight/underline buttons are hidden and replaced by one mode indicator; hold Ctrl/Cmd to switch it to highlight mode
- Clicking a color in the selection popup applies an underline color by default, or a highlight color while Ctrl/Cmd is held
- Settings: Tab / Shift+Tab explanation for the sidebar annotation box focus problem

### Changed

- Settings keymap section is now a compact grid: one row per color, with text-color and highlight columns; only one "reset all" button remains
- PDF `Shift+Alt` note-color shortcut removed (not a native Zotero behavior)

### Removed

- Reader toolbar color swatches and their settings (misread requirement; the target was the selection popup)

## [0.2.0-beta.2] - 2026-10-25

### Added

- PDF reader: `Alt+letter` now colors underlines, `Shift+Alt+letter` colors sticky notes (when a note annotation is selected)
- PDF reader toolbar: 8 color swatches appended to the toolbar, click behavior configurable
- Settings: Tab jumps from the sidebar annotation box back to the reader (so color shortcuts work); toolbar swatches toggle; click action (`apply` vs `set-tool`)
- Diagnostics line now includes PDF reader count and last error

### Fixed

- PDF shortcuts now listen on the PDF.js view iframe as well, so keys work while focus is in the PDF body
- Selecting over an existing highlight recolors it instead of stacking a new annotation

### Notes

- Still beta: needs real-PDF verification before 0.2.0

## [0.2.0-beta.1] - 2026-10-25

### Added

- PDF reader: highlight shortcuts (`Ctrl+Alt+color`) now create a highlight for the current text selection, or recolor the selected annotation
- `diagnostics.pdfBridge` / `pdfReaders` counters for troubleshooting PDF integration

### Notes

- Keyboard listener is attached to both the reader UI window and the PDF.js view iframe (reader UI alone never sees keys while focus is in the PDF body)
- Selecting over an existing highlight recolors it instead of stacking a new annotation
- Requires user testing on real PDFs before promoting to 0.2.0
- Reader toolbar redesign (second UX scheme) still pending

## [0.1.1] - 2026-10-25

### Added

- Plugin icon shown in Zotero's add-on manager and the add-on market

### Changed

- README redesigned: banner, badges, shortcut tables, install and troubleshooting sections
- Repository description and topics for better discoverability

## [0.1.0] - 2026-10-23

### Added

- Text color shortcuts for the 8 official Zotero colors, plus restore-default
- Highlight shortcuts for the 8 official Zotero colors, plus clear-highlight and clear-all
- Selection-first behavior, with current-paragraph fallback when nothing is selected
- Toggle behavior: pressing the same color again removes it
- Custom keybinding preference pane with recorder, conflict detection and reset-to-default
- zh-CN / en-US / zh-TW localization (Fluent)
- Optional Better Notes integration: color commands registered in its Magic Key palette
- Diagnostics block in preferences (attached editors, Better Notes detection, last error)

### Engineering

- Self-written bootstrap/manifest/prefs (MIT); build via `zotero-plugin-scaffold`
- Unit tests for color normalization, keymap parsing/matching/conflicts
- Spike + E2E notes under `docs/spike/` and `docs/testing/`
