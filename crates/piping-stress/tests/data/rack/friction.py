"""Independent 2D Coulomb friction reference for docs/examples/rack-braced.json.

Run with Python 3 and NumPy. Units are m, kN, rad. No piping or rack solver is
invoked; the linear model is the one of ``generate.py`` (scale 1), whose
``beam`` and ``skew`` helpers are imported, and it is checked against
``generate.solve`` with zero friction.

Contact model at the three rests (pipe nodes 2, 3, 4), all with mu = 0.25:

* Normal: rigid and unilateral. gap = uz(pipe) - uz(seat) >= 0, N >= 0,
  N * gap = 0. The initial gap is zero.
* Tangential: rigid stick (no elastic slip). The tangential relative position
  is s = u_xy(pipe) - u_xy(seat) in rack axes, s = 0 at the start.
* Slip: Coulomb with maximum dissipation and the current (end of step) normal
  force, discretised by backward Euler on the relative tangential increment
  ds = s_n - s_{n-1}: T = -mu * N * ds / |ds| and |T| <= mu * N when ds = 0.
* The origin of every increment is the relative tangential position of the
  previous step, also when the rest was open there and closes now. The true
  touch-down point lies somewhere inside the step, so a rest that closes
  during a step carries some free flight into its first slip increment; this
  is a discretisation limit and it shrinks with the step size.

History, every step solved as one static problem:

* step 0: from the unloaded state to SUS in one proportional step. SUS holds
  weight, pressure (Bourdon strain) and the two rack nodal loads.
* steps 1..n: linear interpolation of the load vector SUS -> OPE, where OPE
  adds the 60 K rise and the two pipe nodal loads. Rack loads stay constant.
* steps n+1..2n: OPE -> SUS back again.

Every step is solved twice with independent algorithms on the condensed
contact problem w = w0 + G F (w: relative pipe-seat displacement, F: force of
the rest on the pipe, 3 components per rest):

1. Enumeration of the 27 open/stick/slip sets. For slip sets the unknown slip
   directions are found by multi-start Newton on the angles; each candidate is
   kept only if it is admissible. The number of distinct admissible solutions
   is reported (uniqueness check).
2. A monolithic Alart-Curnier semismooth Newton iteration on F.

Both must agree. The full 66-dof equilibrium is then rebuilt from F and the
run stops if any check (equilibrium, rack-side transport, global resultant,
slip sign, cone) exceeds 1e-9.

Output, friction.json: full histories for 8 and 16 steps per ramp (both
algorithms, uniqueness checked), the 8 vs 16 comparison at common load levels,
the mean slip directions while heating and cooling, and OPE / final SUS values
for 8, 16, 32, 64 and 128 steps per ramp (the last three with the monolithic
iteration only) to show the step-size trend.
"""
import importlib.util
import itertools
import json
from pathlib import Path

import numpy as np

# NumPy 2.0 with Apple Accelerate raises spurious floating point warnings in
# matmul; every result used here is checked for finiteness or by a residual.
np.seterr(all="ignore")

HERE = Path(__file__).resolve().parent
REQUEST = HERE.parents[4] / "docs/examples/rack-braced.json"

_spec = importlib.util.spec_from_file_location("rack_generate", HERE / "generate.py")
generate = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(generate)

MU = 0.25
RESTS = (1, 2, 3)  # attachment index = pipe node - 1
RACK_PORTS = np.arange(7, 11)  # rack nodes 4..7 in the 11-node numbering
FREE = np.r_[0:24, 36:66]  # rack nodes 1 and 2 fixed
R = np.array([[.8, -.6, 0], [.6, .8, 0], [0, 0, 1]])  # plant -> rack axes

TOL_N = 1e-9        # kN, a closed rest must push at least this much
TOL_GAP = 1e-12     # m, an open rest must be at least this far
TOL_SLIP = 1e-13    # m, a slipping rest must move at least this much
TOL_CONE = 1e-9     # relative, stick admissibility |T| <= mu N (1 + tol)
TOL_SAME = 1e-9     # kN, two candidates with closer forces are one solution


def model(request):
    """Return K, the SUS and OPE load vectors and the attachment rows."""
    frame = request["study"]["frame"]
    net = request["network"]
    pipes = [R @ (np.array(n["position"]) - [10, -4, 2]) + [.15, .2, 3.35]
             for n in net["nodes"]]
    rack = [[n["x"], n["y"], n["z"]] for n in
            (frame["nodes"][str(i)] for i in range(1, 8))]
    xyz = np.array(pipes + rack)
    E, nu = 200e6, .3
    K = np.zeros((66, 66))
    rack_load = np.zeros(66)
    for member in frame["elements"].values():
        generate.beam(K, rack_load, member["nodeI"] + 3, member["nodeJ"] + 3,
                      xyz, E, nu, .006, 5e-5, 1e-4)
    for load in frame["loads"]:
        d = load["data"]
        i = 6 * (d["nodeId"] + 3)
        rack_load[i:i + 6] += [d[k] for k in ("fx", "fy", "fz", "mx", "my", "mz")]

    od, bore = .1683, .1683 - 2 * .00711
    area = np.pi * (od**2 - bore**2) / 4
    inertia = np.pi * (od**4 - bore**4) / 64
    water = np.pi * bore**2 / 4
    weight = 9.80665 * (7850 * area + 998.2 * water) / 1000
    bourdon = (1 - 2 * nu) * 1000 * water / (E * area)
    thermal = 60 * 1.2e-5
    pipe_sus = np.zeros(66)
    pipe_hot = np.zeros(66)
    scratch = np.zeros((66, 66))
    for n in range(3):
        generate.beam(K, pipe_sus, n, n + 1, xyz, E, nu, area, inertia,
                      2 * inertia, weight, bourdon)
        generate.beam(scratch, pipe_hot, n, n + 1, xyz, E, nu, area, inertia,
                      2 * inertia, 0., thermal)
    for node, load in net["stressData"]["cases"]["HOT"]["loads"].items():
        i = 6 * (int(node) - 1)
        pipe_hot[i:i + 6] += np.r_[R @ load[:3], R @ load[3:]]

    seat = np.eye(66).reshape(11, 6, 66)[RACK_PORTS]
    for i in range(4):
        seat[i, :3] -= generate.skew(xyz[i] - xyz[RACK_PORTS[i]]) @ seat[i, 3:]
    difference = np.eye(66)[:24].reshape(4, 6, 66) - seat
    f_sus = rack_load + pipe_sus
    return dict(K=K, xyz=xyz, f_sus=f_sus, f_ope=f_sus + pipe_hot, seat=seat,
                anchor=difference[0], contact=np.vstack([difference[i, :3] for i in RESTS]))


class Condensed:
    """Linear response with the anchor tied and the rests replaced by forces.

    K q = f + A^T a + D^T F,  A q = 0,  w = D q = w0(f) + G F.
    """

    def __init__(self, m):
        self.m = m
        K = m["K"][np.ix_(FREE, FREE)]
        A = m["anchor"][:, FREE]
        self.kkt = np.block([[K, -A.T], [A, np.zeros((6, 6))]])
        D = m["contact"][:, FREE]
        unit = np.linalg.solve(self.kkt, np.r_[D.T, np.zeros((6, 9))])
        G = D @ unit[:len(FREE)]
        assert np.isfinite(G).all()
        assert np.abs(G - G.T).max() <= 1e-12 * np.abs(G).max()
        self.G = (G + G.T) / 2
        assert np.linalg.eigvalsh(self.G).min() > 0

    def free_response(self, f):
        return self.m["contact"] @ self.full(f, np.zeros(9))[0]

    def full(self, f, F):
        """Displacements and anchor multipliers for loads f and rest forces F."""
        rhs = np.r_[f[FREE] + self.m["contact"][:, FREE].T @ F, np.zeros(6)]
        sol = np.linalg.solve(self.kkt, rhs)
        q = np.zeros(66)
        q[FREE] = sol[:len(FREE)]
        return q, sol[len(FREE):]


def classify(F, w, t_prev, mu):
    """Return the state of each rest and whether the solution is admissible."""
    states, ok = [], True
    for i in range(3):
        Fi, wi, ds = F[3*i:3*i+3], w[3*i:3*i+3], w[3*i:3*i+2] - t_prev[i]
        N, T = Fi[2], np.hypot(*Fi[:2])
        slide = np.hypot(*ds)
        if N <= TOL_N:
            states.append("open")
            ok &= abs(N) <= TOL_N and T <= TOL_N and wi[2] >= -TOL_GAP
        elif slide <= TOL_SLIP:
            states.append("stick")
            ok &= abs(wi[2]) <= TOL_GAP and T <= mu * N * (1 + TOL_CONE) + TOL_N
        else:
            states.append("slip")
            target = -mu * N * ds / slide
            ok &= abs(wi[2]) <= TOL_GAP and np.hypot(*(Fi[:2] - target)) <= 1e-9 * max(1, N)
    return states, bool(ok)


def solve_set(G, w0, t_prev, mu, states, angles):
    """Linear solve of one contact set with fixed slip angles."""
    cols, rows, rhs, layout = [], [], [], []
    for i, s in enumerate(states):
        if s == "stick":
            for k in range(3):
                e = np.zeros(9)
                e[3*i+k] = 1
                cols.append(e)
            rows += [3*i, 3*i+1, 3*i+2]
            rhs += [t_prev[i][0], t_prev[i][1], 0.]
            layout.append((i, "stick"))
        elif s == "slip":
            th = angles[[j for j, x in enumerate(states) if x == "slip"].index(i)]
            e = np.zeros(9)
            e[3*i:3*i+3] = [-mu * np.cos(th), -mu * np.sin(th), 1]
            cols.append(e)
            rows.append(3*i+2)
            rhs.append(0.)
            layout.append((i, "slip"))
    F = np.zeros(9)
    if cols:
        B = np.array(cols).T
        M = (G @ B)[rows]
        x = np.linalg.solve(M, np.array(rhs) - w0[rows])
        F = B @ x
    return F, w0 + G @ F


def enumerate_solutions(G, w0, t_prev, mu):
    """All admissible solutions found by enumerating the 27 contact sets."""
    found = []
    for states in itertools.product(("open", "stick", "slip"), repeat=3):
        slips = [i for i, s in enumerate(states) if s == "slip"]
        k = len(slips)
        if mu == 0:
            # Frictionless: tangential forces vanish and angles are irrelevant.
            if "stick" in states:
                continue
            k_angles = 0
        else:
            k_angles = k

        def residual(th):
            F, w = solve_set(G, w0, t_prev, mu, states, th)
            out = []
            for j, i in enumerate(slips):
                ds = w[3*i:3*i+2] - t_prev[i]
                out.append(np.cos(th[j]) * ds[1] - np.sin(th[j]) * ds[0])
            return np.array(out), F, w

        if k_angles == 0:
            starts = [np.zeros(k)]
        else:
            grid = np.linspace(0, 2 * np.pi, 12 if k < 3 else 8, endpoint=False)
            starts = [np.array(p) for p in itertools.product(grid, repeat=k)]
        seen = []
        for th in starts:
            try:
                for _ in range(60 if k_angles else 1):
                    if not k_angles:
                        break
                    r, _, _ = residual(th)
                    J = np.empty((k, k))
                    for j in range(k):
                        h = np.zeros(k)
                        h[j] = 1e-7
                        J[:, j] = (residual(th + h)[0] - residual(th - h)[0]) / 2e-7
                    step = np.linalg.lstsq(J, -r, rcond=None)[0]
                    step = np.clip(step, -0.5, 0.5)
                    th = th + step
                    if np.abs(step).max() < 1e-14:
                        break
                r, F, w = residual(th)
            except np.linalg.LinAlgError:
                continue
            if k_angles and np.abs(r).max() > 1e-14:
                continue
            got, ok = classify(F, w, t_prev, mu)
            if mu == 0:
                got = ["slip" if g == "stick" else g for g in got]
            if ok and list(got) == list(states):
                if not any(np.abs(F - x).max() < TOL_SAME for x in seen):
                    seen.append(F)
                    found.append((tuple(states), F, w))
    # Merge identical solutions reached from different sets (boundary cases).
    unique = []
    for s, F, w in found:
        if not any(np.abs(F - u[1]).max() < TOL_SAME for u in unique):
            unique.append((s, F, w))
    return unique


def alart_curnier(G, w0, t_prev, mu, F0):
    """Monolithic semismooth Newton on the Alart-Curnier contact residual."""
    r = 1 / np.mean(np.diag(G))

    def phi(F):
        w = w0 + G @ F
        out = np.empty(9)
        for i in range(3):
            Fi, wi, ds = F[3*i:3*i+3], w[3*i:3*i+3], w[3*i:3*i+2] - t_prev[i]
            n = max(0., Fi[2] - r * wi[2])
            out[3*i+2] = Fi[2] - n
            tau = Fi[:2] - r * ds
            rho = mu * n
            norm = np.hypot(*tau)
            proj = tau if norm <= rho else (rho * tau / norm if norm > 0 else tau * 0)
            out[3*i:3*i+2] = Fi[:2] - proj
        return out

    F = F0.copy()
    for _ in range(200):
        p = phi(F)
        if np.abs(p).max() < 1e-13:
            break
        J = np.empty((9, 9))
        for j in range(9):
            h = np.zeros(9)
            h[j] = 1e-7 * max(1, abs(F[j]))
            J[:, j] = (phi(F + h) - phi(F - h)) / (2 * h[j])
        d = np.linalg.lstsq(J, -p, rcond=None)[0]
        a = 1.
        while a > 1e-6 and np.abs(phi(F + a * d)).max() >= np.abs(p).max() * (1 - 1e-4 * a):
            a /= 2
        F = F + a * d
    return F, np.abs(phi(F)).max()


def history(steps):
    """Load factors: step 0 is SUS, then SUS -> OPE and OPE -> SUS."""
    up = [(k / steps, "SUS->OPE") for k in range(1, steps + 1)]
    down = [(1 - k / steps, "OPE->SUS") for k in range(1, steps + 1)]
    return [(0., "SUS")] + up + down


def plant(v):
    return np.r_[R.T @ v[:3], R.T @ v[3:]] if len(v) == 6 else R.T @ v


def run(request, steps, mu=MU, enumerate_sets=True):
    """Solve the load history; return one row per step.

    With enumerate_sets=False only the monolithic iteration is used (fast,
    without the uniqueness check); it serves the step-size study.
    """
    m = model(request)
    c = Condensed(m)
    K, xyz = m["K"], m["xyz"]
    t_prev = [np.zeros(2) for _ in range(3)]
    F_prev = np.zeros(9)
    was_open = [False] * 3
    dissipated = np.zeros(3)
    rows = []
    for index, (lam, phase) in enumerate(history(steps)):
        f = m["f_sus"] + lam * (m["f_ope"] - m["f_sus"])
        w0 = c.free_response(f)
        F_ac, res_ac = alart_curnier(c.G, w0, t_prev, mu, F_prev)
        if enumerate_sets:
            sols = enumerate_solutions(c.G, w0, t_prev, mu)
            if len(sols) != 1:
                raise ValueError(f"step {index}: {len(sols)} admissible solutions")
            states, F, w = sols[0]
            if res_ac > 1e-12 or np.abs(F_ac - F).max() > 1e-9:
                raise ValueError(f"step {index}: Alart-Curnier disagrees ({res_ac:.1e})")
        else:
            if res_ac > 1e-12:
                raise ValueError(f"step {index}: Alart-Curnier residual {res_ac:.1e}")
            F, w = F_ac, w0 + c.G @ F_ac
            states, ok = classify(F, w, t_prev, mu)
            if not ok:
                raise ValueError(f"step {index}: Alart-Curnier result not admissible")

        q, a = c.full(f, F)
        actions = (K @ q - f).reshape(-1, 6)
        motion = q.reshape(-1, 6)
        # Equilibrium of the 54 free dofs with the anchor and rest forces.
        residual = K @ q - f - m["anchor"].T @ a - m["contact"].T @ F
        eq_free = np.abs(residual[FREE]).max()
        # Rack side: K q - f at each rack port must equal the arm transport of
        # the reversed pipe action, built here from F and the anchor multipliers.
        transport = 0.
        pipe_actions = [a] + [np.r_[F[3*j:3*j+3], 0, 0, 0] for j in range(3)]
        for i, act in enumerate(pipe_actions):
            r = xyz[i] - xyz[RACK_PORTS[i]]
            expect = -np.r_[act[:3], act[3:] + np.cross(r, act[:3])]
            transport = max(transport, np.abs(actions[RACK_PORTS[i]] - expect).max(),
                            np.abs(actions[i] - act).max())
        # Global resultant about the rack origin: applied loads plus base reactions.
        loads = f.reshape(-1, 6).copy()
        loads[4:6] += actions[4:6]  # rack nodes 1 and 2 are the fixed bases
        resultant = np.r_[loads[:, :3].sum(0),
                          (np.cross(xyz, loads[:, :3]) + loads[:, 3:]).sum(0)]
        sign = cone = 0.
        rest_rows = []
        for j, i in enumerate(RESTS):
            Fi, wi = F[3*j:3*j+3], w[3*j:3*j+3]
            ds = wi[:2] - t_prev[j]
            T, N = Fi[:2], Fi[2]
            work = -float(T @ ds)
            dissipated[j] += work
            if states[j] == "slip":
                sign = max(sign, abs(1 + T @ ds / (np.hypot(*T) * np.hypot(*ds))))
            if N > TOL_N:
                cone = max(cone, np.hypot(*T) / (mu * N) - 1)
            rest_rows.append(dict(
                node=i + 1, state=states[j], reclosed=was_open[j] and states[j] != "open",
                normal=N, friction=plant(np.r_[T, 0])[:2],
                cone=np.hypot(*T) / (mu * N) if N > TOL_N else 0.,
                gap=wi[2], position=plant(np.r_[wi[:2], 0])[:2],
                increment=plant(np.r_[ds, 0])[:2], slide=np.hypot(*ds),
                work=work, dissipated=dissipated[j],
                on_pipe=plant(actions[i]), on_rack=actions[RACK_PORTS[i]],
                pipe=plant(motion[i]), seat=plant(m["seat"][i] @ q)))
        checks = dict(equilibrium=eq_free, transport=transport,
                      resultant=np.abs(resultant).max(), slip_sign=sign,
                      cone_excess=max(cone, 0.), alart_curnier_residual=res_ac)
        if enumerate_sets:
            checks.update(alart_curnier_vs_enumeration=np.abs(F_ac - F).max(),
                          admissible_sets=len(sols))
        bad = {k: v for k, v in checks.items()
               if k not in ("admissible_sets",) and v > 1e-9}
        if bad:
            raise ValueError(f"step {index}: failed checks {bad}")
        rows.append(dict(
            step=index, phase=phase, load=lam,
            anchor=dict(on_pipe=plant(actions[0]), on_rack=actions[RACK_PORTS[0]],
                        pipe=plant(motion[0])),
            checks=checks, rests=rest_rows))
        t_prev = [w[3*j:3*j+2].copy() for j in range(3)]
        was_open = [st == "open" for st in states]
        F_prev = F
    return rows, m


def frictionless_check(request):
    """mu = 0 must reproduce generate.solve at SUS and OPE (scale 1)."""
    worst = 0.
    rows, _ = run(request, 1, mu=0.)
    for row, label in ((rows[0], "SUS"), (rows[1], "OPE")):
        ref = generate.solve(request, 1, label == "OPE")
        for j, port in enumerate(ref[1:]):
            mine = row["rests"][j]
            want = {"seated": "stick", "lifted": "open"}[port["state"]]
            if mine["state"] not in (want, "slip"):
                raise ValueError(f"{label} rest {j+2}: {mine['state']} vs {port['state']}")
            for key in ("pipe", "seat", "on_pipe", "on_rack"):
                worst = max(worst, np.abs(np.asarray(mine[key]) - port[key]).max())
        worst = max(worst, np.abs(row["anchor"]["on_pipe"] - ref[0]["on_pipe"]).max())
    if worst > 1e-9:
        raise ValueError(f"frictionless mismatch {worst:.2e}")
    return worst


def sensitivity(coarse, fine):
    """Compare runs of n and 2n steps at the common load levels."""
    out = []
    for k, row in enumerate(coarse):
        other = fine[0 if k == 0 else 2 * k]
        assert abs(other["load"] - row["load"]) < 1e-15
        diff = dict(step=row["step"], load=row["load"], phase=row["phase"],
                    states=[r["state"] for r in row["rests"]],
                    states_fine=[r["state"] for r in other["rests"]])
        for key in ("normal", "friction", "position", "gap"):
            diff[key] = max(float(np.abs(np.asarray(a[key]) - b[key]).max())
                            for a, b in zip(row["rests"], other["rests"]))
        out.append(diff)
    return out


def convergence(runs):
    """Rest results at OPE and at the final SUS for every step count."""
    out = []
    for label, pick in (("OPE", lambda rows: rows[(len(rows) - 1) // 2]),
                        ("SUS end", lambda rows: rows[-1])):
        for n, rows in runs.items():
            row = pick(rows)
            out.append(dict(point=label, steps_per_ramp=n,
                            rests=[dict(node=r["node"], state=r["state"], normal=r["normal"],
                                        friction=r["friction"], position=r["position"],
                                        dissipated=r["dissipated"]) for r in row["rests"]]))
    return out


def reversal(rows):
    """Slip direction while heating against while cooling, per rest."""
    n = (len(rows) - 1) // 2
    out = []
    for j in range(3):
        def mean_dir(part):
            v = sum(np.asarray(r["rests"][j]["increment"]) for r in part
                    if r["rests"][j]["state"] == "slip")
            return v / np.hypot(*v) if np.hypot(*v) > 0 else None
        up, down = mean_dir(rows[1:n+1]), mean_dir(rows[n+1:])
        out.append(dict(node=j + 2,
                        heating=None if up is None else up,
                        cooling=None if down is None else down,
                        cosine=None if up is None or down is None else float(up @ down),
                        residual_position=rows[-1]["rests"][j]["position"],
                        residual_friction=rows[-1]["rests"][j]["friction"],
                        sus_start_friction=rows[0]["rests"][j]["friction"]))
    return out


def number(x):
    x = float(x)
    return 0 if abs(x) < 1e-13 else round(x, 13)


def encode(o):
    if isinstance(o, np.ndarray):
        return [number(x) for x in o]
    if isinstance(o, (float, np.floating)):
        return number(o)
    if isinstance(o, dict):
        return {k: encode(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [encode(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    return o


if __name__ == "__main__":
    req = json.loads(REQUEST.read_text())
    zero = frictionless_check(req)
    runs = {n: run(req, n)[0] for n in (8, 16)}
    fine = {n: run(req, n, enumerate_sets=False)[0] for n in (32, 64, 128)}
    sens = sensitivity(runs[8], runs[16])
    conv = convergence({**runs, **fine})
    meta = dict(
        source="docs/examples/rack-braced.json", generator="friction.py", mu=MU,
        units="m, kN, kN m, rad",
        axes=("pipe, seat, on_pipe, friction, position, increment in plant axes; "
              "on_rack in rack axes, as in reference.json"),
        model=("rigid unilateral normal, rigid stick, Coulomb slip with maximum "
               "dissipation and end-of-step normal (backward Euler on the relative "
               "tangential increment); origin of an increment is the previous step"),
        history=("step 0: unloaded -> SUS in one step; then n steps SUS -> OPE and "
                 "n steps OPE -> SUS on a linear load factor; rack loads constant"),
        fields=dict(
            normal="N of the rest on the pipe, upward positive",
            friction="tangential force of the rest on the pipe",
            cone="|T| / (mu N), 1 when slipping",
            gap="uz(pipe) - uz(seat), positive when lifted",
            position="relative tangential position pipe - seat",
            increment="position minus position of the previous step",
            slide="|increment|",
            work="-T . increment, energy dissipated in the step (>= 0)",
            dissipated="cumulative work",
            on_pipe="6-vector action at the pipe node from K q - f",
            on_rack="6-vector action at the rack node from K q - f (external rack load excluded)",
            reclosed="the rest was open at the previous step and is closed now",
            reversal="mean slip direction while heating and while cooling, per run",
            convergence=("OPE and final SUS for 8, 16 (enumerated) and 32, 64, 128 "
                         "(monolithic only) steps per ramp")),
        checks=dict(frictionless_vs_generate=zero,
                    tolerances=dict(normal=TOL_N, gap=TOL_GAP, slip=TOL_SLIP)))
    out = dict(meta=meta, runs=[dict(steps_per_ramp=n, steps=rows) for n, rows in runs.items()],
               reversal={str(n): reversal(rows) for n, rows in runs.items()},
               sensitivity_8_vs_16=sens, convergence=conv)

    def dump(o, indent=0):
        pad = " " * indent
        if isinstance(o, dict) and "step" in o and "rests" in o:
            head = {k: v for k, v in o.items() if k != "rests"}
            body = ",\n".join(pad + "    " + json.dumps(encode(r), allow_nan=False)
                              for r in o["rests"])
            return (pad + json.dumps(encode(head), allow_nan=False)[:-1]
                    + ', "rests": [\n' + body + "\n" + pad + "  ]}")
        return pad + json.dumps(encode(o), allow_nan=False)

    lines = ["{", '  "meta": ' + json.dumps(encode(meta), allow_nan=False) + ",", '  "runs": [']
    lines.append(",\n".join(
        '    {"steps_per_ramp": %d, "steps": [\n%s\n    ]}'
        % (r["steps_per_ramp"], ",\n".join(dump(s, 6) for s in r["steps"]))
        for r in out["runs"]) + "\n  ],")
    lines.append('  "reversal": ' + json.dumps(encode(out["reversal"]), allow_nan=False) + ",")
    lines.append('  "sensitivity_8_vs_16": [\n' + ",\n".join(
        "    " + json.dumps(encode(s), allow_nan=False) for s in sens) + "\n  ],")
    lines.append('  "convergence": [\n' + ",\n".join(
        "    " + json.dumps(encode(s), allow_nan=False) for s in conv) + "\n  ]")
    lines.append("}")
    (HERE / "friction.json").write_text("\n".join(lines) + "\n")
