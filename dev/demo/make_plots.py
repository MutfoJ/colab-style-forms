"""Renders the plots the demo scene shows, with the same code as the showcase's wave cell.

    python dev/demo/make_plots.py
"""
import os

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

OUT = os.path.join(os.path.dirname(__file__), "plots")


def wave_plot(amplitude, frequency, wave, phase=0.0, noise=0.1, line_color="#6366f1", show_grid=True):
    x = np.linspace(0, 2 * np.pi, 600)
    t = frequency * x + phase
    shapes = {
        "sine": np.sin(t),
        "square": np.sign(np.sin(t)),
        "sawtooth": 2 * ((t / (2 * np.pi)) % 1) - 1,
        "triangle": 2 * np.abs(2 * ((t / (2 * np.pi)) % 1) - 1) - 1,
    }
    y = amplitude * shapes[wave] + noise * np.random.default_rng(0).standard_normal(x.size)
    fig, ax = plt.subplots(figsize=(8, 3), dpi=80)
    ax.plot(x, y, color=line_color, linewidth=2)
    ax.set_title(f"{wave} · amplitude {amplitude} · frequency {frequency}")
    ax.grid(show_grid, alpha=0.3)
    ax.set_ylim(-3.5, 3.5)
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, f"{wave}_a{amplitude:.1f}_f{frequency}.png"))
    plt.close(fig)


os.makedirs(OUT, exist_ok=True)
for a in np.round(np.arange(1.0, 2.51, 0.1), 1):
    wave_plot(float(a), 2, "sine")
for f in (3, 4):
    wave_plot(2.5, f, "sine")
wave_plot(2.5, 4, "square")
print(len(os.listdir(OUT)), "plots")
