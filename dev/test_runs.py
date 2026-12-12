"""Run with python dev/test_runs.py. Optional frameworks are skipped when absent."""
import base64
import hashlib
import importlib.util
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime"))
from runs import collect_source, is_secret, load, outside_names, run, scan


SERVICE_TOKEN = "-".join(["another", "private-value"])  # Built at run time, so it is not in the source
MAX_TOKENS = 50


class Remote:
    def __init__(self, api_key):
        self.api_key, self.width = api_key, 3

    def predict(self, x):
        return SERVICE_TOKEN, MAX_TOKENS


class Scaled:
    def __init__(self, k):
        self.k = k

    def predict(self, x):
        return x * self.k

    def lookup(self):
        return KINDS["scaled"]


KINDS = {"scaled": Scaled}  # Not a literal, so it travels with the data


class RunTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        (self.folder / "probe").touch()

    def transfer(self, action, variables, items):
        return run(dict(action=action, folder=str(self.folder), marker="probe", items=items), variables)

    def save(self, variables):
        saved = self.transfer("save", variables, list(scan(variables)))
        self.assertEqual(saved["warnings"], [])
        return saved["items"]

    def roundtrip(self, variables, fresh):
        saved = self.save(variables)
        restored = self.transfer("restore", fresh, saved)
        self.assertEqual(restored["warnings"], [])
        self.assertEqual(set(fresh), set(variables))

    def test_partial_and_changed(self):
        namespace = dict(next_epoch=4, epoch=3, _private=5, secret="private", value=float("nan"))
        items = list(scan(namespace))
        self.assertEqual([x["name"] for x in items], ["next_epoch", "epoch"])
        del namespace["epoch"]
        saved = self.transfer("save", namespace, items)
        self.assertEqual(len(saved["warnings"]), 1)
        self.assertEqual(len(saved["items"]), 1)
        (self.folder / saved["items"][0]["file"]).write_text("123")
        result = self.transfer("restore", {}, saved["items"])
        self.assertFalse(result["items"])
        self.assertIn("changed", result["warnings"][0])

    def test_paths(self):
        item = self.save(dict(next_epoch=3))[0]
        self.assertFalse(self.transfer("restore", {}, [dict(item, file="../outside.json")])["items"])
        self.assertFalse(self.transfer("restore", {}, [dict(item, name="__builtins__")])["items"])
        with self.assertRaises(ValueError):
            run(dict(folder=str(self.folder), marker="missing", action="save"), {})

    def test_remote_roundtrip(self):
        self.assertFalse(run(dict(action="probe", folder=str(self.folder), marker="missing"), {}))
        namespace = dict(next_epoch=42)
        def request(action, **kwargs):
            return run(dict(action=action, session="a" * 32, **kwargs), namespace)
        request("begin")
        item, = request("save", items=list(scan(namespace)))["items"]
        block = request("read", file=item["file"], offset=0, length=item["size"])
        self.assertEqual(hashlib.sha256(base64.b64decode(block)).hexdigest(), item["sha256"])
        request("end")
        del namespace["next_epoch"]
        self.assertEqual(namespace, {})
        request("begin")
        request("write", file=item["file"], offset=0, data=block)
        self.assertIn("checksum", request("restore", items=[dict(item, sha256="0" * 64)])["warnings"][0])
        self.assertNotIn("next_epoch", namespace)
        self.assertEqual(request("restore", items=[item])["warnings"], [])
        request("end")
        self.assertEqual(namespace, dict(next_epoch=42))

    def test_remote_invalid_requests(self):
        namespace = {}
        def request(action, **kwargs):
            return run(dict(action=action, session="b" * 32, **kwargs), namespace)
        request("begin")
        try:
            with self.assertRaisesRegex(ValueError, "filename"):
                request("write", file="../object-0.json", offset=0, data="MQ==")
            request("write", file="object-0.json", offset=0, data="MQ==")
            self.assertEqual(request("write", file="object-0.json", offset=0, data="MQ=="), 1)
            with self.assertRaisesRegex(ValueError, "Conflicting"):
                request("write", file="object-0.json", offset=0, data="Mg==")
            with self.assertRaisesRegex(ValueError, "Out-of-order"):
                request("write", file="object-0.json", offset=2, data="MQ==")
        finally:
            request("end")
        with self.assertRaisesRegex(ValueError, "expired"):
            request("read", file="object-0.json", offset=0, length=1)

    def test_same_size_corruption(self):
        item, = self.save(dict(next_epoch=4))
        (self.folder / item["file"]).write_text("5")
        self.assertIn("checksum", self.transfer("restore", {}, [item])["warnings"][0])

    @unittest.skipUnless(importlib.util.find_spec("torch"), "requires torch")
    def test_forward_changed_but_parameter_shapes_match(self):
        import torch
        class Network(torch.nn.Linear):
            def forward(self, x):
                return super().forward(x)
        saved = self.save(dict(net=Network(2, 1)))
        class Network(torch.nn.Linear):
            def forward(self, x):
                return -super().forward(x)
        other = Network(2, 1)
        before = other.weight.clone()
        result = self.transfer("restore", dict(net=other), saved)
        self.assertIn("architecture", result["warnings"][0])
        self.assertFalse(result["items"])
        torch.testing.assert_close(other.weight, before)

    @unittest.skipUnless(importlib.util.find_spec("torch"), "requires torch")
    def test_stochastic_resume(self):
        import torch
        import numpy as np
        import random
        def setup():
            net = torch.nn.Linear(3, 1)
            return dict(model=net, optimizer=torch.optim.Adam(net.parameters()), history=[0.1],
                        rng=np.random.default_rng(632), bad_epochs=1)
        def step(ns):
            x = torch.randn(4, 3) * random.random() + np.random.rand() + ns["rng"].random()
            ns["optimizer"].zero_grad()
            loss = ns["model"](x).square().mean()
            loss.backward()
            ns["optimizer"].step()
            ns["history"].append(loss.item())
        original = setup()
        step(original)
        items = run(dict(action="scan"), original)["items"]
        saved = self.transfer("save", original, items)
        self.assertFalse(saved["warnings"])
        step(original)
        fresh = setup()
        self.assertFalse(self.transfer("restore", fresh, saved["items"])["warnings"])
        step(fresh)
        self.assertEqual(fresh["history"], original["history"])
        torch.testing.assert_close(original["model"].weight, fresh["model"].weight, rtol=0, atol=0)

    def test_nested_paths_and_limits(self):
        class Experiment:
            @property
            def unsafe(self):
                raise AssertionError("Properties must not be evaluated")
        exp = Experiment()
        exp.states = [{"epoch": 5, "secret": "no"}, exp]
        exp._private = dict(epoch=90)
        exp.flags = list(range(10000))
        namespace = {"trial": exp, "alias": exp, "Out": dict(epoch=6)}
        scan_result = run(dict(action="scan"), namespace)
        self.assertTrue(scan_result["warnings"])
        item, = scan_result["items"]
        self.assertEqual(item["name"], 'trial.states[0]["epoch"]')
        saved = self.save(namespace)
        existing = Experiment()
        self.assertFalse(self.transfer("restore", {"trial": existing}, saved)["warnings"])
        self.assertEqual(existing.states, [dict(epoch=5)])
        fresh = {}
        self.assertFalse(self.transfer("restore", fresh, saved)["warnings"])
        self.assertEqual(fresh["trial"].states, existing.states)
        for bad in (dict(saved[0], route=["trial", ["attr", "__class__"]], name="trial.__class__"),
                    dict(saved[0], name="other"), dict(saved[0], name="trial[99999999]",
                    route=["trial", ["index", 99999999]])):
            self.assertTrue(self.transfer("restore", {}, [bad])["warnings"])
        exp.states = None
        self.assertTrue(self.transfer("save", namespace, [item])["warnings"])

    @unittest.skipUnless(importlib.util.find_spec("torch"), "requires torch")
    def test_experiment_prediction_without_setup(self):
        import torch
        import numpy as np
        from torch import nn
        net = nn.Sequential(nn.Linear(3, 5), nn.ReLU(), nn.Linear(5, 2))
        features = torch.randn(10, 3)
        target = net(features).detach()
        predictor = SimpleNamespace(f=SimpleNamespace(net=net), mean=np.zeros(3), sd=np.ones(3))
        experiment = SimpleNamespace(final={"nn": predictor}, test_estimates={"nn": target.numpy()})
        saved = self.save(dict(ush=experiment, weights=net.state_dict(), input_batch=features))
        by_name = {s["name"]: s for s in saved}
        self.assertEqual(by_name['ush.final["nn"].f.net']["group"], "Models")
        self.assertEqual(by_name['ush.final["nn"].mean']["group"], "Training")
        self.assertEqual(by_name['ush.test_estimates["nn"]']["group"], "Arrays")
        self.assertEqual(by_name["weights"]["format"], "weights")
        fresh = {}
        self.assertFalse(self.transfer("restore", fresh, saved)["warnings"])
        actual = fresh["ush"].final["nn"].f.net(fresh["input_batch"])
        torch.testing.assert_close(actual, target)
        np.testing.assert_array_equal(actual.detach().numpy(), fresh["ush"].test_estimates["nn"])
        net.load_state_dict(fresh["weights"])

    @unittest.skipUnless(importlib.util.find_spec("torch"), "requires torch")
    def test_custom_model(self):
        import torch
        class Custom(torch.nn.Linear):
            pass
        original = Custom(3, 1)
        saved = self.save(dict(trials=[{"custom": original}]))
        fresh = {}
        self.assertFalse(self.transfer("restore", fresh, saved)["warnings"])
        torch.testing.assert_close(original.weight, fresh["trials"][0]["custom"].weight)
        manual = [dict(saved[0], auto=False)]
        self.assertIn("setup", self.transfer("restore", {}, manual)["warnings"][0])
        target = Custom(3, 1)
        self.assertFalse(self.transfer("restore", dict(trials=[{"custom": target}]), saved)["warnings"])
        torch.testing.assert_close(original.weight, target.weight)

    @unittest.skipUnless(importlib.util.find_spec("torch"), "requires torch")
    def test_wrapper_trained_on_gpu(self):
        import torch
        from unittest import mock
        class Wrapper:
            def __init__(self):
                self.device = torch.device("cuda")
                self.net = torch.nn.Conv1d(1, 2, 3)
                self.history = torch.arange(1000.)[:3]
            def predict(self, x):
                return self.net(x.to(self.device))
        model = Wrapper()
        saved = self.save(dict(model=model))
        self.assertEqual([s["name"] for s in saved], ["model", "model.net", "model.history"])
        fresh = {}
        with mock.patch("torch.cuda.is_available", return_value=False):
            self.assertFalse(self.transfer("restore", fresh, saved)["warnings"])
        x = torch.ones(1, 1, 5)
        torch.testing.assert_close(fresh["model"].predict(x), model.net(x))
        with zipfile.ZipFile(self.folder / saved[0]["file"]) as archive:
            self.assertIn("class Wrapper", archive.read("source.py").decode())
            self.assertIn("net.weight", archive.read("RELOAD.md").decode())
            self.assertLess(archive.getinfo("weights.pt").file_size, 3500)

    def test_source_ignores_local_names(self):
        self.assertEqual(outside_names("def f(a, b=LIMIT):\n rows = [x for x in a]\n return helper(rows)\n"), ["LIMIT", "helper"])
        self.assertEqual(outside_names("class A(Base):\n y = START\n def f(self):\n  y = 1\n  return len(y)\n"),
                         ["Base", "START", "len"])

    @unittest.skipUnless(importlib.util.find_spec("cloudpickle"), "requires cloudpickle")
    def test_other_python_version_uses_source(self):
        saved = self.save(dict(model=Scaled(3)))
        path = self.folder / saved[0]["file"]
        with zipfile.ZipFile(path) as archive:
            files = {n: archive.read(n) for n in archive.namelist()}
        version = "with Python %d.%d" % sys.version_info[:2]
        files["RELOAD.md"] = files["RELOAD.md"].decode().replace(version, "with Python 2.7").encode()
        files["source.py"] = files["source.py"].replace(b"x * self.k", b"x * self.k + 0")  # Proves this copy ran
        with zipfile.ZipFile(path, "w") as archive:
            for name, data in files.items():
                archive.writestr(name, data)
        model = load(path)
        self.assertEqual((model.predict(2), model.__class__.__module__), (6, "__main__"))
        self.assertEqual(model.predict.__code__.co_filename, f"{path}/source.py")
        self.assertIs(model.lookup(), type(model))

    def test_secret_detection(self):
        for name, value in (("CREDENTIALS", {"user": "x"}), ("db_pwd", "x"), ("passphrase", "x"), ("cfg", {"api_key": "x"}),
                            ("cache", "redis://:word@host"), ("pay", "sk_" + "live_" + "a" * 20), ("env", {"hf_" + "a" * 20: 1})):
            self.assertTrue(is_secret(name, value), name)
        for name, value in (("max_tokens", 50), ("author", "Ada"), ("pad_token", "<pad>"), ("url", "https://example.com"),
                            ("layers", [1, 2]), ("monkey", "banana"), ("activation", "relu")):
            self.assertFalse(is_secret(name, value), name)
        scope = dict(__name__="__main__", SERVICE_TOKEN="another-private-value")
        exec("class Hidden:\n def predict(self, x):\n  return SERVICE_TOKEN", scope)
        self.assertEqual(collect_source([scope["Hidden"]]), ("", {"SERVICE_TOKEN"}))
        def build(closure_token):
            class Nested:
                @property
                def predict(self):
                    return lambda x, password="y": [SERVICE_TOKEN for _ in x] + [closure_token]
            return Nested
        self.assertEqual(collect_source([build("z" * 20)])[1], {"SERVICE_TOKEN", "closure_token"})
        model = Remote("x")
        model.configs = [SimpleNamespace(note="unseen-value")]
        item, = self.transfer("save", dict(model=model), list(scan(dict(model=model))))["items"]
        with zipfile.ZipFile(self.folder / item["file"]) as archive:
            self.assertNotIn("unseen-value", archive.read("RELOAD.md").decode())
        model.api_key, model._password, model.blob = None, "y", "hf_" + "b" * 900
        saved = self.transfer("save", dict(model=model), list(scan(dict(model=model))))
        self.assertIn("SERVICE_TOKEN, _password, blob", saved["warnings"][0])

    def test_secrets_stay_out_of_readable_files(self):
        saved = self.transfer("save", dict(model=Remote("t0p-private-value")), [
            i for i in scan(dict(model=Remote("t0p-private-value")))])
        self.assertIn("SERVICE_TOKEN, api_key", saved["warnings"][0])
        self.assertNotIn("private-value", str(saved))
        with zipfile.ZipFile(self.folder / saved["items"][0]["file"]) as archive:
            readable = archive.read("source.py").decode() + archive.read("RELOAD.md").decode()
        self.assertNotIn("private-value", readable)
        self.assertIn("MAX_TOKENS = 50", readable)
        self.assertIn("`width` = `3`", readable)

    @unittest.skipUnless(importlib.util.find_spec("sklearn"), "requires sklearn")
    def test_estimator(self):
        from sklearn.linear_model import LogisticRegression
        model = LogisticRegression().fit([[0], [1], [2]], [0, 1, 1])
        self.assertEqual(len(list(scan(dict(model=model, alias=model, empty=LogisticRegression())))), 1)
        fresh = {}
        self.roundtrip(dict(model=model), fresh)
        self.assertEqual(fresh["model"].predict([[1]])[0], 1)
        fresh = {}
        self.roundtrip(dict(folds=({2: {"a.b": model}},)), fresh)
        self.assertEqual(fresh["folds"][0][2]["a.b"].predict([[1]])[0], 1)

    @unittest.skipUnless(importlib.util.find_spec("torch"), "requires torch")
    def test_resume(self):
        import torch
        def setup(width=2):
            model = torch.nn.Linear(width, 1)
            opt = torch.optim.Adam(model.parameters(), lr=0.01)
            schedule = torch.optim.lr_scheduler.StepLR(opt, step_size=1)
            return dict(model=model, opt=opt, schedule=schedule)
        def step(state):
            state["opt"].zero_grad()
            state["model"](torch.ones(1, 2)).sum().backward()
            state["opt"].step()
            state["schedule"].step()
        trained = setup()
        step(trained)
        trained["next_epoch"] = 1
        fresh = setup()
        self.roundtrip(trained, fresh)
        self.assertEqual(fresh["next_epoch"], 1)
        step(trained)
        step(fresh)
        for a, b in zip(trained["model"].parameters(), fresh["model"].parameters()):
            torch.testing.assert_close(a, b)
        model = self.save(dict(model=trained["model"]))
        self.assertFalse(self.transfer("restore", {}, model)["warnings"])
        wrong = setup(3)
        before = wrong["model"].weight.clone()
        self.assertIn("architecture", self.transfer("restore", wrong, model)["warnings"][0])
        torch.testing.assert_close(wrong["model"].weight, before)

    @unittest.skipUnless(importlib.util.find_spec("keras"), "requires Keras")
    def test_keras(self):
        import keras
        import numpy as np
        model = keras.Sequential([keras.Input(shape=(1,)), keras.layers.Dense(1)])
        model.compile(optimizer="adam", loss="mse")
        x = np.ones((3, 1), dtype="float32")
        history = model.fit(x, x, epochs=1, verbose=0)
        fresh = {}
        self.roundtrip(dict(model=model, history=history), fresh)
        np.testing.assert_allclose(fresh["model"].predict(x, verbose=0), model.predict(x, verbose=0))
        self.assertIn("loss", fresh["history"])
        self.assertEqual(int(fresh["model"].optimizer.iterations), int(model.optimizer.iterations))
        fresh = {}
        self.roundtrip(dict(project=SimpleNamespace(trained=[model])), fresh)
        np.testing.assert_allclose(fresh["project"].trained[0].predict(x, verbose=0), model.predict(x, verbose=0))

    @unittest.skipUnless(importlib.util.find_spec("xgboost"), "requires xgboost")
    def test_xgboost(self):
        import xgboost as xgb
        import numpy as np
        x = np.arange(10).reshape(-1, 1)
        model = xgb.XGBRegressor(n_estimators=2, n_jobs=1).fit(x, x.ravel())
        fresh = {}
        self.roundtrip(dict(model=model), fresh)
        np.testing.assert_allclose(fresh["model"].predict(x), model.predict(x))
        self.roundtrip(dict(ensemble={"base": model.get_booster()}), fresh := {})
        np.testing.assert_allclose(fresh["ensemble"]["base"].predict(xgb.DMatrix(x)), model.predict(x))

    @unittest.skipUnless(importlib.util.find_spec("pandas"), "requires pandas and numpy")
    @unittest.skipUnless(importlib.util.find_spec("xgboost") and importlib.util.find_spec("sklearn"), "requires xgboost")
    def test_xgboost_from_newer_version(self):
        import xgboost as xgb
        from sklearn.pipeline import make_pipeline
        from sklearn.preprocessing import StandardScaler
        X = [[0.], [1.], [2.], [3.]]
        scope = dict(model=xgb.XGBRegressor(n_estimators=2).fit(X, [10, 11, 12, 13]),
                     nested=make_pipeline(StandardScaler(), xgb.XGBRegressor(n_estimators=2)).fit(X, [10, 11, 12, 13]))
        items = self.save(scope)
        restored = {}
        result = self.transfer("restore", restored, items)
        self.assertEqual((sorted(restored), result["warnings"]), (["model", "nested"], []))
        with mock.patch.object(xgb, "__version__", "1.7.6"):
            restored = {}
            result = self.transfer("restore", restored, items)
        self.assertEqual((restored, len(result["warnings"])), ({}, 2))
        self.assertTrue(all("Update xgboost" in w for w in result["warnings"]), result["warnings"])

    @unittest.skipUnless(importlib.util.find_spec("statsmodels"), "requires statsmodels")
    def test_statsmodels(self):
        import numpy as np
        import statsmodels.api as sm
        X = np.column_stack([np.ones(40), np.linspace(-1, 1, 40)])
        y = X[:, 1] * 2 + np.sin(np.arange(40))
        scope = dict(ols=sm.OLS(y, X).fit(), study=dict(glm=sm.GLM(y > 0, X, family=sm.families.Binomial()).fit()))
        found = [i for i in scan(scope) if i["group"] == "Models"]
        self.assertEqual([i["name"] for i in found], ["ols", 'study["glm"]'])
        items = self.save(scope)
        restored = {}
        result = self.transfer("restore", restored, items)
        self.assertEqual(result["warnings"], [])
        np.testing.assert_allclose(restored["ols"].predict(X), scope["ols"].predict(X))
        np.testing.assert_allclose(restored["study"]["glm"].predict(X), scope["study"]["glm"].predict(X))
        self.assertIn("coef", str(restored["ols"].summary()))

    def test_tables(self):
        import pandas as pd
        import numpy as np
        table = pd.DataFrame(dict(x=[1, 2]))
        array = np.arange(10)
        self.assertFalse(list(scan(dict(a=np.array([{}], dtype=object)))))
        fresh = {}
        self.roundtrip(dict(table=table, array=array), fresh)
        pd.testing.assert_frame_equal(table, fresh["table"])
        np.testing.assert_equal(array, fresh["array"])
        nested = {}
        self.roundtrip(dict(report=SimpleNamespace(results=table, predictions=[array])), nested)
        pd.testing.assert_frame_equal(nested["report"].results, table)
        np.testing.assert_equal(nested["report"].predictions[0], array)


if __name__ == "__main__":
    unittest.main(verbosity=2)
