# Changelog

## 0.3.2

- **Open Forms Beside Notebook** opens a draggable editor tab, so the notebook, Forms, and Chat can stay visible together.

## 0.3.1

- The editable showcase opens automatically on first run when **Open Walkthroughs on Install** is enabled.
  Reopen it from the Getting Started walkthrough or **Colab Forms: See Demo** in the Command Palette.
- Colab Forms now opens in the Secondary Side Bar alongside Chat. This release requires VS Code 1.106 or later.

## 0.3.0

### Added
- **Live run timer**: while a cell runs, its card counts up (`[7] ⟳ 12.4 s`) with a progress line, its jump chip
  pulses, and the Outline shows a spinner. The final time replaces it when the run ends.
- **LaTeX in `# @markdown`** using `$$…$$`, `$…$`, `\(…\)` and `\[…\]`, rendered with KaTeX as MathML.
  "costs $5 and $10" stays plain text.
- **Double-click a parameter name** in the panel to jump to it in the code (shows hidden code, selects the name,
  flashes the line). Clicking a parameter in the Outline does the same.
- **Double-click a card title** to show or hide that cell's code.
- **Smarter filter**, now behind a search button (or `/`): every word must match a title, name, value or kind
  (`slider`, `color`, `file`, `auto`, `hidden`, `warning`…), matches are highlighted with a count, Enter jumps
  to the first match, Esc clears and closes.
- Cells with only a `# @title` show as a slim **code only** title bar, like Colab.

### Changed
- The **eye** shows the current state everywhere (open eye = code visible, crossed eye = code hidden); the separate
  "hidden" badge and the code button are gone.
- Clicking or typing in a hidden cell's code (unfolded with VS Code's own controls) updates the eye.
- Insert Form Field and the `@title` snippets no longer write `display-mode: "form"`: hiding code is saved as cell
  metadata, exactly like Colab's *Hide code* button. `display-mode` is still understood.
- Jump chips: thin hover-only scrollbar, soft edges, mouse-wheel scrolling; chips of filtered-out forms dim.
- The Outline view starts collapsed under the panel.
- A markdown heading used as a card's title is no longer repeated in the card.
- Impossible dates show as text, and a dropdown value that isn't an option stays visible ("(not an option)").

## 0.2.0

New name and logo: **Colab-Style Forms**.

### Added
- **Forms panel redesign**: colored cards, sticky header with a filter box (`/`), jump chips for every form,
  toggle switches, sliders with a linked number box and min/max scale, color pickers, file and folder browse buttons,
  date pickers, dropdowns with free input, last run status (`[3] ✓ 1.2 s`), and folding.
- **Navigation**: the panel follows the selected cell; clicking a card selects its cell. New **Outline** view
  (form cells → parameters) that follows the selection, plus form titles in breadcrumbs and the built-in Outline.
- **Run and visibility for the whole notebook**: Run All Form Cells, Run All Cells, Hide / Show Code in All Form Cells,
  available from the notebook toolbar ("Forms" menu), the panel and the outline.
- **Colab-like inline form**: when a cell's code is hidden, its parameters appear as clickable chips under the cell.
- **Insert Form Field…** wizard (like Colab's "Add a form field") and snippets (`@param-slider`, `@title`, …).
- **Diagnostics and hovers**: squiggles for broken annotations and out-of-range values; hovers explain each line.
- **Validation**: numbers, integers, slider range and step, real calendar dates, dropdown options.
- **Settings** for title size, font size, density, layout, card colors and accent color.

### Changed
- Clearer error messages, e.g. `Invalid @param options: Missing value for "min"` instead of a column number.
- Consecutive `# @markdown` lines render as one block with lists, quotes, rules and links.

## 0.0.1

- Prototype: `# @param` parsing, CodeLens editing, cell status bar, form panel, `cellView: "form"`.
