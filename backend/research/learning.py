"""Fixed CPU candidates. Only the training prefix and calibration tail enter fit()."""
from __future__ import annotations

import numpy as np
from sklearn.ensemble import GradientBoostingClassifier, RandomForestClassifier

from .eligibility import CLASS_MIN, window
from .execution import FEATURES
from .store import require
from .validation import classes, evaluate, negative_log

CANDIDATES = {
    "forest": dict(n_estimators=64, max_depth=5, min_samples_leaf=50, random_state=42, n_jobs=1),
    "boost": dict(n_estimators=40, max_depth=2, min_samples_leaf=50, learning_rate=0.06,
                  random_state=42, subsample=0.8, init="zero", loss="log_loss"),
}
TEMPERATURES = (0.75, 1., 1.25, 1.5, 2., 3.)


def calibrated(p, temperature):
    scaled = p.clip(1e-12, 1)**(1/temperature)
    return scaled/scaled.sum(axis=1, keepdims=True)


def matrix(frame):
    return frame.loc[:, list(FEATURES)].to_numpy(dtype=np.float32)


def fit(name, train, calibration):
    require(train.end.iloc[-1] < calibration.ts.iloc[0], "overlapping fit and calibration")
    y = train.label.to_numpy()
    cy = calibration.label.to_numpy()
    meta = {}
    for part, data, labels in (("fit", train, y), ("calibration", calibration, cy)):
        meta[part] = dict(n=len(data), first=int(data.ts.iloc[0]), through=int(data.end.iloc[-1]),
                          classes=classes(labels, CLASS_MIN[part]))
    constructor = RandomForestClassifier if name == "forest" else GradientBoostingClassifier
    model = constructor(**CANDIDATES[name]).fit(matrix(train), y)
    raw = model.predict_proba(matrix(calibration))
    meta["temperature"] = min(TEMPERATURES, key=lambda t: negative_log(cy, calibrated(raw, t)).mean())
    return model, meta


def assess(model, meta, train, test):
    require(meta["calibration"]["through"] < test.ts.iloc[0], "overlapping calibration and evaluation")
    raw = model.predict_proba(matrix(test))
    probs = calibrated(raw, meta["temperature"])
    return dict(**meta, **evaluate(test, train.label.to_numpy(), raw, probs)), probs


def select(development, folds):
    windows = {}
    for name in CANDIDATES:
        results = windows[name] = []
        for fit_rows, cal_rows, validation_rows in folds:
            train, cal = window(development, fit_rows), window(development, cal_rows)
            model, meta = fit(name, train, cal)
            result, _ = assess(model, meta, train, window(development, validation_rows))
            results.append(result)
    winner = min(windows, key=lambda name: sum(w["model"]["log_loss"] for w in windows[name]))
    return winner, windows


def tree_data(tree, i=0):
    """Small bounded trees only. Leaves hold three frequencies or a scalar residual."""
    if tree.children_left[i] < 0:
        values = tree.value[i, 0]
        return (values/values.sum()).tolist() if len(values) == 3 else [float(values[0])]
    return [int(tree.feature[i]), float(tree.threshold[i]),
            tree_data(tree, tree.children_left[i]), tree_data(tree, tree.children_right[i])]


def freeze(name, model, meta, calibration):
    trees = [tree_data(estimator.tree_) for estimator in np.ravel(model.estimators_)]
    frozen = dict(name=name, temperature=meta["temperature"], trees=trees)
    # Verify serialization on calibration data only, before ever opening the holdout.
    check = matrix(calibration)[:128]
    expected = calibrated(model.predict_proba(check), meta["temperature"])
    require(np.allclose(predict(frozen, check), expected, rtol=1e-10, atol=1e-12), "serialization mismatch")
    return frozen


def predict(frozen, rows):
    """Plain JSON tree evaluation. No pickle, dynamic imports or executable artifacts."""
    name = frozen["name"]
    config = CANDIDATES[name]
    trees = frozen["trees"]
    require(len(trees) == config["n_estimators"]*(1 if name == "forest" else 3)
            and frozen["temperature"] in TEMPERATURES, "bad artifact structure")
    output = []
    for row in np.asarray(rows, dtype=np.float32):
        values = np.zeros(3)
        for i, tree in enumerate(trees):
            while len(tree) == 4:
                feature, threshold, left, right = tree
                tree = left if row[feature] <= threshold else right
            if name == "forest":
                values += tree
            else:
                values[i % 3] += tree[0]*config["learning_rate"]
        if name == "boost":
            values = np.exp(values-values.max())
        output.append(values/values.sum())
    return calibrated(np.asarray(output), frozen["temperature"])
