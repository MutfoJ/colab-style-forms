"""Executed in an isolated namespace by the VS Code Jupyter kernel API."""

import ast
import base64
import hashlib
import importlib.util
import inspect
import json
import keyword
import linecache
import math
import os
import re
import symtable
import sys
import sysconfig
import tempfile
import textwrap
import types
import zipfile
from collections import OrderedDict, defaultdict, deque
from itertools import islice
from pathlib import Path


def describe(name, value):
    classes = {(c.__module__.split(".")[0], c.__name__) for c in type(value).__mro__}
    kind = type(value).__name__
    size = None
    # Keras with the Torch backend is also an nn.Module. Preserve its architecture.
    if is_weights(value):
        size = sum(t.numel() * t.element_size() for t in value.values())
        group, fmt, kind = "Models", "weights", "PyTorch state dictionary"
    elif is_keras(value):
        if not value.built:
            return
        group, fmt = "Models", "model" if keras_custom(value) else "keras"
    elif ("torch", "Module") in classes:
        group, fmt = "Models", "torch" if torch_layout(value) else "model"
        params = list(value.parameters())
        if not params and not list(value.buffers()):
            return
        try:
            size = sum(t.numel() * t.element_size() for t in params)
        except (ValueError, RuntimeError):
            return  # Uninitialized lazy module
    elif ("torch", "Tensor") in classes:
        group, fmt = "Arrays", "tensor"
        size = value.numel() * value.element_size()
        kind += " " + " × ".join(map(str, value.shape))
    elif ("torch", "Optimizer") in classes:
        group, fmt = "Training", "optimizer"
    elif any(("torch", cls) in classes for cls in ("LRScheduler", "_LRScheduler", "GradScaler")):
        group, fmt = "Training", "scheduler"
    elif any((lib, "History") in classes for lib in ("keras", "tensorflow", "tf_keras")):
        group, fmt = "Training", "history"
    elif ("xgboost", "Booster") in classes:
        group, fmt = "Models", "booster"
    elif ("xgboost", "XGBModel") in classes and hasattr(value, "_Booster") and kind in (
            "XGBClassifier", "XGBRegressor", "XGBRanker", "XGBRFClassifier", "XGBRFRegressor"):
        group, fmt = "Models", "xgboost"
    elif ("sklearn", "BaseEstimator") in classes:
        from sklearn.utils.validation import check_is_fitted
        check_is_fitted(value)
        group = "Models"
        fmt = "skops" if importlib.util.find_spec("skops") and not is_local(type(value)) else "model"
    elif ("pandas", "DataFrame") in classes:
        group, fmt = "Tables", "parquet" if any(importlib.util.find_spec(p) for p in ("pyarrow", "fastparquet")) else "csv"
        kind += " " + " × ".join(map(str, value.shape))
    elif ("numpy", "ndarray") in classes and not value.dtype.hasobject:
        group, fmt, size = "Arrays", "npy", int(value.nbytes)
        kind += " " + " × ".join(map(str, value.shape))
    elif ("numpy", "Generator") in classes and type(value.bit_generator).__name__ in ("PCG64", "PCG64DXSM"):
        group, fmt = "Training", "generator"
        kind = type(value.bit_generator).__name__
    elif training_history(name, value):
        group, fmt = "Training", "metrics"
        kind = "Metric history"
    elif type(value) in (int, float, bool) and (type(value) is not float or math.isfinite(value)):
        group = "Training" if name in COUNTERS else "Numbers"
        fmt = "json"
        kind += " · " + str(value)[:40]
    elif is_predictor(value):
        group, fmt = "Models", "model"
    else:
        return
    return dict(name=name, group=group, format=fmt, kind=kind, size=size)


def is_local(cls):
    """Defined in the notebook or in a project file, so a fresh kernel won't know it."""
    if cls.__module__ == "__main__":
        return True
    # Libraries installed into a custom target directory are still external.
    if cls.__module__.partition(".")[0] in {
        "keras", "tensorflow", "tf_keras", "torch", "numpy", "pandas", "sklearn",
        "cloudpickle", "skops", "lightgbm", "xgboost", "catboost", "statsmodels",
    }:
        return False
    file = getattr(sys.modules.get(cls.__module__), "__file__", None)
    if not file or "site-packages" in file or "dist-packages" in file:
        return False
    return not Path(file).is_relative_to(sysconfig.get_paths()["stdlib"])


def is_predictor(value):
    """Wrappers and other libraries' models. Look at the class only, never at properties."""
    cls = type(value)
    if isinstance(value, type) or cls.__module__.split(".")[0] in ("builtins", "torch", "scipy", "numpy"):
        return False
    if any(c.__module__ == "statsmodels.base.wrapper" for c in cls.__mro__):
        # Fitted results forward predict to this object, so their own class doesn't have it.
        cls = type(object.__getattribute__(value, "_results"))
    if not any(callable(vars(base).get(name)) for base in cls.__mro__
               for name in ("predict", "predict_proba", "forward", "decision_function")):
        return False
    fitted = getattr(cls, "is_fitted", None)  # CatBoost
    return is_local(cls) or not callable(fitted) or bool(fitted(value))


def is_keras(value):
    return any(c.__name__ == "Model" and c.__module__.split(".")[0] in ("keras", "tensorflow", "tf_keras")
               for c in type(value).__mro__)


def keras_custom(model):
    layers = model._flatten_layers() if hasattr(model, "_flatten_layers") else model.layers
    return {type(x).__name__: type(x) for x in (model, *layers) if is_local(type(x))}


def valid_name(name):
    return (type(name) is str and name.isidentifier() and not name.startswith("_")
            and not keyword.iskeyword(name) and len(name) <= 128)


DEPTH, WIDTH, VISITS, LIMIT = 8, 256, 8192, 600
MAPPINGS = (dict, OrderedDict, defaultdict)
COUNTERS = {"next_epoch", "global_step", "epoch", "step", "best_loss", "best_epoch",
            "best_score", "bad_epochs", "epochs_no_improve", "patience_counter", "batches_seen",
            "sampler_epoch", "batch_idx", "next_batch"}
STATS = {"mean", "sd", "std", "lower", "upper", "scale", "unit_mean", "unit_sd", "covariates"}


def training_history(name, value):
    if type(value) not in (dict, list) or not re.search(
            r"(?:^|[._])(?:history|losses|metrics|accuracies)$", name.lower()):
        return False
    if type(value) is dict and (len(value) > 128 or not all(valid_name(k) for k in value)):
        return False
    columns = value.values() if type(value) is dict else [value]
    count = 0
    for column in columns:
        if type(column) is not list:
            return False
        count += len(column)
        if count > 100000 or not all(type(x) in (int, float) and math.isfinite(x) for x in column):
            return False
    return count > 0


def is_weights(value):
    if type(value) not in (dict, OrderedDict) or not value or len(value) > VISITS:
        return False
    torch = sys.modules.get("torch")
    return (torch is not None and all(type(k) is str and type(t) is torch.Tensor for k, t in value.items())
            and any(k.split(".")[-1] in ("weight", "bias", "running_mean", "running_var") for k in value))


def is_module(value):
    torch = sys.modules.get("torch")
    return torch is not None and isinstance(value, torch.nn.Module) and not is_keras(value)


def fields(value):
    """Only plain instance storage. Don't call properties, iterators or __getattr__."""
    cls = type(value)
    if isinstance(value, (type, types.ModuleType, types.FunctionType, types.MethodType,
                          types.BuiltinFunctionType, types.GeneratorType)):
        return
    if cls is types.SimpleNamespace:
        return vars(value)
    if cls.__module__.split(".")[0] in {
        "builtins", "numpy", "pandas", "sklearn", "torch", "keras", "tensorflow",
        "xgboost", "IPython", "ipykernel", "matplotlib", "plotly", "scipy", "traitlets",
    }:
        return
    for base in cls.__mro__:
        descriptor = vars(base).get("__dict__")
        if descriptor is not None:
            if isinstance(descriptor, types.GetSetDescriptorType):
                data = descriptor.__get__(value, cls)
                if type(data) is dict:
                    return data
            return


def valid_key(key):
    return ((type(key) is int and abs(key) < 2**53) or
            (type(key) is str and 0 < len(key) <= 128 and key.isprintable()
             and not key.startswith("_") and "$(" not in key))


def label(route):
    root = route[0]
    if not valid_name(root) or root in ("In", "Out") or len(route) > DEPTH + 1:
        raise ValueError("Invalid variable name")
    name = root
    for step, key in route[1:]:
        if step == "attr" and valid_name(key):
            name += "." + key
        elif ((step == "key" and valid_key(key)) or
              (step == "index" and type(key) is int and 0 <= key < WIDTH)):
            name += "[" + json.dumps(key, ensure_ascii=False) + "]"
        else:
            raise ValueError("Invalid nested path")
    return name


def children(value, truncated):
    if type(value) in MAPPINGS:
        data, mode = value, "key"
    elif type(value) in (tuple, list):
        data, mode = value, "index"
    else:
        data, mode = fields(value), "attr"
    if not data:
        return
    if len(data) > WIDTH:
        truncated.add("wide containers")
    pairs = enumerate(data) if mode == "index" else data.items()
    for key, child in islice(pairs, WIDTH):
        if mode == "attr" and not valid_name(key):
            continue
        if mode == "key" and not valid_key(key):
            continue
        if type(child) in (str, bytes, type(None)) or (
                type(child) in (int, float, bool) and key not in COUNTERS):
            continue
        yield [mode, key], child


def scan(namespace, warnings=None):
    """Breadth first so aliases prefer a short path. Bound both queued work and results."""
    seen, truncated, found = set(), set(), []
    queue = deque()
    for name, value in islice(namespace.items(), VISITS):
        if valid_name(name) and name not in ("In", "Out", "get_ipython", "exit", "quit", "open"):
            queue.append(([name], value, False))
    if len(namespace) > VISITS:
        truncated.add("many variables")
    visits = 0
    while queue:
        route, value, inside = queue.popleft()
        visits += 1
        if id(value) in seen:
            continue
        if type(value) not in (int, float, bool):
            seen.add(id(value))
        name = label(route)
        try:
            item = describe(name, value)
            # A wrapper is saved whole. Its parts are also listed, but not the wrappers within it.
            wrapper = bool(item) and item["format"] == "model" and is_local(type(value)) and fields(value) is not None
            if wrapper and inside and is_predictor(value) and not is_module(value):
                item = None
            if item:
                if len(route) > 1:
                    item["route"] = route
                    if item["format"] == "json":
                        item["group"] = "Training"
                found.append(item)
                if len(found) >= LIMIT:
                    truncated.add("many objects")
                    break
                if not wrapper or is_module(value):
                    continue
            for step, child in children(value, truncated):
                if len(route) > DEPTH or visits + len(queue) >= VISITS:
                    truncated.add("deep or large containers")
                    break
                queue.append((route + [step], child, inside or wrapper))
        except Exception:
            # A broken estimator must not hide the rest of the session.
            if warnings is not None and len(warnings) < 5 and any(
                    c.__name__ in ("Module", "Model", "Optimizer", "Booster") for c in type(value).__mro__):
                warnings.append("Could not inspect " + name)
    if truncated and warnings is not None:
        warnings.append("Discovery limited by " + ", ".join(sorted(truncated)) +
                        ". Assign missing objects to public notebook variables and save again.")
    # Include small preprocessing vectors alongside a model in the same wrapper.
    parents = set()
    for item in found:
        if item["group"] == "Models" and "route" in item:
            route = item["route"]
            parents.update(label(route[:n]) for n in range(1, len(route)))
    for item in found:
        route = item.get("route")
        if (route and item["group"] == "Arrays" and route[-1][1] in STATS
                and item["size"] <= 1024**2 and label(route[:-1]) in parents):
            item["group"] = "Training"
        yield item


def location(namespace, route, create=False):
    """Walk structured steps, never Python expressions. Stage missing parents until success."""
    parent, key = namespace, route[0]
    attach = None
    for step, child in route[1:]:
        current = lookup(parent, key)
        if current is None and create:
            current = {"attr": types.SimpleNamespace, "key": dict, "index": list}[step]()
            if attach is None:
                attach = (parent, key, current)
            else:
                assign(parent, key, current)
        if step == "attr":
            parent = fields(current)
            if parent is None or any(isinstance(vars(base).get(child), property) for base in type(current).__mro__):
                raise ValueError("Expected a writable instance field")
        elif step == "key" and type(current) in MAPPINGS:
            parent = current
        elif step == "index" and type(current) in (list, tuple):
            parent = current
        else:
            raise ValueError("Container changed or missing. Check the setup cell")
        key = child
    return parent, key, attach


def lookup(parent, key):
    if type(parent) in (list, tuple):
        return parent[key] if key < len(parent) else None
    return parent.get(key)


def assign(parent, key, value):
    if type(parent) is tuple:
        if parent[key] is not value:
            raise ValueError("Cannot replace a tuple element. Restore into a fresh namespace")
        return
    if type(parent) is list and key >= len(parent):
        parent.extend([None] * (key + 1 - len(parent)))
    parent[key] = value


suffixes = dict(torch="pt", optimizer="pt", scheduler="pt", keras="keras", xgboost="ubj",
                tensor="pt", weights="pt", booster="ubj",
                model="zip", skops="skops", joblib="joblib", parquet="parquet", csv="csv",
                npy="npy", json="json", history="json", metrics="json", rng="json", generator="json")

# Plain instructions for clients reading manifest.json. The extension never executes them.
loaders = {
    "rng": "Restore global random streams last, after loading models and training state.",
    "generator": "Assign the saved state to the matching NumPy bit generator, then use numpy.random.Generator.",
    "metrics": "Read the training history as JSON.",
    "model": "Unzip it. RELOAD.md explains how to reload the model, source.py has its code and weights.pt its weights.",
    "weights": "Load with torch.load(path, map_location='cpu', weights_only=True), then call model.load_state_dict(weights).",
    "tensor": "torch.load(path, map_location='cpu', weights_only=True)",
    "booster": "Create an xgboost.Booster and call load_model(path).",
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


def torch_layout(value):
    """Only reconstruct exact, parameter-compatible built-ins, never user classes."""
    import torch.nn as nn
    if type(value) is nn.Linear:
        return ["Linear"]
    if type(value) is not nn.Sequential or len(value) > 128:
        return
    layers = []
    for i, (name, layer) in enumerate(value._modules.items()):
        if name != str(i) or type(layer) not in (nn.Linear, nn.ReLU, nn.Sigmoid, nn.Tanh, nn.Identity):
            return
        layers.append(type(layer).__name__)
    return layers


def build_torch(item, state):
    from torch import nn
    layout = item.get("layout")
    if not layout or len(layout) > 128 or item["kind"] not in ("Linear", "Sequential"):
        return
    single = item["kind"] == "Linear"
    if single and layout != ["Linear"]:
        return
    layers = []
    for i, kind in enumerate(layout):
        prefix = "" if single else str(i) + "."
        if kind == "Linear":
            weight = state[prefix + "weight"]
            out_features, in_features = weight.shape
            # Use the saved storage without initializing a second copy or advancing the RNG.
            layer = nn.Linear(in_features, out_features, prefix + "bias" in state, device="meta", dtype=weight.dtype)
        else:
            layer = {"ReLU": nn.ReLU, "Sigmoid": nn.Sigmoid, "Tanh": nn.Tanh, "Identity": nn.Identity}[kind]()
        layers.append(layer)
    target = layers[0] if single else nn.Sequential(*layers)
    target.load_state_dict(state, assign=True)
    return target.eval()


# Also saved inside every model zip as load_model.py, so a model can be reloaded without this extension.
LOADER = '''"""Reload a model saved by Colab-Style Forms.

    from load_model import load
    model = load("object-0.zip")

Only open files you trust: model.pkl contains code.
"""
import io
import pickle
import re
import sys
import types
import zipfile


def from_source(text, filename):
    """Use the classes in source.py with the data in model.pkl. Compiled code only fits one Python version."""
    scope = {"__name__": "__main__"}
    exec(compile(text, filename, "exec"), scope)
    defined = {k: v for k, v in scope.items() if getattr(v, "__module__", None) == "__main__"}

    def make_class(constructor, name, *args):
        if not isinstance(defined.get(name), type):
            raise ValueError(f"source.py has no class {name}")
        return defined[name]

    def make_function(code, scope, name, *args):
        if isinstance(defined.get(name), types.FunctionType):
            return defined[name]

        def unavailable(*args, **kwargs):
            raise RuntimeError(f"The source of {name} was not saved. Use the Python version that saved this model.")
        return unavailable

    def fill_globals(function, state):
        for name, value in state[1].get("__globals__", {}).items():
            scope.setdefault(name, value)  # Values that could not be written in source.py

    return dict(_make_skeleton_class=make_class, _make_skeleton_enum=lambda bases, name, *args: make_class(None, name),
                _make_function=make_function, _function_setstate=fill_globals, _class_setstate=lambda cls, state: cls,
                _builtin_type=lambda name: (lambda *args: None) if name == "CodeType" else getattr(types, name))


def load(path):
    """Use the copy as it is on the same Python version, otherwise rebuild its classes from source.py."""
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        notes = archive.read("RELOAD.md").decode() if "RELOAD.md" in names else ""
        source = archive.read("source.py").decode() if "source.py" in names else ""
    version = re.search(r"with Python (\\d+)\\.(\\d+)", notes)
    if version is None or tuple(map(int, version.groups())) == sys.version_info[:2]:
        try:
            return read(path, {})
        except Exception:
            if not source:
                raise
    return read(path, from_source(source, f"{path}/source.py"))


def read(path, replace):
    with zipfile.ZipFile(path) as archive:
        names, tensors, cache = archive.namelist(), {}, {}
        for name in ("weights.pt", "extra.pt"):
            if name in names:
                import torch
                with archive.open(name) as stream:
                    tensors.update(torch.load(stream, map_location="cpu", weights_only=True))

        def usable(device):
            import torch
            kind = device.split(":")[0]
            if kind == "cuda" and not torch.cuda.is_available() or kind == "mps" and not torch.backends.mps.is_available():
                return "cpu"
            return device

        class Reader(pickle.Unpickler):
            def find_class(self, module, name):
                if name in replace and module.split(".")[-1] == "cloudpickle":
                    return replace[name]
                return super().find_class(module, name)

            def persistent_load(self, key):
                import torch
                if key[0] == "device":
                    return torch.device(usable(key[1]))
                _, name, device, grad, parameter = key
                if name not in cache:
                    tensor = tensors[name].to(usable(device))
                    cache[name] = torch.nn.Parameter(tensor, grad) if parameter else tensor.requires_grad_(grad)
                return cache[name]

        with archive.open("model.pkl") as stream:
            model = Reader(stream).load()
        if "model.keras" in names:
            import tempfile
            import keras
            with tempfile.TemporaryDirectory() as folder:
                return keras.models.load_model(archive.extract("model.keras", folder), custom_objects=model)
    return model
'''
exec(LOADER, globals())

CODE_LIMIT = 1024**3


SECRET_NAME = re.compile(r"secret|passw|pwd|pass_?(phrase|code)|credential|api_?key|access_?key|private_?key|auth(?!or)", re.I)
SECRET_VALUE = re.compile(r"(sk-|[sr]k_(live|test)_|hf_|gh[pousr]_|github_pat_|glpat-|xox[a-z]-|AKIA|AIza|eyJ)[\w.-]{12,}|-----BEGIN |://[^/\s:@]*:[^/\s@]+@")


def is_secret(name, value):
    """Runtime secrets must not reach the readable files. Numbers such as max_tokens are fine."""
    if type(value) is dict:
        return any(is_secret(f"{name}.{k}", v) or is_secret("", k) for k, v in value.items())
    if type(value) in (list, tuple, set):
        return any(is_secret(name, v) for v in value)
    if type(value) not in (str, bytes) or not value:
        return False
    text = value if type(value) is str else value.decode("latin-1")
    return bool(SECRET_NAME.search(name) or SECRET_VALUE.search(text)
                or (re.search("token", name, re.I) and len(text) >= 16)
                or (len(text) >= 8 and any(v == text for k, v in os.environ.items()
                                           if SECRET_NAME.search(k) or "TOKEN" in k.upper())))


def is_plain(value):
    """Only literals. The repr of any other object could print fields the secret check never saw."""
    if type(value) is dict:
        return all(is_plain(k) and is_plain(v) for k, v in value.items())
    if type(value) in (list, tuple):
        return all(map(is_plain, value))
    return type(value) in (int, float, bool, str, type(None))


def code_values(function):
    """Globals, defaults and closure values used by a function and the functions inside it."""
    stack, names = [function.__code__], set()
    while stack:
        code = stack.pop()
        names.update(code.co_names)
        stack.extend(c for c in code.co_consts if isinstance(c, types.CodeType))
    values = [(n, function.__globals__[n]) for n in names if n in function.__globals__]
    for name, cell in zip(function.__code__.co_freevars, function.__closure__ or ()):
        try:
            values.append((name, cell.cell_contents))
        except ValueError:
            pass  # Not assigned yet
    count = function.__code__.co_argcount
    defaults = function.__defaults__ or ()
    values += zip(function.__code__.co_varnames[count - len(defaults):count], defaults)
    return values + list((function.__kwdefaults__ or {}).items())


def local_source(obj):
    """Source of a notebook or project function or class. inspect can't read classes typed in a notebook."""
    try:
        if not isinstance(obj, type):
            return inspect.getsource(obj)
        lines = []
        for member in vars(obj).values():
            member = getattr(member, "__func__", getattr(member, "fget", member))
            code = getattr(member, "__code__", None)
            if code:
                lines = linecache.getlines(code.co_filename)
                for start in range(min(code.co_firstlineno, len(lines)) - 1, -1, -1):
                    if re.match(r"\s*class\s+" + obj.__name__ + r"\b", lines[start]):
                        block = inspect.getblock(lines[start:])
                        while start and lines[start - 1].lstrip().startswith("@"):
                            start -= 1
                            block.insert(0, lines[start])
                        return "".join(block)
        text = inspect.getsource(obj)  # Python 3.13 can return unrelated lines for a class without a file
        return text if re.search(r"^\s*class\s+" + obj.__name__ + r"\b", text, re.M) else None
    except (OSError, TypeError, SyntaxError, IndentationError):
        return


def outside_names(text):
    """Names the code takes from the notebook, without its own local variables."""
    try:
        stack = [symtable.symtable(text, "source", "exec")]
    except SyntaxError:
        return []
    names = {}
    while stack:
        table = stack.pop()
        stack.extend(table.get_children())
        for symbol in table.get_symbols():
            if symbol.is_referenced() and (symbol.is_global() or table.get_type() == "module") and not (
                    table.get_type() == "module" and symbol.is_assigned()):
                names[symbol.get_name()] = None
    return sorted(names)


def collect_source(roots):
    """Follow the names used by the model's code to its helpers, constants and imports."""
    imports, constants, blocks, missing, seen, hidden = {}, {}, [], set(), set(), set()

    def visit(obj):
        # Methods come with their class. Classes built inside a function still need their own copy.
        outer = obj.__qualname__.split(".")[:-1]
        if id(obj) in seen or not is_local(obj) or obj.__name__ == "<lambda>" or (outer and outer[-1] != "<locals>"):
            return
        seen.add(id(obj))
        for member in [obj, *(vars(obj).values() if isinstance(obj, type) else ())]:
            member = getattr(member, "__func__", member)
            for function in (member, *(getattr(member, f, None) for f in ("fget", "fset", "fdel"))):
                if isinstance(function, types.FunctionType):
                    hidden.update(n for n, v in code_values(function) if is_secret(n, v))
        text = local_source(obj)
        if not text:
            missing.add(obj.__name__)
            return
        text = inspect.cleandoc("\n" + text) if text[:1].isspace() else text
        scope = getattr(obj, "__globals__", None) or vars(sys.modules.get(obj.__module__, types))
        for name in outside_names(text):
            if name not in scope:
                continue
            value = scope[name]
            if isinstance(value, types.ModuleType):
                imports[name] = f"import {value.__name__}" + ("" if value.__name__ == name else f" as {name}")
            elif isinstance(value, (type, types.FunctionType, types.BuiltinFunctionType)) or (
                    callable(value) and hasattr(value, "__qualname__")):
                module = getattr(value, "__module__", None)
                if isinstance(value, (type, types.FunctionType)) and is_local(value):
                    visit(value)
                elif module and "." not in value.__qualname__ and module != "builtins":
                    real = value.__name__
                    while "." in module and any(part.startswith("_") for part in module.split(".")):
                        # Prefer the public import, sklearn.ensemble over sklearn.ensemble._forest
                        parent = module.rpartition(".")[0]
                        if getattr(sys.modules.get(parent), real, None) is not value:
                            break
                        module = parent
                    imports[name] = f"from {module} import {real}" + ("" if real == name else f" as {name}")
            elif is_secret(name, value):
                hidden.add(name)
                constants[name] = f"{name} = None  # Private value left out"
            else:
                try:
                    text_value = repr(value)
                    if len(text_value) > 4000 or ast.literal_eval(text_value) != value:
                        raise ValueError
                    constants[name] = f"{name} = {text_value}"
                except Exception:
                    missing.add(name)
        blocks.append(text.rstrip() + "\n")

    for root in roots:
        visit(root)
    if not blocks:
        return "", hidden
    note = ["# Defined elsewhere, see source.ipynb in the run folder: " + ", ".join(sorted(missing)) + "\n"] if missing else []
    head = sorted(imports.values()) + [""] + list(constants.values()) + note
    return "\n".join(head).strip() + "\n\n\n" + "\n\n".join(blocks), hidden


def parts(value):
    """Readable names for the tensors and arrays held by a model or its wrapper."""
    torch, numpy = sys.modules.get("torch"), sys.modules.get("numpy")
    tensors, arrays, classes, seen, facts = {}, {}, [], set(), dict(settings={}, layers={}, hidden=set())
    queue = deque([("", value)])
    while queue and len(seen) < VISITS:
        name, obj = queue.popleft()
        if id(obj) in seen:
            continue
        seen.add(id(obj))
        prefix = name + "." if name else ""
        if is_local(type(obj)):
            classes.append(type(obj))
            for key, setting in (fields(obj) or {}).items():
                # Check every field, even those too long or private to list, so the warning is complete.
                if is_secret(key, setting):
                    facts["hidden"].add(prefix + key)
                elif (not key.startswith("_") and setting is not None and is_plain(setting)
                        and len(facts["settings"]) < 200 and len(repr(setting)) < 400):
                    facts["settings"][prefix + key] = setting
        if is_module(obj):
            if len(facts["layers"]) < 20:
                facts["layers"][name] = repr(obj)[:20000]
            for source in (obj.named_parameters, obj.named_buffers):
                for key, tensor in source(remove_duplicate=False):
                    tensors[prefix + key] = tensor
            classes.extend(type(m) for m in obj.modules())
        elif torch is not None and isinstance(obj, torch.Tensor):
            tensors[name or "tensor"] = obj
        elif numpy is not None and type(obj) is numpy.ndarray:
            if not obj.dtype.hasobject and obj.nbytes <= 64 * 1024**2:
                arrays[name or "array"] = obj
        elif name.count(".") < DEPTH:
            data = enumerate(obj) if type(obj) in (list, tuple) else (
                obj if type(obj) in MAPPINGS else fields(obj) or {}).items()
            queue.extend((prefix + str(key), child) for key, child in islice(data, WIDTH))
    return tensors, arrays, classes, facts


def freeze(value, names, sources, stream):
    """Pickle the object with its notebook code. Tensors go to a separate, code-free file."""
    try:
        import cloudpickle
    except ImportError:
        try:
            from joblib.externals import cloudpickle
        except ImportError:
            raise ValueError("run %pip install cloudpickle and save again") from None
    torch, tensors, keep = sys.modules.get("torch"), {}, []
    used = set(names.values())
    total = 0

    def grow(n):
        nonlocal total
        total += n
        if total > CODE_LIMIT:
            raise ValueError("the object holds more than 1 GB, perhaps its training data")

    class Limited:
        def write(self, data):
            grow(memoryview(data).nbytes)
            return stream.write(data)

    class Writer(cloudpickle.Pickler):
        def persistent_id(self, obj):
            if torch is None:
                return
            if type(obj) is torch.device:
                return "device", str(obj)
            if (type(obj) not in (torch.Tensor, torch.nn.Parameter) or obj.layout is not torch.strided
                    or obj.is_quantized or obj.device.type == "meta"):
                return
            name = names.get(id(obj))
            if name is None:
                name = next(f"tensor.{i}" for i in range(len(used), 10**9) if f"tensor.{i}" not in used)
                names[id(obj)] = name
                used.add(name)
                keep.append(obj)
            if name not in tensors:
                tensors[name] = portable(obj)
                grow(0 if type(obj) is torch.nn.Parameter else obj.numel() * obj.element_size())
            return "tensor", name, str(obj.device), bool(obj.requires_grad and obj.is_leaf), type(obj) is torch.nn.Parameter

        def reducer_override(self, obj):
            result = super().reducer_override(obj)
            if result is not NotImplemented and isinstance(obj, (type, types.FunctionType)):
                sources.append(obj)
            return result

    registered = []
    for name, module in list(sys.modules.items()):
        # Include code from the user's own .py files, which a new machine won't have.
        if (name != "__main__" and isinstance(module, types.ModuleType) and getattr(module, "__file__", None)
                and is_local(types.SimpleNamespace(__module__=name))
                and name not in cloudpickle.list_registry_pickle_by_value()):
            cloudpickle.register_pickle_by_value(module)
            registered.append(module)
    try:
        Writer(Limited()).dump(value)
    finally:
        for module in registered:
            cloudpickle.unregister_pickle_by_value(module)
    return tensors


def portable(tensor):
    """A CPU copy. Cloning keeps a small slice from dragging its whole storage into the file."""
    tensor = tensor.detach().cpu()
    whole = tensor.untyped_storage().nbytes() == tensor.numel() * tensor.element_size()
    return tensor if whole else tensor.clone()


def save_bundle(item, value, path):
    """One zip with weights, source, reload notes and, when possible, a ready-to-load copy."""
    module, keras = is_module(value), is_keras(value)
    if keras:
        payload = keras_custom(value)
        tensors, arrays, classes, state = {}, {}, list(payload.values()), {}
        facts = dict(settings={}, layers={}, hidden=set())
    else:
        payload = value
        tensors, arrays, classes, facts = parts(value)
        state = value.state_dict() if module else tensors
        state = {k: portable(v) if hasattr(v, "detach") else v for k, v in state.items()}
    names = {}
    for name, tensor in tensors.items():
        names.setdefault(id(tensor), name)
    native = path.with_suffix(".keras")
    captured, frozen, note = [], {}, None
    copy = path.with_suffix(".tmp")
    try:
        if keras:
            value.save(str(native))
        try:
            with copy.open("wb") as stream:
                frozen = freeze(payload, names, captured, stream)
        except Exception as exc:
            if not state and not arrays and not keras:
                raise
            note = f"weights and code saved, but reloading needs your code first ({str(exc)[:160]})"
        source, hidden = collect_source([*dict.fromkeys([*classes, *captured])])
        if not source and "_forms_source" in vars(type(value)):
            source = type(value)._forms_source  # Saved again after a restore
        weights = state
        extra = {k: v for k, v in frozen.items() if k not in weights}
        with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED, allowZip64=True) as archive:
            def add(name, write):
                with archive.open(name, "w", force_zip64=True) as stream:
                    write(stream)
            if weights:
                add("weights.pt", lambda f: sys.modules["torch"].save(weights, f))
            if extra:
                add("extra.pt", lambda f: sys.modules["torch"].save(extra, f))
            if arrays:
                add("arrays.npz", lambda f: sys.modules["numpy"].savez(f, **arrays))
            if keras:
                archive.write(native, "model.keras")
            if source:
                archive.writestr("source.py", source, zipfile.ZIP_DEFLATED)
            if note is None:
                archive.write(copy, "model.pkl", zipfile.ZIP_DEFLATED, 1)
                archive.writestr("load_model.py", LOADER, zipfile.ZIP_DEFLATED)
            archive.writestr("RELOAD.md", reload_notes(path.name, item, value, weights, arrays, facts, source, note),
                             zipfile.ZIP_DEFLATED)
    finally:
        copy.unlink(missing_ok=True)
        native.unlink(missing_ok=True)
    item["auto"] = note is None
    hidden |= facts["hidden"]
    if hidden and note is None:
        return "model.pkl may contain the private values of " + ", ".join(sorted(hidden)) + ". Don't share it"
    return note


def reload_notes(file, item, value, weights, arrays, facts, source, note):
    cls, module, settings = type(value).__name__, is_module(value), facts["settings"]
    versions = [f"{m} {sys.modules[m].__version__}" for m in ("torch", "numpy", "sklearn", "xgboost", "lightgbm", "catboost", "statsmodels", "keras")
                if hasattr(sys.modules.get(m), "__version__")]
    lines = [f"# {item['name']} ({cls})", "", "Saved by Colab-Style Forms with Python " +
             ", ".join([sys.version.split()[0], *versions]) + ".", ""]
    if note is None:
        lines += ["## Quick reload", "", "Unzip `load_model.py`, then run this. Only do it for files you trust, since `model.pkl` contains code.",
                  "", "```python", "from load_model import load", f"model = load('{file}')", "```", ""]
    lines += ["## Rebuild it from code and weights", "", "This keeps working if a library upgrade breaks the quick reload.", ""]
    if source:
        lines.append("- `source.py`: the model's classes, helpers, constants and imports.")
    if weights:
        lines.append("- `weights.pt`: " + ("the state dictionary." if module else "every tensor, named by its attribute path."))
    if is_keras(value):
        lines.append("- `model.keras`: the native Keras file. Pass the classes in `source.py` as `custom_objects`.")
    if arrays:
        lines.append("- `arrays.npz`: NumPy arrays such as scaling values, named by their attribute path.")
    lines.append(f"- `source.ipynb`, next to `{file}`: the whole notebook, including how the model was created and trained.")
    if module:
        lines += ["", "```python", "import torch", *(["from source import " + cls] if source and is_local(type(value)) else []),
                  f"model = {cls}(...)  # same arguments as in the notebook, see the settings and layers below",
                  "model.load_state_dict(torch.load('weights.pt', map_location='cpu', weights_only=True))", "model.eval()", "```"]
    if settings:
        lines += ["", "## Settings", "", *(f"- `{k}` = `{v!r}`" for k, v in settings.items())]
    shapes = [f"- `{k}`: {' × '.join(map(str, v.shape)) or 'scalar'}" for k, v in {**weights, **arrays}.items() if hasattr(v, "shape")]
    if facts["layers"]:
        lines += ["", "## Layers"]
        for name, text in facts["layers"].items():
            lines += ["", *([f"`{name}`", ""] if name else []), "```", text, "```"]
    if shapes:
        lines += ["", "## Shapes", "", *shapes[:500]]
    return "\n".join(lines) + "\n"


def check_xgboost(stream):
    """Older versions load newer models without an error, then predict wrong values."""
    tail = b""
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        data = tail + chunk
        tail = data[-32:]
        for match in re.finditer(rb"version\[#L\0{7}\x03[iU](.)[iU](.)[iU](.)", data, re.S):
            import xgboost
            saved = [part[0] for part in match.groups()]
            if saved[:2] > [int(n) for n in re.findall(r"\d+", xgboost.__version__)[:2]]:
                raise ValueError(f"Saved with XGBoost {'.'.join(map(str, saved))}. Version {xgboost.__version__} here can load it but predict "
                                 "wrong values. Update xgboost, restart the kernel and restore again")


def restore_bundle(item, path, target):
    if is_module(target) and not is_keras(target):
        if type(target).__name__ != item["kind"] or not item.get("architecture"):
            raise ValueError("Cannot verify the existing model. Restore into an empty variable in a fresh kernel")
        if architecture(target) != item["architecture"]:
            raise ValueError("The model architecture or forward code changed. Restore in a fresh kernel")
        import torch
        with zipfile.ZipFile(path) as archive:
            with archive.open("weights.pt") as stream:
                state = torch.load(stream, map_location="cpu", weights_only=True)
        if same_shapes(state, target.state_dict()):
            target.load_state_dict(state)  # The object exists, so no saved code has to run.
            return target
        raise ValueError("The model architecture differs from this checkpoint")
    if not item.get("auto"):
        raise ValueError(f"Run the setup cell that creates {item['name']} ({item['kind']}) first, or follow RELOAD.md in {item['file']}")
    with zipfile.ZipFile(path) as archive:
        if "model.pkl" in archive.namelist():
            with archive.open("model.pkl") as stream:
                check_xgboost(stream)
    try:
        restored = load(path)
        if is_local(type(restored)):
            with zipfile.ZipFile(path) as archive:
                if "source.py" in archive.namelist():
                    type(restored)._forms_source = archive.read("source.py").decode()
        return restored
    except Exception as exc:
        with zipfile.ZipFile(path) as archive:
            saved = re.findall(r"\b(\w+) (\d[\w.+]*)", archive.read("RELOAD.md").decode().partition("with Python ")[2].split("\n")[0])
        differ = [f"{name} {version}" for name, version in ((n, v.rstrip(".")) for n, v in saved)
                  if name in sys.modules and getattr(sys.modules[name], "__version__", version) != version]
        if differ:
            raise ValueError("Saved with " + ", ".join(differ) + ". Install the same version, restart the kernel and restore again "
                             f"({type(exc).__name__} {str(exc)[:80]})") from exc
        raise ValueError(f"{type(exc).__name__} {str(exc)[:120]}. Rebuild it with RELOAD.md in {item['file']}") from exc


def architecture(model):
    """Conservative in-place compatibility check. Ignore source locations and parameter values."""
    digest = hashlib.sha256()
    methods = set()
    for path, layer in model.named_modules(remove_duplicate=False):
        cls = type(layer)
        digest.update(repr((path, cls.__module__, cls.__qualname__, layer.extra_repr())).encode())
        if cls in methods:
            continue
        methods.add(cls)
        for base in cls.__mro__:
            if not is_local(base):
                continue
            for name, fn in sorted(vars(base).items()):
                if isinstance(fn, (classmethod, staticmethod)):
                    fn = fn.__func__
                if not inspect.isfunction(fn):
                    continue
                try:
                    body = ast.dump(ast.parse(textwrap.dedent(inspect.getsource(fn))))
                except (OSError, TypeError, SyntaxError):
                    code = fn.__code__
                    body = repr((sys.version_info[:2], code.co_code, code.co_names, code.co_consts))
                digest.update((name + body).encode())
    return digest.hexdigest()


def same_shapes(state, current):
    return state.keys() == current.keys() and all(
        getattr(v, "shape", None) == getattr(current[k], "shape", None) for k, v in state.items())


RNG_NAME = "Random generator state"


def random_state():
    import random
    states = {"python": random.getstate()}
    if "numpy" in sys.modules:
        import numpy as np
        kind, keys, pos, cached, sample = np.random.get_state()
        states["numpy"] = [kind, keys.tolist(), pos, cached, sample]
    if "torch" in sys.modules:
        import torch
        states["torch"] = torch.get_rng_state().tolist()
        if torch.cuda.is_initialized():
            states["cuda"] = [s.tolist() for s in torch.cuda.get_rng_state_all()]
    return states


def restore_random(states):
    import random
    version, keys, sample = states["python"]
    python_state = (version, tuple(keys), sample)
    random.Random().setstate(python_state)
    if "numpy" in states:
        import numpy as np
        np.random.RandomState().set_state(tuple(states["numpy"]))
    if "torch" in states:
        import torch
        cpu = torch.tensor(states["torch"], dtype=torch.uint8, device="cpu")
        torch.Generator(device="cpu").set_state(cpu)
        if "cuda" in states and len(states["cuda"]) != torch.cuda.device_count():
            raise ValueError("CUDA device count changed. Random streams were left unchanged")
    if "cuda" in states:
        devices = [torch.tensor(s, dtype=torch.uint8, device="cpu") for s in states["cuda"]]
        for i, state in enumerate(devices):
            torch.Generator(device="cuda:" + str(i)).set_state(state)
        torch.cuda.set_rng_state_all(devices)
    if "torch" in states:
        torch.set_rng_state(cpu)
    if "numpy" in states:
        np.random.set_state(tuple(states["numpy"]))
    random.setstate(python_state)


def save(item, value, path):
    fmt = item["format"]
    if fmt == "model":
        if is_module(value) and not is_keras(value):
            item["architecture"] = architecture(value)
        return save_bundle(item, value, path)
    if fmt in ("torch", "optimizer", "scheduler"):
        import torch
        torch.save(value.state_dict(), path)
        if fmt == "torch":
            layout = torch_layout(value)
            if layout:
                item["layout"] = layout
    elif fmt == "weights":
        import torch
        torch.save(value, path)
    elif fmt == "tensor":
        import torch
        torch.save(value.detach().cpu().clone(), path)
    elif fmt == "booster":
        value.save_model(str(path))
    elif fmt == "keras":
        value.save(str(path))
    elif fmt == "xgboost":
        value.get_booster().save_model(str(path))
    elif fmt == "skops":
        import skops.io
        skops.io.dump(value, path)
        if skops.io.get_untrusted_types(file=path):
            # skops would refuse to load these, for example notebook code inside a Pipeline.
            path.unlink()
            item["format"] = "model"
            return save_bundle(item, value, path.with_suffix(".zip"))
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
    elif fmt == "generator":
        path.write_text(json.dumps(value.bit_generator.state), encoding="utf-8")
    elif fmt in ("json", "metrics", "rng"):
        path.write_text(json.dumps(value, allow_nan=False), encoding="utf-8")


def restore(item, path, target):
    fmt, name = item["format"], item["name"]
    if fmt == "model":
        return restore_bundle(item, path, target)
    if fmt in ("torch", "optimizer", "scheduler"):
        import torch
        if target is None and fmt == "torch" and item.get("layout"):
            built = build_torch(item, torch.load(path, map_location="cpu", weights_only=True))
            if built is not None:
                return built
        if target is None or type(target).__name__ != item["kind"]:
            raise ValueError(f"Run the setup cell that creates {name} ({item['kind']}) first")
        state = torch.load(path, map_location="cpu", weights_only=True)
        if fmt == "torch":
            if item.get("layout") and torch_layout(target) != item["layout"]:
                raise ValueError("The model architecture differs from this checkpoint")
            if not same_shapes(state, target.state_dict()):
                raise ValueError("The model architecture differs from this checkpoint")
        target.load_state_dict(state)
        return target
    if fmt == "weights":
        import torch
        weights = torch.load(path, map_location="cpu", weights_only=True)
        if not is_weights(weights):
            raise ValueError("Invalid state dictionary")
        return weights
    if fmt == "tensor":
        import torch
        result = torch.load(path, map_location="cpu", weights_only=True)
        if not isinstance(result, torch.Tensor):
            raise ValueError("Expected tensor")
        return result
    if fmt in ("booster", "xgboost"):
        with path.open("rb") as stream:
            check_xgboost(stream)
    if fmt == "booster":
        import xgboost as xgb
        result = xgb.Booster()
        result.load_model(str(path))
        return result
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
    if fmt == "generator":
        import numpy as np
        kind = {"PCG64": np.random.PCG64, "PCG64DXSM": np.random.PCG64DXSM}[item["kind"]]
        bit = kind()
        bit.state = json.loads(path.read_text(encoding="utf-8"))
        return np.random.Generator(bit)
    if fmt in ("json", "history", "metrics", "rng"):
        return json.loads(path.read_text(encoding="utf-8"))
    raise ValueError("Unsupported format")


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as stream:
        for data in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(data)
    return checksum.hexdigest()


def transfer(request, namespace):
    """Keep transient files in a private directory on the connected kernel."""
    action, session = request["action"], request["session"]
    if not re.fullmatch(r"[a-f0-9]{32}", session):
        raise ValueError("Invalid transfer ID")
    key = "_colab_forms_" + session
    if action == "begin":
        if key in namespace:
            raise ValueError("Transfer already exists")
        temp = tempfile.TemporaryDirectory(prefix="colab-forms-")
        temp.dispatch = dispatch
        namespace[key] = temp
        return True
    if action == "end":
        temp = namespace.pop(key, None)
        if temp is not None:
            temp.cleanup()
        return True
    if key not in namespace:
        raise ValueError("Transfer expired. Reconnect the kernel and try again.")
    folder = Path(namespace[key].name)
    if action in ("save", "restore"):
        return objects(request, namespace, folder)
    name = request["file"]
    if not re.fullmatch(r"object-\d+\.[a-z0-9]+", name):
        raise ValueError("Invalid transfer filename")
    path = folder / name
    if path.is_symlink():
        raise ValueError("Linked files are unsupported")
    offset = request["offset"]
    if type(offset) is not int or offset < 0:
        raise ValueError("Invalid offset")
    if action == "read":
        with path.open("rb") as stream:
            stream.seek(offset)
            data = stream.read(min(max(0, request["length"]), 1536 * 1024))
        return base64.b64encode(data).decode("ascii")
    if action == "write":
        data = base64.b64decode(request["data"], validate=True)
        if len(data) > 1536 * 1024:
            raise ValueError("Block too large")
        with path.open("r+b" if path.exists() else "x+b") as stream:
            length = stream.seek(0, 2)
            if offset > length:
                raise ValueError("Out-of-order transfer")
            # A lost acknowledgement can cause a repeat at a smaller block size.
            stream.seek(offset)
            overlap = min(length - offset, len(data))
            if stream.read(overlap) != data[:overlap]:
                raise ValueError("Conflicting transfer retry")
            return overlap + stream.write(data[overlap:])
    raise ValueError("Unknown transfer action")


def run(request, namespace):
    action = request["action"]
    if action == "scan":
        warnings = []
        items = list(scan(namespace, warnings))
        if any(i["group"] == "Models" for i in items):
            items.append(dict(name=RNG_NAME, group="Training", format="rng", kind="Python, NumPy and PyTorch when active"))
        return dict(items=items, warnings=warnings)
    if "session" in request:
        return transfer(request, namespace)
    folder = Path(request["folder"])
    if action == "probe":
        try:
            return (folder / request["marker"]).is_file()
        except OSError:
            return False
    if not (folder / request["marker"]).is_file():
        raise ValueError("The kernel lost access to the run folder. Try again.")
    return objects(request, namespace, folder)


def objects(request, namespace, folder):
    action = request["action"]
    result = dict(items=[], warnings=[], versions={"python": sys.version.split()[0]})
    for module in ("torch", "sklearn", "numpy", "pandas", "keras", "tensorflow", "xgboost", "skops",
                   "lightgbm", "catboost", "statsmodels", "cloudpickle"):
        if module in sys.modules:
            result["versions"][module] = str(getattr(sys.modules[module], "__version__", "?"))
    # Capture streams before serialization and restore them last, after model construction.
    ordered = sorted(request["items"], key=lambda it: it["format"] == "rng", reverse=action == "save")
    loaded_wrappers = set()
    for i, item in enumerate(ordered):
        name, fmt = item["name"], item["format"]
        try:
            if fmt == "rng":
                if name != RNG_NAME or "route" in item:
                    raise ValueError("Invalid random state")
                value = random_state() if action == "save" else None
                route = [name]
            else:
                route = item.get("route", [name])
                if not isinstance(route, list) or not route or label(route) != name:
                    raise ValueError("Invalid variable path")
                parent, key, attach = location(namespace, route, action == "restore")
                value = lookup(parent, key)
            if action == "save":
                updated = dict(item) if fmt == "rng" else describe(name, value)
                if not updated or updated["format"] != fmt or updated["kind"] != item["kind"]:
                    raise ValueError("Variable changed. Choose it again.")
                if len(route) > 1:
                    updated.update(route=route, group=item["group"])
                file = f"object-{i}.{suffixes[fmt]}"
                path = folder / file
                note = save(updated, value, path)
                fmt = updated["format"]
                path = folder / f"object-{i}.{suffixes[fmt]}"
                saved = dict(updated, file=path.name, load=loaders[fmt], size=path.stat().st_size)
                if note:
                    result["warnings"].append(name + " · " + note)
                if "layout" in saved:
                    saved["load"] += " Built-in layers in order: " + ", ".join(saved["layout"]) + "."
                saved["sha256"] = digest(path)
                result["items"].append(saved)
            elif action == "restore":
                if item["group"] == "Training" and fmt in ("optimizer", "scheduler", "json", "rng") and result["warnings"]:
                    raise ValueError("Skipped training state after an earlier restore error")
                file = item["file"]
                if not re.fullmatch(r"object-\d+\." + suffixes[fmt], file):
                    raise ValueError("Unexpected filename")
                path = folder / file
                if path.is_symlink() or not path.is_file() or path.stat().st_size != item["size"]:
                    raise ValueError("File missing or changed")
                if ("session" in request or "sha256" in item) and digest(path) != item.get("sha256"):
                    raise ValueError("File changed (checksum mismatch)")
                # The full wrapper already supplied this child, including non-persistent
                # buffers and tied weights. Don't overwrite it with its standalone export.
                if value is not None and any(label(route[:n]) in loaded_wrappers for n in range(1, len(route))):
                    result["items"].append(item)
                    continue
                restored = restore(item, path, value)
                if fmt == "rng":
                    restore_random(restored)
                else:
                    assign(parent, key, restored)
                    if attach:
                        assign(*attach)
                    if fmt == "model" and restored is not value:
                        loaded_wrappers.add(name)
                result["items"].append(item)
        except Exception as exc:
            result["warnings"].append(f"{name} · {type(exc).__name__} {str(exc)[:240]}")
    return result


def dispatch(request, namespace, marker):
    try:
        # A hosted kernel may wrap the execution request in its own namespace.
        shell = getattr(sys.modules.get("IPython"), "get_ipython", lambda: None)()
        namespace = getattr(shell, "user_ns", namespace)
        response = run(request, namespace)
    except Exception as error:
        response = {"error": str(error)[:350]}
    print(marker + json.dumps(response, ensure_ascii=True) + marker, flush=True)


if "request" in globals():
    dispatch(request, namespace, marker)
