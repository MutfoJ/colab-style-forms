"""Run with python dev/test_runs.py. Optional frameworks are skipped when absent."""
import base64
import hashlib
import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime"))
from runs import run, scan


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
            with self.assertRaisesRegex(ValueError, "Out-of-order"):
                request("write", file="object-0.json", offset=2, data="MQ==")
        finally:
            request("end")
        with self.assertRaisesRegex(ValueError, "expired"):
            request("read", file="object-0.json", offset=0, length=1)

    @unittest.skipUnless(importlib.util.find_spec("sklearn"), "requires sklearn")
    def test_estimator(self):
        from sklearn.linear_model import LogisticRegression
        model = LogisticRegression().fit([[0], [1], [2]], [0, 1, 1])
        self.assertEqual(len(list(scan(dict(model=model, alias=model, empty=LogisticRegression())))), 1)
        fresh = {}
        self.roundtrip(dict(model=model), fresh)
        self.assertEqual(fresh["model"].predict([[1]])[0], 1)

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
        self.assertIn("setup", self.transfer("restore", {}, model)["warnings"][0])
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

    @unittest.skipUnless(importlib.util.find_spec("xgboost"), "requires xgboost")
    def test_xgboost(self):
        import xgboost as xgb
        import numpy as np
        x = np.arange(10).reshape(-1, 1)
        model = xgb.XGBRegressor(n_estimators=2, n_jobs=1).fit(x, x.ravel())
        fresh = {}
        self.roundtrip(dict(model=model), fresh)
        np.testing.assert_allclose(fresh["model"].predict(x), model.predict(x))

    @unittest.skipUnless(importlib.util.find_spec("pandas"), "requires pandas and numpy")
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


if __name__ == "__main__":
    unittest.main(verbosity=2)
