# Changelog

## 0.6.1

- Refresh the Marketplace overview, GitHub README and Saved Runs walkthrough.
- Add a Colab-to-CPU example, model format guide and troubleshooting tips. Extension behavior is unchanged from 0.6.0.

## 0.6.0

- Check custom PyTorch code and layer structure before replacing weights, even when tensor shapes match.
- Save numeric training histories, additional progress counters and random streams. Restore random streams last.
- Retry interrupted Jupyter blocks at smaller sizes and detect expired transfers. Reuse unchanged checkpoint
  files when possible and verify SHA-256 checksums for new local and remote objects.
- Pause the panel’s Run buttons during restore. Reuse unchanged History manifests and stream large model reads.
- Improve Keras detection for custom library folders and avoid loading the same network twice inside a restored wrapper.

## 0.5.5

- Find fitted statsmodels results, such as OLS, logit and GLM.
- Refuse to restore an XGBoost model saved with a newer XGBoost version, which could load without an error and predict
  wrong values. The message says which version to install.

## 0.5.4

- A save queued while cells are running now keeps every object found, not only your previous choices.

## 0.5.3

- Find keys and folder names that come right after a line break in printed JSON before sharing.

## 0.5.2

- Find private values that continue across table rows or line breaks, in printed JSON and in triple-quoted text before sharing.
- Fewer false alarms, such as names containing `risk-`.

## 0.5.1

- Security fixes for shared runs. A zip can no longer put its own HTML in Saved Runs or choose which file is read when you
  share it again.
- Find private values in coloured error messages and tables before sharing.
- Allow only plain appearance styles in saved tables.

## 0.5.0

- **Share** a saved run as one zip. It has a results page that opens in any browser, the notebook with its outputs, and
  the saved models and data. Nothing is uploaded.
- **Load shared run** adds a run from a zip to Saved Runs, ready to restore.
- Passwords, keys and user names in folder paths are found before sharing, with an option to hide them.
- Save tables with their contents. Styled pandas tables were saved as only a label. When you share an older run, its tables
  are recovered from the notebook if it still shows the same outputs.

## 0.4.3

- Restore models saved with a different Python version, such as a Colab model on your computer. Version 0.4.2 could
  appear to restore them, then fail on `predict`. Runs saved with 0.4.2 work too, with no need to save them again.
- Name the library versions to install when a model can't load because they differ.
- Keep unrelated notebook variables out of `source.py` and use public import paths.

## 0.4.2

- Save each model with its weights and the code that defines it, then restore it in a fresh kernel without running
  the setup cells or training again. Every model zip includes `source.py`, `weights.pt` and a `RELOAD.md` guide for
  you or an AI assistant.
- Find models inside your own objects, dictionaries and lists, such as `study.final["nn"].net`. Select a whole group
  with one button.
- Save notebook classes with a `predict` method whole, including scaling values. Support LightGBM, CatBoost, native
  XGBoost boosters, PyTorch tensors and state dictionaries, and Keras models with custom layers.
- Reload models trained on a GPU on a computer without one.
- Warn when a model can only be saved as weights and code, or when discovery reaches its limits.
- Leave values that look like passwords, keys or tokens out of the readable source and reload notes.

## 0.4.1

- Interrupt a running cell from its card. The play icon becomes a red **Stop cell** button until execution ends.
- Keep **Hide code-only cards**, **Compact layout** and **Insert form field** on the toolbar in both Forms views.
- Save and restore selected objects through Jupyter when a Python kernel cannot access the project folder.
  Transfers use verified chunks with progress and cancellation. Remote restores ask before uploading files.
- Document Colab setup and the difference between interrupting a cell and using the local **Save & Stop** loop.

## 0.4.0

- Fold nested `# @markdown` sections within a cell. Search reveals matching fields and restores the folds when cleared.
- Save notebook source, parameters, plot and text outputs, plus selected Python models, training state, arrays and tables.
- Browse **Saved Runs** in its own tab. Preview outputs, open a working copy, restore selected variables or copy the manifest path.
- Queue a one-time save during execution. Copy the full list of matching manifest paths for one notebook or the project.
- Enable automatic model checkpoints per notebook. Keep the latest three automatic saves and name the ones you want to retain.
- Use the optional Python loop template for **Save & Stop** at the next epoch boundary.
- The sidebar and editor share a single toolbar with fold and code visibility toggles. Hide code-only cards from **Panel options**.
- Try saving and restoring a classifier in the updated showcase.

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
