# Contributing

## Build and test

Use Node.js 24 and open the repository folder in VS Code 1.106 or later. Install the Jupyter extension for notebook testing.

```sh
npm ci
npm test
python dev/test_runs.py
python dev/test_kernel.py
```

Press **F5** to launch the Extension Development Host and open `samples/showcase.ipynb` in that window. Open
**Colab Forms** in the Secondary Side Bar. The form controls work before you select a kernel.

- Change a field in the panel. Verify the cell source changes and the annotation stays intact. Save and reopen the notebook to check the value persists.
- On the **Experiment setup** form, hide the code with the eye button. Double-click `data_dir` and check that its cell opens with the variable name selected.
- Select a Python kernel and run **Slow job**. Check that the elapsed time increases during execution, then settles on the final duration when the cell finishes.
- Run **Live wave explorer** with NumPy and Matplotlib installed in the kernel. Change the amplitude slider and check that the cell runs again and redraws its plot.
- Run **Save a classifier**, save the selected model, then run **Slow job** and queue a second save. Check **History → Copy paths** and preview the saved output. In another local notebook, start a kernel, select **All notebooks** and restore the classifier.

The Python tests skip optional packages absent from the test environment. For full coverage use PyTorch, Keras with a supported backend, XGBoost, scikit-learn, pandas, NumPy and a Parquet engine. Install skops to test its serializer and its fallback. `test_kernel.py` trains small models in one Jupyter kernel, restores them in an empty one and compares predictions. Pass the path of another Python to train there and restore here, which covers Colab running a different version. It also needs ipykernel and cloudpickle, and uses LightGBM and CatBoost when installed.

The parser, value formatting and validation live in `src/core/`. VS Code notebook integration lives in `src/`,
and the Forms panel client and styles live in `media/`.

## Rebuild the demo media

Install Python 3, Playwright for Python, NumPy, Matplotlib, and FFmpeg. Use an installed Edge, Chrome or Chromium browser and
put FFmpeg on your PATH.

```sh
npm run preview:model
python dev/demo/make_plots.py
python dev/demo/render.py
```

The renderer starts a temporary local server and writes the PNGs, GIFs and MP4 to `images/`. Both GIFs use the
extension's webviews with scripted examples and prerendered plots. Use `python dev/demo/render.py runs` for the
Saved Runs guide or `python dev/demo/render.py forms` for the slider guide and screenshots. To step through the scene in a browser,
run `python -m http.server 5179 --bind 127.0.0.1` from the repository root and visit
`http://127.0.0.1:5179/dev/demo/scene.html?step=18`.

## Build the VSIX

```sh
npm run package
```

The VSIX is written to the repository root. You can install it with **Extensions → Install from VSIX…** in VS
Code or upload it through the publisher's [Visual Studio Marketplace dashboard](https://marketplace.visualstudio.com/manage).
