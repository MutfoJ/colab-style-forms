# Colab-Style Forms

<img src="media/icon.png" width="84" height="84" align="right" alt="Colab-Style Forms icon">

[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install-0078D4)](https://marketplace.visualstudio.com/items?itemName=DFV.colab-style-forms)
[![Latest GitHub release](https://img.shields.io/github/v/release/MutfoJ/colab-style-forms?label=release)](https://github.com/MutfoJ/colab-style-forms/releases/latest)
[![MIT license](https://img.shields.io/badge/license-MIT-18794e)](https://github.com/MutfoJ/colab-style-forms/blob/main/LICENSE)

**Edit notebook parameters in a form. Keep the results when the kernel stops.**

Turn Colab `# @param` lines into sliders, switches and dropdowns beside your Python notebook in VS Code.
Train on a Colab GPU, save the model to your project, then check its predictions on a local CPU.

[Get started](#get-started) · [Saved Runs](#saved-runs) · [Colab to CPU](#from-a-colab-gpu-to-a-local-cpu) · [Supported objects](#what-gets-saved) · [Syntax](#syntax-reference-colab-compatible) · [Settings](#settings) · [Troubleshooting](#troubleshooting)

![Dragging a slider updates the notebook source and plot in the wave explorer demo](images/demo.gif)

| What you want to do | Where to start |
|---|---|
| Tune a notebook | [Forms panel](#the-forms-panel) · Fold sections, change values and run or stop individual cells. |
| Keep a trained model | [Save run](#save-a-run) · Select models and data, or queue the save while a cell runs. |
| Continue training | [Checkpoints](#automatic-checkpoints) · Keep the last three automatic saves and name the ones you want to retain. |
| Send someone the results | [Share](#share-a-run) · Export a ZIP with an offline report, notebook and saved objects. |
| Ask an AI to reuse a result | [Copy paths](#give-an-ai-assistant-the-right-run) · Give a workspace assistant the manifests for matching runs. |

[Watch the MP4](images/demo.mp4) · [Download the VSIX](https://github.com/MutfoJ/colab-style-forms/releases/latest) · [Browse the source](https://github.com/MutfoJ/colab-style-forms)

## Get started

1. Install [Colab-Style Forms](https://marketplace.visualstudio.com/items?itemName=DFV.colab-style-forms) and [Jupyter](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter) in VS Code 1.106 or later.
2. Open a Python `.ipynb` and choose **Forms → Open Forms Panel** in the notebook toolbar. To try a working example first, open the Command Palette and run **Colab Forms: See Demo**.
3. Paste the example below into a code cell. Move **epochs** and watch the value change in your code. Fold **Optimizer** to hide just that group.

```python
# @title Training setup
# @markdown # Training
epochs = 20  # @param {type:"slider", min:1, max:100, step:1}
# @markdown ## Optimizer
optimizer = "adam"  # @param ["adam", "sgd", "rmsprop"]
# @markdown ### Learning rate
learning_rate = 0.001  # @param {type:"number"}
```

Edits travel with the notebook to Colab or Jupyter. Add `{ run: "auto" }` at the end of the title line
to rerun a cell when a value changes.

The [showcase notebook](samples/showcase.ipynb) opens on first run when **Open Walkthroughs on Install** is enabled.
Its saved plot is visible without a kernel. To redraw it, choose a Python kernel with NumPy and Matplotlib
and drag **amplitude** in **Live wave explorer**.

### Side-by-side layout

We recommend keeping **Colab Forms** beside Chat in the **Secondary Side Bar**, on the right in VS Code’s default
layout. This keeps the notebook, its outputs, and Explorer in view. You can show the sidebar via
**View → Appearance → Secondary Side Bar**. VS Code remembers any view moves you make.
[VS Code layout guide](https://code.visualstudio.com/docs/configure/custom-layout#_secondary-side-bar)

To edit with Chat open, choose **Forms → Open Forms Beside Notebook** from the notebook toolbar or use the split
button in the Form view. This opens a **Colab Forms** editor tab. Drag it between editor groups and resize the
divider for a half-and-half layout.

## Saved Runs

![Save a classifier, restart the kernel, restore the model from History and verify the same prediction](images/runs.gif)

**Try it in the demo.** Run **Save a classifier** with scikit-learn installed. Click **Save run**, keep
`classifier` checked and press **Enter**. In a fresh kernel, run an import cell, choose **History → Restore**
and confirm the selected object. Run `print(classifier.predict([[7]]))`. The demo should print `['high']` again.

### Save a run

Open a saved local notebook in a trusted workspace. Click **Save run** in the Forms panel or choose
**Forms → Save Run…** in the notebook toolbar. Press **Enter** to accept the selection. Code and form
values are always included. Plots and text outputs are selected by default, even without a kernel.

Run a Python cell first to include live variables. The first time, Jupyter may ask you to allow kernel
access. The extension looks through your variables, and inside your own objects, dictionaries and lists, so a
network at `study.final["nn"].net` is found too. It remembers your choices. Use the double check beside a nested
item to select its whole group. It suggests supported models and training state. You can also select tables, arrays and numbers. Detection
uses types and available state, so check which models you want to keep. A built model may still be untrained.

**Still running?** Click **Save run** once to queue a save. Keep VS Code and the notebook open. When the kernel
settles, the extension saves everything it finds: models, tables, arrays, numbers and outputs. Click **Queued**
to cancel. For unattended saves, grant Jupyter access during a first manual save before stepping away. If a
cell fails or is interrupted, the extension tries to keep a **Partial run** with whatever is available.

### Share a run

Click **Share** on a saved run and choose where to create the zip. Send it by email, chat or a cloud drive link.

| In the zip | What it is for |
|---|---|
| `Results.html` | Every saved plot, table and text output on one page. Opens in any browser, even offline |
| `notebook.ipynb` | The notebook with its outputs, for Jupyter, Google Colab or VS Code |
| `saved-run` | The saved models and data, with notes on loading them in Python |

Someone with this extension can open a notebook, choose **Saved Runs → Load shared run**, pick the zip and click
**Restore**. Loading a zip doesn't run any of its code. Restoring a model can, so only restore runs from people you trust.

The zip is created on your computer and nothing is uploaded. Before creating it, the extension looks for passwords, keys
and your user name in folder paths, and offers to hide them in the shared copy. It can't look inside plots, models and
data files, so check those yourself.

### Reload a model without training again

Custom PyTorch networks and supported notebook classes with a `predict` method use a model zip.
The files inside depend on the model and which parts could be exported.

| File in the zip | Use |
|---|---|
| `RELOAD.md` | Start here. Reload steps, settings, layers and shapes, written for you or an AI assistant. |
| `weights.pt`, `arrays.npz` | Weights and scaling arrays with readable names. They contain no code. |
| `source.py` | The model’s classes with the helpers, constants and imports they use. |
| `model.pkl`, `load_model.py` | A ready-to-use copy and its small loader. Works in plain Python, without this extension. |

- **In VS Code**, start a fresh Python kernel with an import cell, then choose **History → Restore**.
  Leave the model variable empty to load the saved copy. Optimizers, schedulers and weights-only exports need setup.
- **In Python**, find the model’s ZIP filename in `manifest.json`. Extract `load_model.py` beside the ZIP, import `load` from `load_model` and call it with that filename.
- **On another Python version**, for example a Colab model on your computer, the loader takes the classes from `source.py`.
- **After a library upgrade**, if the copy no longer loads, install the versions listed in `RELOAD.md`, or rebuild the model from `source.py` and `weights.pt`.

Supported PyTorch models can load on a CPU when a GPU is unavailable. If an object holds an open file or other
state that cannot be copied, check the run’s warnings to see which parts were saved. The ready-to-use
copy needs `cloudpickle` in the kernel, which scikit-learn already brings through Joblib. Objects over 1 GB besides
a network’s own weights are not copied. Keep large datasets out of your model objects.

**Restoring into an existing PyTorch network.** Forms checks layer structure, custom class code and
parameter shapes before copying weights. If they differ, the existing network keeps its weights.
For older custom networks without an architecture fingerprint, restore the bundled model in a fresh kernel.
For a weights-only legacy bundle, follow its `RELOAD.md`. These checks cannot detect every change to
external helpers or settings. Keep a few known inputs and predictions for important models.

### Colab and remote Python kernels

1. Keep the notebook on disk in VS Code. Connect it to a remote Python kernel through Jupyter.
   For Colab, install [Google’s Colab extension](https://github.com/googlecolab/colab-vscode) and choose
   **Select Kernel → Colab → Auto Connect**.
2. Run a cell that creates a named object, such as a fitted `classifier`. Click **Save run** and allow
   Jupyter kernel access if prompted. Check the objects you want to keep.
3. If Python cannot see the project folder, Forms downloads selected objects through Jupyter in verified
   chunks. **History → Restore** shows the upload size and variable names before **Upload and Restore**.
   Install matching Python packages in a fresh runtime first.

Transfers start in 384 KiB blocks and grow to 1.5 MiB. A failed block can retry up to three times at
smaller sizes. Forms reuses a verified local copy of an unchanged large object from the most recent
automatic checkpoint when available. Run files stay independent if you edit or delete an earlier run.
If the kernel restarts, start a new transfer. Completed checkpoints stay on disk.
Wait for **Restoring…** to finish before running notebook cells.

Queued saves and automatic checkpoints use the same connection. Large models can take time and bandwidth.
Keep the runtime connected until the transfer finishes. If a provider blocks helper code or its output,
you can still save the notebook source, form values and available cell outputs. Live variables require
kernel access. This workflow runs inside VS Code and does not require mounting Google Drive.

### From a Colab GPU to a local CPU

Try this in a saved test notebook in VS Code. Choose **Select Kernel → Colab → New Colab Server**
and select a GPU if available. A CPU runtime also works. Run the following cell once.

```python
import torch

device = "cuda" if torch.cuda.is_available() else "cpu"
model = torch.nn.Linear(1, 1, bias=False, device=device)
with torch.no_grad():
    model.weight.zero_()

x = torch.tensor([[1.0]], device=device)
optimizer = torch.optim.SGD(model.parameters(), lr=0.5)
(model(x) - 3.0).square().mean().backward()
optimizer.step()
print(model(7 * x).item())  # 21.0
```

1. Click **Save run**, select only `model` and wait for the save to finish. Save the notebook too.
2. Switch to a fresh local Python kernel with PyTorch installed. Run **only** `import torch` in a new cell.
3. Choose **History → Restore**, select `model` and confirm. Run the check below in a separate cell.

```python
with torch.no_grad():
    prediction = model(torch.tensor([[7.0]])).item()
assert prediction == 21.0
print(model.weight.device, prediction)  # cpu 21.0
```

Seeing `cpu 21.0` confirms that the saved weights reproduce the prediction on your computer.

### Browse and restore

- **History** opens a draggable **Saved Runs** tab. Search by model, run name or form value. Expand a run to
  preview a plot or text, inspect variables, rename the run, reveal its folder or move it to the trash.
- **Open copy** opens the saved source and supported outputs in a new, unsaved notebook. Your current code stays intact.
- **Restore** loads selected objects into the notebook named at the top. Start its Python kernel by running a setup
  cell first. To use a run from a different notebook in the same project, switch to **All notebooks**.
  Review the destination and variable names before confirming. A restore can partially succeed.
- **Share** creates one zip to send to someone. See [Share a run](#share-a-run).
- **Load shared run** adds a run from a zip someone sent you. Click **Restore** to use its models and data.
- **Copy path** copies the absolute path to `manifest.json`. Give it to an assistant with access to the project.
  The manifest lists the saved files, variable names, load instructions, library versions, parameters and warnings.
  For example, ask it to use the saved array and plotting code to redraw a chart. Select the underlying data
  when saving if you want to change the plot later.
- **Copy paths** beside the run count copies the entire matching list with notebook names, run labels, dates,
  object descriptions and manifest paths. Choose **This notebook**, a specific notebook or **All notebooks**.
  Clear the search to include every run in the selected scope. The list includes results beyond the first page.

### Give an AI assistant the right run

Choose **All notebooks → Copy paths** and paste the list into a chat with access to the project. For example, ask

> Find the latest classifier run with three neighbors. Read its manifest, show which files you would load,
> and tell me how to reproduce the prediction without training again.

The paths point to local files. A chat outside your workspace needs the relevant files uploaded separately.

### Automatic checkpoints

Turn on **Auto-save models** in History for a notebook. After successful cells settle, the extension saves
detected models and training state alongside a snapshot. Repeated runs are grouped, with a minimum interval of
10 seconds between automatic saves, or one minute after saving over 32 MB of objects. The latest three automatic
checkpoints rotate. Expand one and choose **Name & keep** to retain it. Manual saves stay until you remove them.
Large saves can occupy the kernel while files are written. If an automatic save fails, check the message
and re-enable the switch after fixing the issue.

### Stop and resume a training loop

For an immediate interrupt, click the red **Stop cell** button on a running card. This sends a kernel
interrupt that may also affect queued cells. It does not create a checkpoint on its own.

For a checkpoint at an epoch boundary, use a local kernel sharing VS Code’s temporary directory.
Choose **History → Loop template**. Paste it into its own cell, set `epochs`
and replace `train_one_epoch()` with the training step. Keep your model, optimizer and scheduler in named
notebook variables. Run the cell by itself. **Save & Stop** appears in Forms while that loop runs.
It requests a break after the current epoch, then saves supported state and `next_epoch` when the cell exits successfully.
After a restart, run your setup cells, restore the checkpoint and rerun the loop cell. Set `next_epoch = 0` for a fresh run.

The template checks for a stop request once per epoch.
It cannot interrupt arbitrary Python code, save an active call stack or recover work after the last completed save.

When a model is detected, **Random generator state** appears under **Training**. It captures Python’s
global random stream, NumPy’s global stream and PyTorch’s CPU and initialized CUDA streams when available.
Clear this selection on restore to leave those streams alone. A different GPU count can prevent restoring
the random streams. Named NumPy PCG64 and PCG64DXSM generators are separate choices.

Keep numeric losses in `history`, `train_losses` or `metrics` and progress in variables such as
`next_epoch`, `next_batch`, `bad_epochs` and `best_score`. Forms recognizes numeric lists and metric
dictionaries with up to 100,000 values. Your loop must use the restored counters. Data-loader iterators,
worker processes and arbitrary callbacks still need custom checkpoints.

### What gets saved

| Object | Storage and restore |
|---|---|
| PyTorch networks | Supported linear stacks use `.pt`. Custom networks use a model ZIP with available weights, source and reload instructions. Existing networks must pass compatibility checks. |
| Nested models and custom estimators | Public fields, lists, tuples and dictionaries are searched. A notebook class with `predict` can be saved as a model ZIP along with its preprocessing state. |
| PyTorch tensors and state dictionaries | `.pt` with `weights_only=True` on load. Recreate the network to apply a standalone state dictionary. |
| PyTorch optimizers, schedulers and scalers | `.pt` state dictionaries with `weights_only=True` on load. Run their setup cell first. |
| LightGBM, CatBoost and other models with `predict` | `.zip` with a ready-to-use copy. Use matching library versions. |
| Fitted statsmodels results | Model ZIP for supported results including OLS, logit, GLM and ARIMA. Use a matching statsmodels version. |
| Keras models, including supported TensorFlow/Keras models | `.keras` with optimizer state when available. Models with custom layers also include the layer code. Keras history restores as a metrics dictionary. |
| Fitted scikit-learn estimators and pipelines | `.skops` when installed, otherwise a `.zip` like the models above. Pipelines with notebook classes include their code. Use matching library versions. |
| XGBoost estimators and native boosters | Native `.ubj`. Use a compatible XGBoost version at least as recent as the one that saved the model. |
| Training history and progress | JSON for supported numeric lists, metric dictionaries and counters such as `next_epoch`. |
| Random generators | JSON for supported [random streams and NumPy generators](#stop-and-resume-a-training-loop). |
| pandas DataFrames | Parquet when an engine is available, otherwise CSV with an index. CSV can change types. |
| NumPy arrays and numbers | `.npy` without pickle for non-object arrays. Python numbers and booleans use JSON. |
| Notebook source and output | Current source in `source.ipynb` and separate PNG, JPEG, HTML table and text files. Outputs are capped at 64 MB and 1,000 items per run. |

Runs live under `.colab-forms/runs/` in the workspace folder, or beside the notebook when opened alone.
Save the notebook after the first capture to persist its `colabFormsId` metadata. Renaming it within the project
keeps its history. Copies retaining the ID share history. Auto-save is tied to the file path and needs to be
enabled again after a rename. If a cell was edited after an observed execution, its previous source is also
recorded in snapshot cell metadata. A snapshot can include unexecuted changes and outputs from earlier runs.

**Privacy and trust.** Code, parameters, models and outputs may contain secrets or private data. Runs are
written locally and may sync through your folder provider. The extension creates a local Git ignore rule for runs
when the folder has no existing rule file. Check what you share. Only restore trusted artifacts. Model
zips and older Joblib files use pickle, so restoring one can run the code inside it. The extension never runs
the saved notebook cells on restore. Values that look like passwords, keys or tokens are left out of `source.py` and
`RELOAD.md`. They may still be inside `model.pkl`, and the save warns you when that can happen.

## The Forms panel

| Nested sections | Search | LaTeX and live timer |
|---|---|---|
| ![Folding parameter groups](images/panel.png) | ![Filter by color](images/filter.png) | ![LaTeX and timer](images/latex-timer.png) |

- One **card per form cell**, colored, foldable, with its title, an *auto-run* badge, and the run status: a
  **live timer** while the cell runs (`[3] ⟳ 12.4 s`), then the last run (`[3] ✓ 1.2 s`).
- **Run cell** changes to a red **Stop cell** while the cell runs. Click it to interrupt execution from
  the card. The play icon returns when execution ends.
- An **eye** on every card shows whether the cell's code is visible (open eye) or hidden (crossed eye). Click it
  to switch. **Double-click a card title** does the same.
- **Double-click a parameter name** to jump to it in the code: the code is shown if it was hidden, the cursor
  lands on the name and the line flashes.
- A cell with only a `# @title` shows as a slim title bar marked **code only**, as in Colab.
- Click a `# @markdown #`, `##` or `###` heading to fold its text and controls. Deeper headings nest inside
  their parent section. A heading used as the card title folds with the card when it covers the entire cell.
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
- Beside the notebook name, the fold and eye buttons switch actions in place. **Hide code-only cards**
  hides title-only cards and their jump chips. **Compact layout** reduces spacing. **Insert form field** (`+`)
  opens the field picker. All three stay visible as you scroll.
- **Run forms**, **Run all**, **Save run** and **History** stay in a separate row. **Run forms** still
  executes hidden form cells.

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

Click the **Panel settings** gear beside the notebook name to adjust these settings.

---

## Troubleshooting

| What you see | What to check |
|---|---|
| No variables in **Save run** | Run a Python cell in the selected kernel, wait for it to finish and allow Jupyter kernel access. Source and outputs can still be saved without live variables. |
| A nested model is missing | Assign it to a public variable, for example `model = study.final["nn"].net`, then save again. Discovery stops at eight levels and 600 supported objects. |
| **Partial run** | Expand the run and review warnings and saved objects. A later cell error can mark a queued save as partial even when the model was saved successfully. |
| Transfer expired | Reconnect and start the transfer again. If the runtime was deleted, restore a completed local checkpoint. |
| Architecture mismatch | Open a fresh kernel, import the required packages and restore the bundled model before defining a replacement. For weights-only files, follow `RELOAD.md`. |
| History looks empty | Check the workspace folder, clear the search and select **All notebooks**. Save the notebook after its first capture to keep the run ID. |

Still stuck? [Report an issue](https://github.com/MutfoJ/colab-style-forms/issues) with your VS Code, extension and Python versions and a minimal example. Remove private data first.

## FAQ

**Does it change how my notebook runs?**
Forms edit cell text and code visibility metadata. VS Code and Jupyter handle cell execution.
Saved Runs uses the Jupyter kernel API for Python object discovery, saving and restoring. Automatic model saves are opt-in.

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
