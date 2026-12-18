"""Check rack-cyclic.json CLI output on stdin with the independent 66-DOF model.

The exported contact forces are trial loads, never prescribed displacements.
Solve the complete linear frame at each step, then check compatibility and
each local law by a direct elastic predictor / radial return. This checks a
candidate trajectory. It does not search for other possible equilibria.
"""
import itertools
import json
import subprocess
import tempfile
import sys
from pathlib import Path

import numpy as np
from friction import Condensed, HERE, R, model

request = json.loads((HERE.parents[4] / "docs/examples/rack-cyclic.json").read_text())


def verify(data):
    history = data["frictionHistory"]
    n = history["stepsPerLeg"]
    assert history["cycles"] == 2 and n in (4, 8, 16, 32)
    assert len(history["steps"]) == 4*n + 1 and len(data["cases"]) == 5
    k = history["tangentialStiffnessKnM"]
    assert k == request["study"]["tangentialStiffnessKnM"]
    face = {a["pipeNode"]: a.get("faceFriction") for a in request["study"]["attachments"]}
    m = model(request)
    frame = Condensed(m)
    X, _, Z = np.eye(3)
    # Plant axes, coefficient and half clearance for this specific fixture.
    surfaces = {(2,"rest"): (Z,.2,0), (2,"lineStop"): (X,face[2],.001),
                (3,"spring"): (Z,0,0), (4,"rest"): (Z,.25,0),
                (4,"guide"): (-X,face[4],.002)}
    prior = {}
    work = 0.
    maxima = {}

    def check(name, difference, tol):
        error = np.max(np.abs(difference))
        if not np.isfinite(error) or error > tol:
            raise ValueError(f"Step {i} {name}: {error} > {tol}")
        maxima[name] = max(maxima.get(name, 0.), float(error))

    for i, step in enumerate(history["steps"]):
        factor = 1 - abs(i % (2*n) - n)/n
        assert step["factor"] == factor
        f = m["f_sus"] + factor*(m["f_ope"] - m["f_sus"])
        contacts = {(c["pipeNode"],c["kind"]): c for c in step["contacts"]}
        assert surfaces.keys() == contacts.keys() and len(step["contacts"]) == len(contacts)
        actions = np.zeros((3,3))
        for key, c in contacts.items():
            axis = surfaces[key][0]
            check("axis", axis - c["axis"], 1e-12)
            actions[key[0]-2] += axis*c["normalKn"] + c["tangentKn"]
        q, anchor = frame.full(f, (actions @ R.T).ravel())
        travel = (m["contact"] @ q).reshape(3,3) @ R
        for key, c in contacts.items():
            node, kind = key
            a, mu, gap = surfaces[key]
            u = travel[node-2]
            check("relative_m", u - c["relativeM"], 1e-10)
            normal = c["normalKn"]
            x = a @ u
            if kind == "spring":
                check("spring_kN", normal - (.7 - 80*x), 1e-8)
            elif kind == "rest":
                assert normal >= -1e-8 and x >= -1e-10
                check("bearing_m", x if normal > 1e-8 else min(x,0), 1e-10)
            elif abs(normal) > 1e-8:
                check("face_m", x + np.sign(normal)*gap, 1e-10)
            else:
                assert abs(x) <= gap + 1e-10
            t = np.array(c["tangentKn"])
            old_u, old_n, old_t = prior.get(key, (np.zeros(3),0.,np.zeros(3)))
            if normal*old_n <= 0 or abs(old_n) < 1e-8:
                old_t = np.zeros(3)
            du = (np.eye(3) - np.outer(a,a)) @ (u - old_u)
            trial = old_t - k*du
            limit = mu * abs(normal)
            check("limit_kN", limit-c["limitKn"], 1e-9)
            expected = trial * min(1., limit/max(np.linalg.norm(trial), 1e-30))
            check("shear_kN", t - expected, 1e-7)
            loss = -1000*t @ (du + (t-old_t)/k)
            check("sliding_J", loss-c["slidingWorkJ"], 1e-7)
            work += loss
            prior[key] = (u.copy(), normal, t)
        check("total_J", work-step["cumulativeSlidingWorkJ"], 1e-6)
        if i % n == 0:
            # Independent nodal resultants on the rack include the offset
            # moments automatically through equilibrium of its members.
            resultants = (m["K"] @ q - f).reshape(11, 6)
            case = data["cases"][i//n]
            assert case["label"] == ("SUS" if i == 0 else "OPE" if factor else "RETURN")
            assert {p["pipeNode"] for p in case["connections"]} == {1, 2, 3, 4}
            for p in case["connections"]:
                j = p["pipeNode"] - 1
                assert p["rackNode"] == j + 4
                check("rack_kN", resultants[7+j, :3] - p["onRack"][:3], 1e-8)
                check("rack_kNm", resultants[7+j, 3:] - p["onRack"][3:], 1e-8)
                check("rack_motion", q.reshape(11, 6)[7+j] - p["rackMotion"], 1e-10)
                moment = R.T @ anchor[3:] if j == 0 else np.zeros(3)
                check("pipe_kNm", moment - p["onPipe"][3:], 1e-8)
                reaction = R.T @ anchor[:3] if j == 0 else actions[j-1]
                check("endpoint_kN", reaction - p["onPipe"][:3], 1e-8)
                check("pipe_m", R.T @ q[6*j:6*j+3] - p["pipeMotion"][:3], 1e-10)
                check("seat_m", R.T @ (m["seat"][j] @ q)[:3] - p["seatMotion"][:3], 1e-10)
    return len(history["steps"]), maxima


def sweep(cli):
    total = 0
    worst = {}
    study = request["study"]
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "study.json"
        for k, mu, steps in itertools.product((100, 500, 1000, 2500, 10000, 100000),
                                              (0, .05, .15, .3, .5), (4, 8, 16)):
            study.update(tangentialStiffnessKnM=k, frictionStepsPerLeg=steps)
            for a in study["attachments"]:
                if "faceFriction" in a:
                    a["faceFriction"] = mu
            path.write_text(json.dumps(request))
            try:
                data = json.loads(subprocess.check_output([cli, "--input", str(path)]))["data"]
                assert data["frictionHistory"]["stepsPerLeg"] == steps
                count, errors = verify(data)
            except Exception as exc:
                raise RuntimeError(f"k={k}, mu={mu}, steps={steps}") from exc
            total += count
            for key, val in errors.items():
                worst[key] = max(worst.get(key, 0.), val)
    return total, worst


if __name__ == "__main__":
    if not __debug__:
        sys.exit("Run without -O to enable assertions")
    if len(sys.argv) == 1:
        count, errors = verify(json.load(sys.stdin)["data"])
    elif len(sys.argv) == 3 and sys.argv[1] == "--sweep":
        count, errors = sweep(sys.argv[2])
    else:
        sys.exit("Usage: check_cyclic.py [--sweep path/to/piping-cli]")
    print(count, "steps checked. Maximum absolute errors", errors)
