"""Train in one Jupyter kernel, restore in a new one: python dev/test_kernel.py

Pass another Python executable to train there, like a Colab kernel with a different version:
python dev/test_kernel.py path/to/other/python

Needs ipykernel, torch, scikit-learn and cloudpickle. LightGBM, CatBoost and Keras are used when installed.
"""
import atexit
import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import uuid
import zipfile
from pathlib import Path

from jupyter_client.manager import KernelManager

SOURCE = (Path(__file__).resolve().parents[1] / "runtime" / "runs.py").read_text(encoding="utf-8")

HELPERS = '''
import torch
SCALE = 0.5
def squash(x):
    return torch.tanh(x) * SCALE
class Head(torch.nn.Module):
    def __init__(self, d):
        super().__init__()
        self.out = torch.nn.Linear(d, 1)
    def forward(self, x):
        return squash(self.out(x))
'''

CELLS = ['''
import sys, threading
sys.path.insert(0, FOLDER)
import numpy as np
import torch
import torch.nn.functional as F
from torch import nn
from sklearn.base import BaseEstimator, TransformerMixin
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.pipeline import make_pipeline
from my_helpers import Head
torch.manual_seed(0)
rng = np.random.default_rng(0)
X = rng.normal(3, 2, (400, 6)).astype("float32")
Y = (np.sin(X[:, :1]) + X[:, 1:2] * 0.2).astype("float32")
''', '''
HIDDEN = 24
DEFAULTS = {"lr": 0.01, "epochs": 30}

def activation(x):
    return F.gelu(x)

class Block(nn.Module):
    def __init__(self, d):
        super().__init__()
        self.lin, self.norm, self.drop = nn.Linear(d, d), nn.BatchNorm1d(d), nn.Dropout(0.1)
    def forward(self, x):
        return x + self.drop(activation(self.norm(self.lin(x))))

class ResNet(nn.Module):
    """A custom architecture with a skip connection."""
    def __init__(self, n_in, n_out, depth=2):
        super().__init__()
        self.depth = depth
        self.inp, self.out = nn.Linear(n_in, HIDDEN), nn.Linear(HIDDEN, n_out)
        self.blocks = nn.ModuleList(Block(HIDDEN) for _ in range(depth))
    def forward(self, x):
        x = self.inp(x)
        for b in self.blocks:
            x = b(x)
        return self.out(x)

class SeqModel(nn.Module):
    """Attention, LSTM, tied weights and a buffer that is not in the state dictionary."""
    def __init__(self):
        super().__init__()
        self.emb = nn.Embedding(20, 16)
        self.enc = nn.TransformerEncoderLayer(16, 2, 32, batch_first=True)
        self.rnn = nn.LSTM(16, 16, batch_first=True)
        self.dec = nn.Linear(16, 20, bias=False)
        self.dec.weight = self.emb.weight
        self.register_buffer("pos", torch.randn(1, 8, 16), persistent=False)
    def forward(self, t):
        return self.dec(self.rnn(self.enc(self.emb(t) + self.pos))[0])

class Locked(nn.Module):
    def __init__(self):
        super().__init__()
        self.lin, self.lock = nn.Linear(6, 1), threading.Lock()
    def forward(self, x):
        return self.lin(x)
''', '''
def fit(net, x, y):
    opt = torch.optim.Adam(net.parameters(), lr=DEFAULTS["lr"])
    for _ in range(DEFAULTS["epochs"]):
        opt.zero_grad(); F.mse_loss(net(x), y).backward(); opt.step()
    return net.eval()

class Learner:
    def __init__(self, device):
        self.device = torch.device(device)
    def fit(self, x, y):
        self.net = fit(ResNet(x.shape[1], 1).to(self.device), torch.as_tensor(x), torch.as_tensor(y))
        return self
    def predict(self, x):
        with torch.no_grad():
            return self.net(torch.as_tensor(x, device=self.device)).numpy()

class Estimator:
    """Scaling plus network: the weights alone are not enough to predict."""
    def fit(self, x, y):
        self.mean, self.sd = x.mean(0), x.std(0)
        self.f = Learner("cpu").fit((x - self.mean) / self.sd, y)
        return self
    def predict(self, x):
        return self.f.predict((x - self.mean) / self.sd)

class Square(BaseEstimator, TransformerMixin):
    def fit(self, X, y=None):
        self.n_ = X.shape[1]
        return self
    def transform(self, X):
        return np.hstack([X, X ** 2])

class Experiment:
    pass
''', '''
study = Experiment()
study.final = {"nn": Estimator().fit(X, Y), "rf": RandomForestRegressor(20, random_state=0).fit(X, Y[:, 0])}
study.pipe = make_pipeline(Square(), Ridge()).fit(X, Y)
study.nets = [fit(ResNet(6, 1, depth=3), torch.as_tensor(X), torch.as_tensor(Y))]
cnn = nn.Sequential(nn.Conv1d(1, 4, 3), nn.BatchNorm1d(4), nn.ReLU(), nn.Flatten(), nn.Linear(16, 1)).eval()
seq = SeqModel().eval()
tokens = torch.arange(16).reshape(2, 8)
head = nn.Sequential(nn.Linear(6, 5), Head(5)).eval()
locked = Locked()
T = torch.as_tensor(X)
''']
OPTIONAL = {
    "lightgbm": ('''
import lightgbm as lgb
study.gbm = lgb.train(dict(verbose=-1, num_threads=1), lgb.Dataset(X, Y[:, 0]), 10)
study.gbm_sk = lgb.LGBMRegressor(n_estimators=5, verbose=-1).fit(X, Y[:, 0])
''', dict(lightgbm="study.gbm.predict(X)", lightgbm_sklearn="study.gbm_sk.predict(X)")),
    "catboost": ('''
from catboost import CatBoostRegressor
study.cat = CatBoostRegressor(iterations=5, verbose=0, allow_writing_files=False).fit(X, Y[:, 0])
''', dict(catboost="study.cat.predict(X)")),
    "keras": ('''
import keras
class Twice(keras.layers.Layer):
    def call(self, x):
        return x * 2
kmodel = keras.Sequential([keras.Input((6,)), keras.layers.Dense(3), Twice(), keras.layers.Dense(1)])
''', dict(keras_custom_layer="kmodel.predict(X, verbose=0)")),
}
CHECKS = dict(
    wrapped_estimator='study.final["nn"].predict(X)', random_forest='study.final["rf"].predict(X)',
    pipeline_with_notebook_class="study.pipe.predict(X)", custom_network="study.nets[0](T).detach().numpy()",
    plain_cnn="cnn(T[:, None]).detach().numpy()", attention_lstm_tied="seq(tokens).detach().numpy()",
    class_from_py_file="head(T).detach().numpy()",
)


class Kernel:
    def __init__(self, folder, python=sys.executable):
        self.manager = KernelManager(kernel_name="python3")
        self.manager.kernel_spec.argv[0] = python
        self.manager.start_kernel(cwd=str(folder))
        self.client = self.manager.client()
        self.client.start_channels()
        self.client.wait_for_ready(timeout=120)
        atexit.register(self.manager.shutdown_kernel, now=True)

    def run(self, code):
        output, error = [], []
        self.client.execute_interactive(code, timeout=300, output_hook=lambda m: (
            error.append("\n".join(m["content"]["traceback"])) if m["msg_type"] == "error" else
            output.append(m["content"]["text"]) if m["msg_type"] == "stream" and m["content"]["name"] == "stdout" else None))
        if error:
            raise RuntimeError(error[0])
        return "".join(output)

    def call(self, **request):
        """The same request as src/runs/kernel.ts."""
        marker = str(uuid.uuid4())
        out = self.run(f'exec({json.dumps(SOURCE)}, {{"namespace": globals(), "marker": "{marker}", '
                       f'"request": __import__("json").loads({json.dumps(json.dumps(request))})}})')
        result = json.loads(out.split(marker)[1])
        if "error" in result:
            raise RuntimeError(result["error"])
        return result

    def stop(self):
        self.client.stop_channels()
        self.manager.shutdown_kernel(now=True)


def main():
    folder = tempfile.mkdtemp(prefix="forms-kernel-")
    atexit.register(shutil.rmtree, folder, ignore_errors=True)  # Runs after the kernels have stopped
    return check(Path(folder))


def check(root):
    helpers, run = root / "project", root / "run"
    helpers.mkdir()
    run.mkdir()
    (helpers / "my_helpers.py").write_text(HELPERS)
    (run / "probe").touch()
    checks, cells = dict(CHECKS), list(CELLS)
    for package, (cell, check) in OPTIONAL.items():
        if importlib.util.find_spec(package):
            cells.append(cell)
            checks.update(check)
        else:
            print("skip", package)

    first = Kernel(root, *sys.argv[1:2])
    first.run(f"FOLDER = {str(helpers)!r}")
    for cell in cells:
        first.run(cell)
    for name, expression in checks.items():
        first.run(f"np.save({str(root / (name + '.npy'))!r}, {expression})")
    first.run(f"np.save({str(root / 'X.npy')!r}, X)")
    found = first.call(action="scan")
    print("found:", *(f"\n  {i['group']:8} {i['format']:8} {i['name']}" for i in found["items"]))
    saved = first.call(action="save", folder=str(run), marker="probe", items=found["items"])
    print("save warnings:", saved["warnings"])
    first.stop()
    (helpers / "my_helpers.py").unlink()

    second = Kernel(root)
    items = [i for i in saved["items"] if i["name"] != "locked"]
    result = second.call(action="restore", folder=str(run), marker="probe", items=items)
    print("restore warnings:", result["warnings"])
    assert not result["warnings"], result["warnings"]
    second.run("import numpy as np")
    failures = 0
    for name, expression in checks.items():
        try:
            out = second.run(f"print(np.abs({expression} - np.load({str(root / (name + '.npy'))!r})).max())")
            ok = float(out) < 1e-5
        except Exception as exc:
            ok, out = False, str(exc)[-600:]
        failures += not ok
        print("ok  " if ok else "FAIL", name, "" if ok else out)
    second.run("net = study.nets[0].train(); net(T).sum().backward(); assert net.inp.weight.grad is not None")
    second.run("assert seq.dec.weight is seq.emb.weight")
    again = root / "again"
    again.mkdir()
    (again / "probe").touch()
    found = [i for i in second.call(action="scan")["items"] if i["name"] == "net"]
    saved_again = second.call(action="save", folder=str(again), marker="probe", items=found)
    with zipfile.ZipFile(again / saved_again["items"][0]["file"]) as archive:
        assert "class ResNet" in archive.read("source.py").decode()
    second.stop()

    # The long-term route: readable source and weights only, without pickle or the extension.
    item = next(i for i in saved["items"] if i["name"] == "study.nets[0]")
    with zipfile.ZipFile(run / item["file"]) as archive:
        archive.extractall(root / "manual", ["source.py", "weights.pt", "RELOAD.md"])
    code = f'''
import numpy as np, torch
from source import ResNet
model = ResNet(6, 1, depth=3)
model.load_state_dict(torch.load("weights.pt", map_location="cpu", weights_only=True))
model.eval()
x = torch.as_tensor(np.load({str(root / "X.npy")!r}))
assert np.abs(model(x).detach().numpy() - np.load({str(root / "custom_network.npy")!r})).max() < 1e-5
'''
    subprocess.run([sys.executable, "-c", code], cwd=root / "manual", check=True)
    print("ok   rebuilt from source.py and weights.pt")
    # The included loader, outside Jupyter.
    item = next(i for i in saved["items"] if i["name"] == 'study.final["nn"]')
    with zipfile.ZipFile(run / item["file"]) as archive:
        archive.extract("load_model.py", root / "manual")
        print(archive.namelist())
    code = f'''
import numpy as np
from load_model import load
y = load({str(run / item["file"])!r}).predict(np.load({str(root / "X.npy")!r}))
assert np.abs(y - np.load({str(root / "wrapped_estimator.npy")!r})).max() < 1e-5
'''
    subprocess.run([sys.executable, "-c", code], cwd=root / "manual", check=True)
    print("ok   reloaded with the included load_model.py")
    return failures


if __name__ == "__main__":
    sys.exit(main())
