"""Independent linear 3D frame reference for docs/examples/rack-braced.json.

Run with Python 3 and NumPy. This is a fixture-specific calculation in m, kN,
rad. It reads only inputs. No piping or rack solver is invoked. Both structures
are assembled in rack axes. The only nonlinear choice is the set of active seats.
"""
import itertools
import json
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
REQUEST = HERE.parents[4] / "docs/examples/rack-braced.json"


def skew(v):
    x, y, z = v
    return np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])


def beam(K, f, a, b, xyz, E, nu, area, inertia, polar, weight=0., strain=0.):
    """Equal bending inertias allow a coordinate-free strain energy."""
    step = xyz[b] - xyz[a]
    length = np.linalg.norm(step)
    axis = step / length
    transverse = np.eye(3) - np.outer(axis, axis)
    ua, ra, ub, rb = np.split(np.eye(12), 4)
    extension = axis @ (ub - ua)
    twist = axis @ (rb - ra)
    curvature = transverse @ (rb - ra)
    # Average section rotation relative to the chord rotation.
    tilt = transverse @ ((ra + rb) / 2) - skew(axis) @ (ub - ua) / length
    stiffness = E / length * (
        area * np.outer(extension, extension)
        + polar / (2 * (1 + nu)) * np.outer(twist, twist)
        + inertia * (curvature.T @ curvature + 12 * tilt.T @ tilt)
    )
    nodes = np.r_[6*a:6*a+6, 6*b:6*b+6]
    K[np.ix_(nodes, nodes)] += stiffness
    # Consistent end loads for uniform vertical weight and free axial strain.
    w = np.array([0, 0, -weight])
    m = np.cross(axis, w) * length**2 / 12
    f[nodes] += np.r_[w*length/2, m, w*length/2, -m] + E * area * strain * extension


def solve(request, scale, operating):
    study = request["study"]
    frame = study["frame"]
    net = request["network"]
    # Fixture-specific numbering: four pipe nodes then seven rack nodes.
    # R is plant to rack. The pivot maps to the anchor seat.
    R = np.array([[.8, -.6, 0], [.6, .8, 0], [0, 0, 1]])
    pipes = [R @ (np.array(n["position"]) - [10, -4, 2]) + [.15, .2, 3.35]
             for n in net["nodes"]]
    rack = [[n["x"], n["y"], n["z"]] for n in
            (frame["nodes"][str(i)] for i in range(1, 8))]
    xyz = np.array(pipes + rack)
    K = np.zeros((66, 66))
    f = np.zeros(66)
    E, nu = 200e6, .3
    for member in frame["elements"].values():
        beam(K, f, member["nodeI"]+3, member["nodeJ"]+3, xyz, E, nu,
             scale * .006, scale * 5e-5, scale * 1e-4)
    for load in frame["loads"]:
        d = load["data"]
        i = 6 * (d["nodeId"] + 3)
        f[i:i+6] += [d[k] for k in ("fx", "fy", "fz", "mx", "my", "mz")]

    # DN150 Sch 40 steel, water, 1 MPa internal pressure. Pressure acts in
    # both states. The 60 K rise and the two pipe nodal loads act in OPE only.
    od, bore = .1683, .1683 - 2*.00711
    area = np.pi * (od**2 - bore**2) / 4
    inertia = np.pi * (od**4 - bore**4) / 64
    water = np.pi * bore**2 / 4
    weight = 9.80665 * (7850 * area + 998.2 * water) / 1000
    strain = (1 - 2*nu) * 1000 * water / (E * area)
    if operating:
        strain += 60 * 1.2e-5
        for node, load in net["stressData"]["cases"]["HOT"]["loads"].items():
            i = 6 * (int(node) - 1)
            f[i:i+6] += np.r_[R @ load[:3], R @ load[3:]]
    for n in range(3):
        beam(K, f, n, n+1, xyz, E, nu, area, inertia, 2*inertia, weight, strain)

    # Each rigid arm ends at the pipe coordinate. Build the constraint rows
    # directly from geometry, without reading offsetM or the attachment order.
    # The first three rack nodes are the two bases and a loaded interior node.
    rack_ports = np.arange(7, 11)
    seat = np.eye(66).reshape(11, 6, 66)[rack_ports]
    for i in range(4):
        seat[i, :3] -= skew(xyz[i] - xyz[rack_ports[i]]) @ seat[i, 3:]
    difference = np.eye(66)[:24].reshape(4, 6, 66) - seat
    # Fix rack nodes 1 and 2. Solve [K C.T; C 0] for every contact subset.
    free = np.r_[0:24, 36:66]
    candidates = []
    for closed in itertools.product([False, True], repeat=3):
        C = np.vstack([difference[0], difference[1:, 2][list(closed)]])[:, free]
        system = np.block([[K[np.ix_(free, free)], C.T],
                           [C, np.zeros((len(C), len(C)))]])
        solution = np.linalg.solve(system, np.r_[f[free], np.zeros(len(C))])
        q = np.zeros(66)
        q[free] = solution[:len(free)]
        # Recover actions independently on each structure from its own balance.
        actions = (np.einsum("ij,j->i", K, q) - f).reshape(-1, 6)
        multipliers = solution[len(free):]
        np.testing.assert_allclose(actions.ravel()[free], -C.T @ multipliers, rtol=0, atol=1e-9)
        np.testing.assert_allclose(C @ q[free], 0, rtol=0, atol=1e-11)
        gap = difference[:, 2] @ q
        if all(actions[i, 2] > 1e-6 if active else gap[i] > 1e-9
               for i, active in enumerate(closed, 1)):
            candidates.append((q, actions, closed))
    if len(candidates) != 1:
        raise ValueError(f"Expected one admissible contact set, got {len(candidates)}")
    q, actions, closed = candidates[0]
    motion = q.reshape(-1, 6)

    def plant(v):
        return np.r_[R.T @ v[:3], R.T @ v[3:]]

    states = ["anchor"] + ["seated" if active else "lifted" for active in closed]
    return [dict(state=states[i], pipe=plant(motion[i]), rack=motion[j],
                 seat=plant(seat[i] @ q), on_pipe=plant(actions[i]), on_rack=actions[j])
            for i, j in enumerate(rack_ports)]


if __name__ == "__main__":
    req = json.loads(REQUEST.read_text())
    rows = [dict(scale=s, label=label, ports=solve(req, s, label == "OPE"))
            for s in (1, 4) for label in ("SUS", "OPE")]
    # Round only when writing the reference.
    def vector(v):
        return [round(float(x), 13) if abs(x) > 1e-12 else 0 for x in v]

    # One port per line to make changes easy to spot.
    def case(row):
        ports = ",\n".join("    " + json.dumps(p, default=vector, allow_nan=False)
                            for p in row["ports"])
        return ('  {"scale": %d, "label": "%s", "ports": [\n%s\n  ]}'
                % (row["scale"], row["label"], ports))

    (HERE / "reference.json").write_text("[\n" + ",\n".join(map(case, rows)) + "\n]\n")
