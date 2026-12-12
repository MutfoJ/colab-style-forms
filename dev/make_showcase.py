"""Builds samples/showcase.ipynb for Colab-Style Forms.

    python dev/make_showcase.py samples/showcase.ipynb
"""
import base64
import json
import sys
from pathlib import Path


def src(text: str) -> list[str]:
    lines = text.strip("\n").split("\n")
    return [l + "\n" for l in lines[:-1]] + [lines[-1]]


def md(text, **meta):
    return {"cell_type": "markdown", "metadata": meta, "source": src(text)}


def code(text, form=False):
    meta = {"cellView": "form"} if form else {}
    return {"cell_type": "code", "execution_count": None, "metadata": meta, "outputs": [], "source": src(text)}


cells = [
    md("""
# Colab-Style Forms: showcase

Every form in this notebook is **plain Google Colab syntax** (`# @title`, `# @markdown`, `# @param`).
It works unchanged in Colab, and in VS Code it gets:

- the **Colab Forms** tab in the Secondary Side Bar with sliders, switches, color and path pickers, and LaTeX
- an **eye** on every form: open eye = code visible, crossed eye = code hidden; click it to switch
  (saved in the notebook exactly like Colab's *Hide code*)
- **double-click** a parameter name in the panel to jump to it in the code; double-click a form title to show / hide its code
- a **filter** (search button or `/`): type a name, a value or a kind like `slider`, `color`, `auto`, `hidden`; Enter jumps to the first match
- a **live timer** while a cell runs, and the last run time afterwards
- the **Outline** view (collapsed under the panel): every form and parameter, click to jump
- **chips under cells whose code is hidden**, **CodeLens** above each `# @param` line, hovers and warnings

**Try this:** find the saved plot in **Live wave explorer**. Select a Python kernel with NumPy and Matplotlib
from the notebook toolbar, then change **amplitude** in the Forms panel to redraw the wave. Run **Slow job** to
watch the timer. Click **Save run** and press Enter to keep a snapshot, then open **History** to preview
the plot or open an editable copy. Try **Save a classifier** below to restore a model.
"""),

    code("""
# @title 📦 Imports and helpers
import time

import matplotlib.pyplot as plt
import numpy as np

plt.rcParams.update({"figure.dpi": 110, "axes.spines.top": False, "axes.spines.right": False})


def banner(text: str) -> None:
    print(f"── {text} " + "─" * max(0, 60 - len(text)))
""", form=True),

    code("""
# @title 🚀 Experiment setup
# @markdown Configure the run. Its code is **hidden** (crossed eye on the card): edit it here, or with the chips under the cell. Double-click a name to see it in the code.
# @markdown ### Project
project = "sunflower-classifier"  # @param {type:"string", placeholder:"project name"}
run_name = "baseline-v1"  # @param {type:"string"}
start_date = "2026-12-11"  # @param {type:"date"}
seed = 42  # @param {type:"integer"}
# @markdown ### Data
data_dir = "data"  # @param {type:"string"}
labels_path = "data/labels.csv"  # @param {type:"string"}
val_split = 0.2  # @param {type:"slider", min:0.05, max:0.5, step:0.05}
augment = True  # @param {type:"boolean"}

print(f"📁 {project} / {run_name}  (seed {seed}, from {start_date})")
print(f"   data: {data_dir}  labels: {labels_path}")
print(f"   validation split: {val_split:.0%}   augmentation: {'on' if augment else 'off'}")
""", form=True),

    code("""
# @title 🏋️ Training hyperparameters
# @markdown The code stays visible here. Edit with the CodeLens above each line, or in the panel.
# @markdown # Training
# @markdown ## Optimizer
optimizer = "adamw"  # @param ["adam", "adamw", "sgd", "rmsprop"]
# @markdown ### Learning rate and decay
learning_rate = 0.0003  # @param {type:"number"}
weight_decay = 0.01  # @param {type:"slider", min:0, max:0.1, step:0.005}
# @markdown ## Schedule
epochs = 30  # @param {type:"slider", min:1, max:200, step:1}
batch_size = 64  # @param [16, 32, 64, 128, 256]
scheduler = "cosine"  # @param ["constant", "cosine", "step", "one-cycle"] {allow-input: true}
warmup_steps = 500  # @param {type:"integer"}
mixed_precision = True  # @param {type:"boolean"}

import numpy as np
import matplotlib.pyplot as plt

steps_per_epoch = max(1, 50_000 // batch_size)
total = epochs * steps_per_epoch
s = np.arange(total)
if scheduler == "cosine":
    lr = learning_rate * 0.5 * (1 + np.cos(np.pi * s / total))
elif scheduler == "step":
    lr = learning_rate * 0.1 ** (s // max(1, total // 3))
elif scheduler == "one-cycle":
    lr = learning_rate * np.interp(s, [0, total * 0.3, total], [0.1, 1, 0.01])
else:
    lr = np.full(total, learning_rate)
lr = lr * np.minimum(1, (s + 1) / max(1, warmup_steps))

plt.figure(figsize=(8, 2.6))
plt.plot(s / steps_per_epoch, lr, color="#f59e0b", linewidth=2)
plt.xlabel("epoch")
plt.ylabel("learning rate")
plt.title(f"{optimizer} · {scheduler} · {total:,} steps · AMP {'on' if mixed_precision else 'off'}")
plt.grid(alpha=0.3)
plt.show()
"""),

    code("""
# @title 🌊 Live wave explorer { run: "auto" }
# @markdown Drag a slider: the cell **re-runs by itself** and the plot updates (`run: "auto"`).
amplitude = 1.0  # @param {type:"slider", min:0.1, max:3, step:0.1}
frequency = 2  # @param {type:"slider", min:1, max:10, step:1}
phase = 0.0  # @param {type:"slider", min:0, max:6.2, step:0.2}
noise = 0.1  # @param {type:"slider", min:0, max:1, step:0.05}
wave = "sine"  # @param ["sine", "square", "sawtooth", "triangle"]
line_color = "#6366f1"  # @param {type:"string"}
show_grid = True  # @param {type:"boolean"}

import numpy as np
import matplotlib.pyplot as plt

x = np.linspace(0, 2 * np.pi, 600)
t = frequency * x + phase
shapes = {
    "sine": np.sin(t),
    "square": np.sign(np.sin(t)),
    "sawtooth": 2 * ((t / (2 * np.pi)) % 1) - 1,
    "triangle": 2 * np.abs(2 * ((t / (2 * np.pi)) % 1) - 1) - 1,
}
y = amplitude * shapes[wave] + noise * np.random.default_rng(0).standard_normal(x.size)

fig, ax = plt.subplots(figsize=(8, 3))
ax.plot(x, y, color=line_color, linewidth=2)
ax.set_title(f"{wave} · amplitude {amplitude} · frequency {frequency}")
ax.grid(show_grid, alpha=0.3)
ax.set_ylim(-3.5, 3.5)
plt.show()
""", form=True),

    code("""
# @title 🎨 Palette preview { run: "auto" }
# @markdown Color values get a **color picker** in the panel. In Colab they are ordinary text fields, so nothing breaks.
primary_color = "#6366f1"  # @param {type:"string"}
accent_color = "#f59e0b"  # @param {type:"string"}
success_color = "#10b981"  # @param {type:"string"}
danger_color = "#ef4444"  # @param {type:"string"}
background_color = "#0f172a"  # @param {type:"string"}
corner_radius = 0.15  # @param {type:"slider", min:0, max:0.5, step:0.05}

import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch

palette = {"primary": primary_color, "accent": accent_color, "success": success_color, "danger": danger_color}
fig, ax = plt.subplots(figsize=(8, 2.4))
fig.patch.set_facecolor(background_color)
ax.set_facecolor(background_color)
for i, (name, color) in enumerate(palette.items()):
    ax.add_patch(FancyBboxPatch((i * 1.25, 0), 1, 1, boxstyle=f"round,pad=0,rounding_size={corner_radius}", color=color))
    ax.text(i * 1.25 + 0.5, -0.15, f"{name}\\n{color}", ha="center", va="top", color="white", fontsize=9)
ax.set_xlim(-0.2, len(palette) * 1.25)
ax.set_ylim(-0.9, 1.15)
ax.axis("off")
plt.show()
""", form=True),

    code(r"""
# @title 📐 Damped oscillator { run: "auto" }
# @markdown A form's markdown can hold **LaTeX**. The signal is $x(t) = A\,e^{-\gamma t}\cos(2\pi f t + \varphi)$,
# @markdown with amplitude $A$, damping $\gamma$ and frequency $f$:
# @markdown $$\tau = \frac{1}{\gamma} \qquad \omega = 2\pi f \qquad E(t) \propto e^{-2\gamma t}$$
A = 1.0  # @param {type:"slider", min:0.2, max:2, step:0.1}
gamma = 0.3  # @param {type:"slider", min:0, max:2, step:0.05}
f = 1.5  # @param {type:"slider", min:0.25, max:5, step:0.25}
phi = 0.0  # @param {type:"slider", min:0, max:6.2, step:0.2}
show_envelope = True  # @param {type:"boolean"}

import matplotlib.pyplot as plt
import numpy as np

t = np.linspace(0, 10, 1000)
x = A * np.exp(-gamma * t) * np.cos(2 * np.pi * f * t + phi)
fig, ax = plt.subplots(figsize=(8, 2.8))
ax.plot(t, x, color="#6366f1", linewidth=1.8, label="x(t)")
if show_envelope:
    env = A * np.exp(-gamma * t)
    ax.plot(t, env, "--", color="#f59e0b", linewidth=1.2, label="±A·e^(−γt)")
    ax.plot(t, -env, "--", color="#f59e0b", linewidth=1.2)
tau = "∞" if gamma == 0 else f"{1 / gamma:.2f}"
ax.set_title(f"A = {A}, γ = {gamma}, f = {f} Hz   (τ = {tau})")
ax.set_xlabel("t")
ax.legend(loc="upper right")
plt.show()
""", form=True),

    code("""
# @title Save a classifier
# @markdown Run this cell, click **Save run** and keep `classifier` checked. After restarting the kernel, run an import cell, then use **History** → **Restore**.
neighbors = 3  # @param {type:"slider", min:1, max:5, step:2}
try:
    from sklearn.neighbors import KNeighborsClassifier
except ImportError:
    print("This optional example needs scikit-learn. The other examples work without it.")
else:
    classifier = KNeighborsClassifier(n_neighbors=neighbors)
    classifier.fit([[0], [1], [2], [6], [7], [8]], ["low"] * 3 + ["high"] * 3)
    print("Try this after restoring the model: classifier.predict([[7]])")
    print(classifier.predict([[7]]))
"""),

    code("""
# @title ⏱️ Slow job (watch the live timer)
# @markdown Run this cell and look at its card in the panel: the timer counts while it runs.
seconds = 8  # @param {type:"slider", min:1, max:60, step:1}
steps = 4  # @param {type:"integer"}

import time

for i in range(1, steps + 1):
    time.sleep(seconds / steps)
    print(f"step {i}/{steps} done")
print("finished in about", seconds, "s")
"""),

    code("""
# @title 🧮 Expressions, raw values and unusual targets
# @markdown `raw` values are written as **code**. A typed field holding an *expression* (like `2 ** 12`) stays editable as text.
import numpy as np

layer_sizes = [256, 128, 64]  # @param {type:"raw"}
aggregate = np.mean  # @param ["np.mean", "np.median", "np.max"] {type:"raw"}
buffer_size = 2 ** 12  # @param {type:"integer"}
cfg = {}
cfg["workers"] = 4  # @param {type:"integer"}
dropout: float = 0.1  # @param {type:"number"}
tag = "#release"  # @param {type:"string"}
note = 'it\\'s "quoted"'  # @param {type:"string"}

print("layers:", layer_sizes, "→ aggregate:", aggregate(layer_sizes))
print("buffer:", buffer_size, "workers:", cfg["workers"], "dropout:", dropout)
print("tag:", tag, "| note:", note)
"""),

    code("""
# @title 🧪 Validation playground
# @markdown These values are **deliberately wrong**. Look for the warnings in the panel, the squiggles in the code and the hovers:
# @markdown - `threshold` is above its slider max
# @markdown - `deadline` is not a real calendar date
# @markdown - `mode` is not one of its options
# @markdown - `broken` has a malformed annotation, so it falls back to a text box
threshold = 1.5  # @param {type:"slider", min:0, max:1, step:0.1}
deadline = "2026-02-30"  # @param {type:"date"}
mode = "turbo"  # @param ["fast", "safe"]
broken = 1  # @param {type:"slider", min:}

print(threshold, deadline, mode, broken)
"""),

    code("""
# @markdown ### ⚡ Quick knobs (a form without a title)
verbose = False  # @param {type:"boolean"}
log_every = 50  # @param {type:"slider", min:10, max:500, step:10}
output_dir = "runs/latest"  # @param {type:"string"}
"""),

    md("""
## Plain cells are untouched

The cell below has no form. The extension never touches cells like it.
"""),

    code("""
import json

config = dict(
    project=project, run_name=run_name, seed=seed, val_split=val_split,
    optimizer=optimizer, learning_rate=learning_rate, epochs=epochs, batch_size=batch_size,
    scheduler=scheduler, verbose=verbose, log_every=log_every, output_dir=output_dir,
)
print(json.dumps(config, indent=2))
"""),
]

notebook = {
    "cells": cells,
    "metadata": {
        "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
        "language_info": {"name": "python"},
    },
    "nbformat": 4,
    "nbformat_minor": 5,
}

for index, cell in enumerate(cells, start=1):
    cell["id"] = f"showcase-{index}"

wave = next(cell for cell in cells if cell["source"][0].startswith("# @title 🌊 Live wave explorer"))
plot = Path(__file__).parent / "demo" / "plots" / "sine_a1.0_f2.png"
wave["outputs"] = [
    {
        "output_type": "display_data",
        "data": {"image/png": base64.b64encode(plot.read_bytes()).decode("ascii")},
        "metadata": {},
    }
]

with open(sys.argv[1], "w", encoding="utf-8", newline="\n") as f:
    json.dump(notebook, f, indent=1, ensure_ascii=False)
    f.write("\n")
print("wrote", sys.argv[1], len(cells), "cells")
