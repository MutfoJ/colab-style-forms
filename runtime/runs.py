"""Executed in an isolated namespace by the VS Code Jupyter kernel API."""

import importlib.util
import json
import keyword
import math
import re
import sys
from pathlib import Path


def describe(name, value):
    classes = {(c.__module__.split(".")[0], c.__name__) for c in type(value).__mro__}
    kind = type(value).__name__
    size = None
    # Keras with the Torch backend is also an nn.Module. Preserve its architecture.
    if any((lib, "Model") in classes for lib in ("keras", "tensorflow", "tf_keras")):
        if not value.built:
            return
        group, fmt = "Models", "keras"
    elif ("torch", "Module") in classes:
        group, fmt = "Models", "torch"
        params = list(value.parameters())
        if not params and not list(value.buffers()):
            return
        try:
            size = sum(t.numel() * t.element_size() for t in params)
        except (ValueError, RuntimeError):
            return  # Uninitialized lazy module
    elif ("torch", "Optimizer") in classes:
        group, fmt = "Training", "optimizer"
    elif any(("torch", cls) in classes for cls in ("LRScheduler", "_LRScheduler", "GradScaler")):
        group, fmt = "Training", "scheduler"
    elif any((lib, "History") in classes for lib in ("keras", "tensorflow", "tf_keras")):
        group, fmt = "Training", "history"
    elif ("xgboost", "XGBModel") in classes and hasattr(value, "_Booster") and kind in (
            "XGBClassifier", "XGBRegressor", "XGBRanker", "XGBRFClassifier", "XGBRFRegressor"):
        group, fmt = "Models", "xgboost"
    elif ("sklearn", "BaseEstimator") in classes:
        from sklearn.utils.validation import check_is_fitted
        check_is_fitted(value)
        group = "Models"
        fmt = "skops" if importlib.util.find_spec("skops") else "joblib"
    elif ("pandas", "DataFrame") in classes:
        group, fmt = "Tables", "parquet" if any(importlib.util.find_spec(p) for p in ("pyarrow", "fastparquet")) else "csv"
        kind += " " + " × ".join(map(str, value.shape))
    elif ("numpy", "ndarray") in classes and not value.dtype.hasobject:
        group, fmt, size = "Arrays", "npy", int(value.nbytes)
        kind += " " + " × ".join(map(str, value.shape))
    elif type(value) in (int, float, bool) and (type(value) is not float or math.isfinite(value)):
        group = "Training" if name in ("next_epoch", "global_step", "epoch", "step", "best_loss") else "Numbers"
        fmt = "json"
        kind += " · " + str(value)[:40]
    else:
        return
    return dict(name=name, group=group, format=fmt, kind=kind, size=size)


def scan(namespace):
    seen = set()
    for name, value in list(namespace.items()):
        if not valid_name(name) or name in ("In", "Out") or id(value) in seen:
            continue
        try:
            item = describe(name, value)
            if item:
                yield item
                if item["format"] != "json":
                    seen.add(id(value))
        except Exception:
            # Unsupported estimators and partially initialized models are common.
            continue


def valid_name(name):
    return (isinstance(name, str) and name.isidentifier() and not name.startswith("_")
            and not keyword.iskeyword(name) and len(name) <= 128)


suffixes = dict(torch="pt", optimizer="pt", scheduler="pt", keras="keras", xgboost="ubj",
                skops="skops", joblib="joblib", parquet="parquet", csv="csv",
                npy="npy", json="json", history="json")

# Plain instructions for clients reading manifest.json. The extension never executes them.
loaders = {
    "torch": "Create the same model, then load_state_dict(torch.load(path, map_location='cpu', weights_only=True)).",
    "optimizer": "Create the optimizer on the same parameters, then load its PyTorch state dict.",
    "scheduler": "Create the matching scheduler or scaler, then load its PyTorch state dict.",
    "keras": "keras.models.load_model(path, safe_mode=True). Register any custom layers first.",
    "xgboost": "Create the listed XGBoost estimator class and call load_model(path).",
    "skops": "skops.io.load(path)",
    "joblib": "Only for trusted files. joblib.load(path) can execute arbitrary code.",
    "parquet": "pandas.read_parquet(path)",
    "csv": "pandas.read_csv(path, index_col=0). Some types may change.",
    "npy": "numpy.load(path, allow_pickle=False)",
    "json": "Read as JSON.",
    "history": "Read as a JSON dictionary of Keras metrics by epoch.",
}


def save(item, value, path):
    fmt = item["format"]
    if fmt in ("torch", "optimizer", "scheduler"):
        import torch
        torch.save(value.state_dict(), path)
    elif fmt == "keras":
        value.save(str(path))
    elif fmt == "xgboost":
        value.get_booster().save_model(str(path))
    elif fmt == "skops":
        import skops.io
        skops.io.dump(value, path)
    elif fmt == "joblib":
        import joblib
        joblib.dump(value, path, compress=3)
    elif fmt == "parquet":
        value.to_parquet(path)
    elif fmt == "csv":
        value.to_csv(path)
    elif fmt == "npy":
        import numpy as np
        np.save(path, value, allow_pickle=False)
    elif fmt == "history":
        path.write_text(json.dumps(value.history, default=float), encoding="utf-8")
    elif fmt == "json":
        path.write_text(json.dumps(value, allow_nan=False), encoding="utf-8")


def restore(item, path, namespace):
    fmt, name = item["format"], item["name"]
    if fmt in ("torch", "optimizer", "scheduler"):
        import torch
        target = namespace.get(name)
        if target is None or type(target).__name__ != item["kind"]:
            raise ValueError(f"Run the setup cell that creates {name} ({item['kind']}) first")
        state = torch.load(path, map_location="cpu", weights_only=True)
        if fmt == "torch":
            current = target.state_dict()
            if state.keys() != current.keys() or any(
                getattr(v, "shape", None) != getattr(current[k], "shape", None)
                for k, v in state.items()
            ):
                raise ValueError("The model architecture differs from this checkpoint")
        target.load_state_dict(state)
        return target
    if fmt == "keras":
        try:
            import keras
        except ImportError:
            from tensorflow import keras
        return keras.models.load_model(str(path), safe_mode=True)
    if fmt == "xgboost":
        import xgboost as xgb
        types = {c.__name__: c for c in (xgb.XGBClassifier, xgb.XGBRegressor, xgb.XGBRanker,
                                          xgb.XGBRFClassifier, xgb.XGBRFRegressor)}
        model = types[item["kind"]]()
        model.load_model(str(path))
        return model
    if fmt == "skops":
        import skops.io
        return skops.io.load(path)
    if fmt == "joblib":
        import joblib
        return joblib.load(path)
    if fmt in ("parquet", "csv"):
        import pandas as pd
        return pd.read_parquet(path) if fmt == "parquet" else pd.read_csv(path, index_col=0)
    if fmt == "npy":
        import numpy as np
        return np.load(path, allow_pickle=False)
    if fmt in ("json", "history"):
        return json.loads(path.read_text(encoding="utf-8"))
    raise ValueError("Unsupported format")


def run(request, namespace):
    action = request["action"]
    if action == "scan":
        return list(scan(namespace))
    folder = Path(request["folder"])
    if not (folder / request["marker"]).is_file():
        raise ValueError("Use a local Python kernel that shares this notebook's folder")
    result = dict(items=[], warnings=[], versions={"python": sys.version.split()[0]})
    for module in ("torch", "sklearn", "numpy", "pandas", "keras", "tensorflow", "xgboost", "skops"):
        if module in sys.modules:
            result["versions"][module] = str(getattr(sys.modules[module], "__version__", "?"))
    for i, item in enumerate(request["items"]):
        name, fmt = item["name"], item["format"]
        try:
            if not valid_name(name):
                raise ValueError("Invalid variable name")
            if action == "save":
                value = namespace[name]
                updated = describe(name, value)
                if not updated or updated["format"] != fmt:
                    raise ValueError("Variable changed. Choose it again.")
                file = f"object-{i}.{suffixes[fmt]}"
                path = folder / file
                save(updated, value, path)
                result["items"].append(dict(updated, file=file, load=loaders[fmt], size=path.stat().st_size))
            elif action == "restore":
                if item["group"] == "Training" and result["warnings"]:
                    raise ValueError("Skipped training state after an earlier restore error")
                file = item["file"]
                if not re.fullmatch(r"object-\d+\." + suffixes[fmt], file):
                    raise ValueError("Unexpected filename")
                path = folder / file
                if path.is_symlink() or not path.is_file() or path.stat().st_size != item["size"]:
                    raise ValueError("File missing or changed")
                namespace[name] = restore(item, path, namespace)
                result["items"].append(item)
        except Exception as exc:
            result["warnings"].append(f"{name} · {type(exc).__name__} {str(exc)[:240]}")
    return result


if "request" in globals():
    try:
        response = run(request, namespace)
    except Exception as error:
        response = {"error": str(error)[:350]}
    print(marker + json.dumps(response, ensure_ascii=True) + marker)
