#!/usr/bin/env python3
"""Independent CCX 2.24 XYZ pulse on the DN100 line with a compliant support.
Place beside frame_dynamic.py. Run python3 -B /path/to/three_axis.py /path/to/ccx
in a fresh directory. Append --long for 1.2 s and impulse checks. Re-read without solving with --read-existing.
No piping output or stored reference fields are read.
"""
import json
import math
import re
import sys
from pathlib import Path

import frame_dynamic as base


DT = 0.00125
LONG = sys.argv[2:] == ["--long"]
COUNT = 960 if LONG else 256
DURATION = COUNT * DT
K = (30000., 40000., 50000.)  # N/m at N4, no preload or rotational stiffness
# Axis order XYZ. (loaded node, peak N, offset and width in 5 ms knots)
LOADS = ((6, 80., 0, 30), (3, -125., 8, 20), (5, 100., 4, 40))
PROBES = (3, 4, 5, 6)
SUPPORTS = (1, 4, 8)


def ordinate(i, axis):
    _, _, offset, width = LOADS[axis]
    j = i - offset
    return round(math.sin(math.pi * j / width) ** 2, 12) if 0 < j < width else 0.


def deck(mesh, step, *, tip=None):
    # Reuse only the public line geometry, B32R sections and massless ends.
    raw, _, end = base.deck(mesh, None, tip=tip)
    ids = [1 + 2 * mesh * s for s in [0, 4, 8, 11, 14, 19, 22, 26]]
    assert end == ids[-1]
    points = dict(enumerate(ids, 1))
    ground = end + 5
    lines = [raw.split("*NSET,NSET=OUT")[0].rstrip(), "*NODE", f"{ground},8.,3.,0."]
    for axis, k in enumerate(K, 1):
        lines += [
            f"*ELEMENT,TYPE=SPRING2,ELSET=K{axis}",
            f"{end+axis+6},{points[4]},{ground}",
            f"*SPRING,ELSET=K{axis}", f"{axis},{axis}", str(k),
        ]
    lines += [
        "*NSET,NSET=OUT", ",".join(map(str, ids + [ground])),
        "*BOUNDARY", "1,1,6", f"{end},1,6", f"{ground},1,3",
    ]
    if step is None:
        lines += ["*STEP", "*STATIC", "*CLOAD"]
        for a, (node, force, _, _) in enumerate(LOADS):
            lines += [f"{points[node]},{a+1},{force}"]
    else:
        for a in range(3):
            lines += [f"*AMPLITUDE,NAME=P{a}"]
            lines += [f"{i*.005:.6f},{ordinate(i,a):.12f}" for i in range(round(DURATION/.005) + 1)]
        lines += [f"*STEP,INC={10000 if LONG else 1000}", "*DYNAMIC,DIRECT,ALPHA=0.", f"{step},{DURATION}"]
        for a, (node, force, _, _) in enumerate(LOADS):
            lines += [f"*CLOAD,AMPLITUDE=P{a}", f"{points[node]},{a+1},{force}"]
        # ALL contains only the pipe and end caps. Add spring energy independently.
        lines += ["*EL PRINT,ELSET=ALL,TOTALS=ONLY", "ELKE,ELSE"]
    lines += [
        "*NODE PRINT,NSET=OUT,FREQUENCY=1", "U,RF",
        "*NODE FILE,OUTPUT=3D", "RF", "*END STEP",
    ]
    return "\n".join(lines) + "\n", points, ground


def static_balance(f, m):
    applied = {node: [force if a == b else 0. for b in range(3)]
               for a, (node, force, _, _) in enumerate(LOADS)}
    forces = {**applied, **f}
    moments = [base.cross(base.POINTS[n-1], v) for n, v in forces.items()]
    df = math.hypot(*base.add(*forces.values()))
    dm = math.hypot(*base.add(*moments, *m.values()))
    # Same DAT/FRD printing controls as the single-pulse reference.
    assert df < .001 and dm < .01
    return dict(forceResidualN=df, momentResidualNm=dm)


def case(name, mesh, step, *, tip=None):
    raw, at, ground = deck(mesh, step, tip=tip)
    dat = base.run(name, raw)
    u = base.tables(dat, "displacements")
    forces = base.tables(dat, "forces")
    ends = list(base.expanded(name))
    count = round(DURATION / step) if step else 1
    assert len(u) == len(forces) == len(ends) == count
    keys = set(at.values()) | {ground}
    result = []
    discrepancy = closure = 0.
    for i, ((t, x), (tf, rf), (te, ends_i)) in enumerate(zip(u, forces, ends), 1):
        assert abs(t - i * (step or 1.)) < 1.e-10 and tf == t and abs(te-t) < 1.e-9
        assert set(x) == set(rf) == keys
        for node in (at[1], at[8], ground):
            assert math.hypot(*x[node]) < 1.e-14
        # Ground is constrained and massless. Use its reported RF, never the
        # spring law nor RF on the moving pipe node, as the support reference.
        f = {1: rf[at[1]], 4: rf[ground], 8: rf[at[8]]}
        m = {1: ends_i[0][1], 8: ends_i[1][1]}
        assert all(math.isfinite(v) for pair in ends_i for vector in pair for v in vector)
        for j, n in enumerate([1, 8]):
            closure = max(closure, math.dist(f[n], ends_i[j][0]))
        predicted = [-k * d for k, d in zip(K, x[at[4]])]
        discrepancy = max(discrepancy, math.dist(predicted, f[4]))
        result.append((f, m, {n: x[at[n]] for n in PROBES}))
    # DAT gives 7 significant digits for each channel. Check signs at all
    # steps including reversals, allowing for independent decimal rounding.
    for f, _, probes in result:
        for a in range(3):
            predicted = -K[a] * probes[4][a]
            assert math.isclose(f[4][a], predicted, rel_tol=1.e-6), (f[4][a], predicted)
    if step is None:
        return static_balance(f, m)

    def energies(which):
        return [(float(t), float(v)) for t, v in re.findall(
            "total " + which + r" energy for set ALL and time\s+(\S+)\s+(\S+)", dat)]

    kinetic, internal = energies("kinetic"), energies("internal")
    assert len(kinetic) == len(internal) == count
    work = peak = residual = 0.
    old_f = old_u = [0.] * 3
    free = []
    per_knot = round(.005 / step)
    for i, ((t, x), (tk, ek), (ti, ei)) in enumerate(zip(u, kinetic, internal), 1):
        assert t == tk == ti and ek >= 0 and ei >= 0 and math.isfinite(ek + ei)
        j, r = divmod(i, per_knot)
        f = [force * (ordinate(j, a) + (ordinate(j+1, a) - ordinate(j, a))*r/per_knot)
             for a, (_, force, _, _) in enumerate(LOADS)]
        travel = [x[at[n]][a] for a, (n, _, _, _) in enumerate(LOADS)]
        work += sum((f[a]+old_f[a])*(travel[a]-old_u[a])/2 for a in range(3))
        old_f, old_u = f, travel
        spring = sum(k * d*d/2 for k, d in zip(K, x[at[4]]))
        energy = ek + ei + spring
        residual = max(residual, abs(work - energy))
        peak = max(peak, abs(work))
        if t >= .220:
            free.append(energy)
    assert work > 0 and math.isfinite(residual/peak)
    assert len(free) == round((DURATION-.220)/step)+1
    return result, dict(finalWorkJ=work, relativeEnergyResidual=residual/peak,
                        freeEnergyRangeOverFinalWork=(max(free)-min(free))/work,
                        anchorPrintDiscrepancyN=closure, springLawDiscrepancyN=discrepancy)


def series(data, stride):
    output = {}
    for quantity, slot, ids in (("forceKn", 0, SUPPORTS), ("momentKnm", 1, (1, 8)),
                                 ("translationM", 2, PROBES)):
        # CCX step = DT/2. Use odd steps for support midpoint samples,
        # even steps for displacement endpoints, on the same direct run.
        start = 0 if slot < 2 else stride - 1
        scale = 1. if slot == 2 else .001
        for node in ids:
            key = f"N{node}_{quantity}"
            output[key] = [[v * scale for v in row[slot][node]] for row in data[start::stride]]
    return output


def changes(a, b):
    assert a.keys() == b.keys()
    out = {}
    for name, ref in b.items():
        assert len(ref) == len(a[name]) == COUNT
        peak = max(math.hypot(*v) for v in ref)
        out[name] = max(math.dist(x,y) for x,y in zip(a[name], ref)) / peak
    return out


def check_momentum(rows):
    mesh, step = 2, DT/2
    source, points, _ = deck(mesh, step)
    raw = source.split("*NODE PRINT,NSET=OUT")[0] + "*NODE PRINT,NSET=PIPE,FREQUENCY=1\nU\n*END STEP\n"
    # CCX 2.24 may report zero V at moving interior B32R nodes. Recover
    # interval mean velocities independently, using U on every station.
    dat = base.run("displacements", raw)
    # Integrate the centreline quadratic velocity field of each massive
    # B32R member. Simpson weights are exact along its straight axis,
    # including for x cross v. The 3D expansion has rotary inertia absent
    # from this orbital angular momentum. Treat the latter as an estimate.
    pos, mass = {}, {}
    mode = None
    for line in raw.splitlines():
        if line.startswith("*"):
            mode = ("node" if line == "*NODE,NSET=PIPE" else
                    "beam" if line.startswith("*ELEMENT,TYPE=B32R,ELSET=L") else None)
        elif mode == "node":
            i, x, y, z = line.split(",")
            pos[int(i)] = [float(x), float(y), float(z)]
        elif mode == "beam":
            _, a, b, c = map(int, line.split(","))
            length = math.dist(pos[a], pos[c])
            assert length > 0 and math.dist(pos[a],pos[b]) == math.dist(pos[b],pos[c])
            for i, w in [(a,1), (b,4), (c,1)]:
                mass[i] = mass.get(i,0.) + base.METAL * base.DENSITY * length * w / 6.
    assert math.isclose(sum(mass.values()), (26.-2./(8*mesh))*base.METAL*base.DENSITY)
    displacement = base.tables(dat,"displacements")
    assert len(rows) == len(displacement)
    per = round(.005/step)
    old = [[0.,0.,0.],[0.,0.,0.]]
    impulse = [[0.,0.,0.],[0.,0.,0.]]
    peak = [0.,0.]
    error = [0.,0.]
    previous = {n:[0.]*3 for n in pos}
    for i, ((reactions, couples, probes), (t,u)) in enumerate(zip(rows, displacement),1):
        assert all(probes[n] == u[points[n]] for n in probes)
        v = {n:[(x-y)/step for x,y in zip(u[n],previous[n])] for n in u}
        previous=u
        assert set(v)==set(pos) and abs(t-i*step)<1.e-10
        j, r = divmod(i,per)
        all_forces = dict(reactions)
        for axis,(n,force,_,_) in enumerate(LOADS):
            assert n not in all_forces
            all_forces[n]=[0.,0.,0.]
            all_forces[n][axis]=force*((per-r)*ordinate(j,axis)+r*ordinate(j+1,axis))/per
        torque = [base.cross(base.POINTS[n-1], f) for n,f in all_forces.items()]
        current = [base.add(*all_forces.values()), base.add(*torque, *couples.values())]
        p = [[m*x for x in v[n]] for n,m in mass.items()]
        momenta = [base.add(*p), base.add(*(base.cross(pos[n],x) for n,x in zip(mass,p)))]
        for q in (0,1):
            last = impulse[q]
            impulse[q] = [x+step*(a+b)/2 for x,a,b in zip(last,old[q],current[q])]
            # At alpha=0, discrete travel divided by dt is the mean of
            # the two endpoint velocities. Compare like with like.
            mean = [(x+y)/2 for x,y in zip(last,impulse[q])]
            peak[q] = max(peak[q],math.hypot(*mean))
            error[q] = max(error[q],math.dist(mean,momenta[q]))
        old=current
    assert all(0.<v<math.inf for v in peak) and all(math.isfinite(x) for x in error)
    return dict(massKg=sum(mass.values()), maxImpulseNs=peak[0], maxImpulseErrorNs=error[0],
                relativeImpulseError=error[0]/peak[0], maxAngularImpulseNms=peak[1],
                maxOrbitalErrorNms=error[1], relativeOrbitalError=error[1]/peak[1])


def frequencies(mesh, *, tip=None, name=None):
    raw = deck(mesh, None, tip=tip)[0].split("*STEP")[0]
    dat = base.run(name or "modes"+str(mesh), raw+"*STEP\n*FREQUENCY\n8\n*END STEP\n")
    block = dat.split("E I G E N V A L U E   O U T")[1].split("P A R T I C I P A T I O N")[0]
    modes = [s.split() for s in block.splitlines() if re.match(r"\s+\d+\s+",s)]
    assert [int(v[0]) for v in modes] == list(range(1,9))
    values = [float(v[3]) for v in modes]
    assert values == sorted(values) and all(0. < x < math.inf for x in values)
    assert all(float(v[4]) == 0. for v in modes)
    assert min(values)*(DURATION-.220) > 1.
    return values


def main():
    if not __debug__ or len(sys.argv) != 2 and not LONG:
        raise SystemExit("Use python3 -B three_axis.py /path/to/ccx or --read-existing, optionally followed by --long")
    if sys.argv[1] != "--read-existing" and any(Path.cwd().iterdir()):
        raise SystemExit("Use an empty directory")
    checks = {"static": case("static", 2, None)}
    fine, checks["reference"] = case("reference", 2, DT/2)
    coarse, checks["coarse"] = case("coarse", 1, DT/2)
    slow, checks["largerStep"] = case("larger", 2, DT)
    if LONG:
        checks["frequenciesHz"] = frequencies(2)
        checks["coarseFrequenciesHz"] = frequencies(1)
        checks["freeCycles"] = (DURATION-.220) * checks["frequenciesHz"][0]
        checks["momentum"] = check_momentum(fine)
    rows = series(fine, 2)
    checks["meshChange"] = changes(series(coarse, 2), rows)
    checks["stepChangeAtEndpoints"] = changes(series(slow, 1), series(fine[1::2], 1))
    for name, vectors in rows.items():
        assert len(vectors) == COUNT
        assert all(sum(x*x for x in axis)>0 for axis in zip(*vectors)), name
    payload = dict(
        midpointS=[(i*DT+(i+1)*DT)/2 for i in range(COUNT)],
        endS=[(i+1)*DT for i in range(COUNT)],
        series=rows,
    )
    stem = "three-axis-long" if LONG else "three-axis"
    Path(stem+".json").write_text(json.dumps(payload, allow_nan=False, separators=(",", ":"))+"\n")
    Path(stem+"-checks.json").write_text(json.dumps(checks, allow_nan=False, indent=2)+"\n")
    print(json.dumps(checks, indent=2))


if __name__ == "__main__":
    main()
