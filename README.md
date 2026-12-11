# Colab-Style Forms

<img src="media/icon.png" width="84" height="84" align="right" alt="Colab-Style Forms icon">

**Colab `# @param` forms for Jupyter notebooks in VS Code.** Edit sliders, dropdowns, switches, dates, colors
and paths. The Forms panel groups controls by cell and shows LaTeX, run timers and an outline.

```python
# @title Training config { run: "auto" }
# @markdown ### Hyperparameters  ·  step size $\eta$
learning_rate = 0.001  # @param {type:"number"}
epochs = 20  # @param {type:"slider", min:1, max:100, step:1}
optimizer = "adam"  # @param ["adam", "sgd", "rmsprop"]
use_amp = True  # @param {type:"boolean"}
```

Every control **rewrites the value in the cell source**. Your values travel with the notebook when you open
it in Colab or Jupyter, or run it with papermill.

---

![Dragging a slider updates the notebook source and plot in the wave explorer demo](images/demo.gif)

| Form panel | Smart filter | LaTeX and live timer |
|---|---|---|
| ![Form panel](images/panel.png) | ![Filter](images/filter.png) | ![LaTeX and timer](images/latex-timer.png) |

[Watch the MP4](images/demo.mp4) · [Browse the source](https://github.com/MutfoJ/colab-style-forms)

## Get started

1. In VS Code 1.106 or later, install Colab-Style Forms and the [Jupyter extension](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter).
2. The first run opens an editable showcase with a saved wave plot and the Forms panel when VS Code’s
   **Open Walkthroughs on Install** setting is enabled. To revisit it, run **Colab Forms: See Demo** from the
   Command Palette. You can also open a Python `.ipynb` in VS Code or download [the showcase notebook](samples/showcase.ipynb).
3. Open **Colab Forms** in the Secondary Side Bar or choose **Forms → Open Forms Panel** in the notebook toolbar.
4. Change a field and save the notebook. To run the example cells, select a Python kernel. The plot cells use NumPy and Matplotlib.

### Side-by-side layout

**Colab Forms** has its own tab beside Chat in the **Secondary Side Bar**, on the right in VS Code’s default
layout. This keeps the notebook, its outputs, and Explorer in view. You can show the sidebar via
**View → Appearance → Secondary Side Bar**. VS Code remembers any view moves you make.
[VS Code layout guide](https://code.visualstudio.com/docs/configure/custom-layout#_secondary-side-bar)

To edit with Chat open, choose **Forms → Open Forms Beside Notebook** from the notebook toolbar or use the split
button in the Form view. This opens a **Colab Forms** editor tab. Drag it between editor groups and resize the
divider for a half-and-half layout.

## Features

### The Forms panel
Open the **Colab Forms** tab in the Secondary Side Bar.

- One **card per form cell**, colored, foldable, with its title, an *auto-run* badge, and the run status: a
  **live timer** while the cell runs (`[3] ⟳ 12.4 s`), then the last run (`[3] ✓ 1.2 s`).
- An **eye** on every card shows whether the cell's code is visible (open eye) or hidden (crossed eye). Click it
  to switch. **Double-click a card title** does the same.
- **Double-click a parameter name** to jump to it in the code: the code is shown if it was hidden, the cursor
  lands on the name and the line flashes.
- A cell with only a `# @title` shows as a slim title bar marked **code only**, as in Colab.
- **LaTeX** in `# @markdown` text supports `$x^2$`, `$$\frac{1}{\gamma}$$`, `\(…\)` and `\[…\]` with KaTeX.
- Real controls: **sliders** with a linked number box and range scale, **switches**, **dropdowns** (with free
  input when `allow-input` is set), **number**, **date** and **text** fields, and Python **expression** fields.
- Extra helpers chosen automatically, with no new syntax:
  - a **color picker** for string values like `"#ff8800"` or names ending in `color`
  - **Browse…** buttons for names ending in `_path`, `_file` (file) or `_dir`, `_folder` (folder)
- **Two-way sync**: typing in the code updates the panel; changing the panel rewrites the code. Each change is
  one undo step.
- A **filter** behind the search button (or press `/`). Every word must match a form title, a parameter
  name, a value or a kind (`slider`, `color`, `file`, `auto`, `hidden`, `warning`…). Matches are highlighted,
  **Enter** jumps to the first one, **Esc** clears and closes.
- **Jump chips** for every form (scroll them with the mouse wheel), and fold / unfold all.
- Toolbar: **Run forms**, **Run all**, **Hide code**, **Show code**, insert field, settings.

### In the notebook
- **CodeLens** controls above each `# @param` line (click to edit) and **Run · Panel · Hide code** above the
  title.
- A bar under each form cell with its title and an eye toggle (**Hide code** / **Show code**).
- **Colab-like inline form**: when a cell's code is hidden, its parameters appear as clickable chips under it
  (`epochs: 20`, `◉ use_amp`).
- A **Forms** menu in the notebook toolbar: open the panel, run all form cells, hide or show all code, insert a field.
- **Squiggles** for broken annotations (`Missing value for "min"`) and values outside their range.
- **Hovers** that explain each `# @param` and `# @title` line.

### Navigation
- The panel **follows the selected cell**, and clicking a card selects its cell in the notebook.
- The **Outline** view (collapsed under the panel; click its header to open it) lists form cells and their
  parameters with live values and a spinner while a cell runs. Click a parameter to jump to it in the code. It
  follows the selection too.
- Form titles show in **breadcrumbs** and the built-in **Outline**, like Colab's table of contents.

### Writing forms
- **Colab Forms: Insert Form Field…** (also in the cell's right-click menu) walks you through text, number, slider,
  checkbox, date, dropdown, expression, title or markdown fields.
- **Snippets**: type `@param-slider`, `@param-dropdown`, `@title`, `@markdown`, …

---

## Syntax reference (Colab-compatible)

| Field | Syntax |
|---|---|
| Title | `# @title My form` |
| Title, runs on change | `# @title My form { run: "auto" }` |
| Markdown | `# @markdown ### Section` · `**bold**` · lists · links · `$\LaTeX$` |
| Text | `name = "Ada"  # @param {type:"string"}` |
| Text with placeholder | `tag = ""  # @param {type:"string", placeholder:"optional"}` |
| Number | `lr = 0.001  # @param {type:"number"}` |
| Integer | `seed = 42  # @param {type:"integer"}` |
| Slider | `epochs = 20  # @param {type:"slider", min:1, max:100, step:1}` |
| Checkbox | `use_amp = True  # @param {type:"boolean"}` |
| Date | `start = "2026-01-31"  # @param {type:"date"}` |
| Dropdown | `opt = "adam"  # @param ["adam", "sgd"]` |
| Dropdown + free input | `opt = "adam"  # @param ["adam", "sgd"] {allow-input: true}` |
| Dropdown of code | `fn = np.mean  # @param ["np.mean", "np.max"] {type:"raw"}` |
| Expression | `layers = [64, 32]  # @param {type:"raw"}` |

Also supported: `#@param` without a space, `obj.attr = …`, `cfg["key"] = …`, type annotations (`x: float = 1.0`),
`#` inside strings, and a missing `type` (inferred from the value). A malformed annotation never breaks anything: the
field falls back to a plain text box with a warning.

**Hidden code** is saved like Colab's *Hide code* button does it, as cell metadata `"cellView": "form"`, so it
round-trips both ways and the title line stays clean. Colab's older `{ display-mode: "form" }` title option is
still understood, but you don't need it.

---

## Settings

| Setting | Default | What it does |
|---|---|---|
| `colabForms.codeLens.mode` | `params` | `params`, `title` (only Run/Panel/Hide) or `off` |
| `colabForms.statusBar.showParams` | `whenCodeHidden` | Parameter chips under cells: `whenCodeHidden`, `always`, `never` |
| `colabForms.statusBar.maxParams` | `6` | Chips shown before "+N more" |
| `colabForms.autoCollapseFormCells` | `true` | Hide the code of form-only cells when a notebook opens |
| `colabForms.respectRunAuto` | `true` | Honour `{ run: "auto" }` |
| `colabForms.diagnostics.enabled` | `true` | Squiggles for broken annotations and invalid values |
| `colabForms.panel.followSelection` | `true` | Panel scrolls to the selected cell's form |
| `colabForms.panel.revealCellOnFocus` | `true` | Clicking a card selects its cell |
| `colabForms.panel.titleSize` | `medium` | `small`, `medium`, `large`, `x-large` |
| `colabForms.panel.fontSize` | `0` | Panel font size in px (0 = workbench size) |
| `colabForms.panel.density` | `comfortable` | `comfortable` or `compact` |
| `colabForms.panel.layout` | `auto` | `auto`, `columns` (label beside) or `stacked` (label above) |
| `colabForms.panel.cardColors` | `true` | A different accent color per card |
| `colabForms.panel.accentColor` | *(theme)* | Color of sliders and switches, e.g. `#f59e0b` |

The gear button in the panel opens these settings.

---

## FAQ

**Does it change how my notebook runs?**
No. It only edits the text of your cells (and the `cellView` metadata when you hide code). Kernels, outputs and
renderers are untouched.

**Will my notebook still work in Colab?**
Yes. The extension reads and writes exactly Colab's syntax. Color and path pickers are chosen from names and values,
not from new syntax.

**Can I keep the code visible?**
Yes. Hidden code is opt-in per cell (the eye button). Turn off `colabForms.autoCollapseFormCells` to never hide
code automatically.

**I folded a cell with VS Code's own controls. Why does the eye still say hidden?**
VS Code doesn't tell extensions when a cell is folded or unfolded with its own controls. As soon as you click or
type in the unfolded code, the eye catches up. The eye button and the bar under the cell always stay in sync.

**How is the live run timer measured?**
The panel starts counting when it receives the cell's run number from the kernel. When the run finishes,
the final duration comes from the kernel's execution summary.

**Which notebooks are supported?**
Jupyter notebooks (`.ipynb`) opened in VS Code's notebook editor, with Python code cells.

---

[Contributing and rebuilding the demo](https://github.com/MutfoJ/colab-style-forms/blob/main/CONTRIBUTING.md)

*Colab-Style Forms is an independent project. It is not affiliated with, endorsed by or sponsored by Google.
"Colab" is used only to describe compatibility with the Colaboratory form syntax.*
