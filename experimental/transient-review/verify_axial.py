#!/usr/bin/env python3
"""Independent checks for the axial pulse. Python standard library, no FE package. Optional engine comparison.
Scaled time T=t*c/L, coordinate X=x/L, travel U=(EA/L)*u in N and end forces in N.
"""
from fractions import Fraction as Q
from math import pi, sin, cos, atan, sqrt, floor, fsum, isfinite
import argparse
import json
import sys
from pathlib import Path

NUMERICAL = sqrt(sys.float_info.epsilon)

ALPHA = Q(3,8)
KNOTS = [(Q(0),0), (Q(1,2),80), (Q(1),0), (Q(3,2),-40), (Q(2),0)]
SLOPES = [(Q(0),160), (Q(1,2),-320), (Q(1),80), (Q(3,2),160), (Q(2),-80)]
OD, WALL, L = .1143, .00602, 4.
BORE = pi/4 * (OD-2*WALL)**2
METAL = pi/4 * OD**2 - BORE
EA = 200e9 * METAL
MU = 7850*METAL + 998.2*BORE
TAU = L * sqrt(MU / EA)


def load(t):
    for (a,x),(b,y) in zip(KNOTS,KNOTS[1:]):
        if a <= t <= b:
            return x + (y-x)*(t-a)/(b-a)
    return Q(0)


def area(t):
    # Exact integrated piecewise-linear applied force, zero before switch-on.
    return sum((x+load(min(t,b))) * max(Q(0),min(t,b)-a) / 2
               for (a,x),(b,_) in zip(KNOTS,KNOTS[1:]))


def images(t):
    # Odd reflection across both fixed ends. No Fourier evaluation here.
    def reaction(d):
        return sum(load(t-2*j-2+d)-load(t-2*j-d) for j in range(floor(t/2)+1))
    m = floor(t/2) + 1
    travel = sum(area(t-abs(2*j))-area(t-abs(2*j-2*ALPHA)) for j in range(-m,m+1))/2
    return reaction(ALPHA), reaction(1-ALPHA), travel


def fourier(t):
    # Dirichlet sine expansion of u_tt-u_XX=F delta(X-alpha), from rest.
    # Separate the static triangular field before differentiating at the ends.
    # C(x)=sum cos(n pi x)/(n pi)^2, S(x)=sum sin(n pi x)/(n pi)^3.
    def C(x):
        x %= 2
        return Q(1,6)-x/2+x*x/4
    def S(x):
        x %= 2
        return x/6-x*x/4+x**3/12
    a = ALPHA
    p = sum(jump*max(t-knot,Q(0)) for knot,jump in SLOPES)
    r0, r1, u = -(1-a)*p, -a*p, a*(1-a)*p
    for knot,jump in SLOPES:
        if knot > t: continue
        z = t-knot
        r0 += jump*(C(a-z)-C(a+z))
        r1 -= jump*(C(1+a-z)-C(1+a+z))
        u -= jump*(S(z)-(S(z+2*a)+S(z-2*a))/2)
    return r0,r1,u


def series(modes,segments,ticks,method):
    # Independent fixed-fixed bar. The "rod" branch has continuum eigenpairs,
    # "mesh" uses the exact consistent-mass FE eigenpairs and continuous time,
    # "discrete" evaluates their closed trapezoidal response. "recurrence"
    # integrates modal equilibrium from rest as a check on the closed formula.
    terms = []
    for n in range(1,modes+1):
        phase=n*pi/segments
        s=sin(n*pi*float(ALPHA))
        if method in ("instant","rod"):
            omega=n*pi
            gain=2*s
        else:
            omega=segments*sqrt(6*(1-cos(phase))/(2+cos(phase)))
            gain=6*s/(2+cos(phase))
        angle=omega if method in ("instant","rod","mesh") else 2*ticks*atan(omega/(2*ticks))
        terms.append((s,omega,gain,angle,phase))
    rows=[]
    prev=[(0.,0.)]*modes
    half=1/(ticks*2)
    for i in range(4*ticks):
        t=(i+1)/ticks
        p1=float(load(Q(i,ticks)))
        p2=float(load(Q(i+1,ticks)))
        f0=f1=u=0.
        for j,(s,w,g,angle,phase) in enumerate(terms):
            x,v=prev[j]
            if method=="recurrence":
                vm=(v+half*(g*(p1+p2)/2-w*w*x))/(1+(w*half)**2)
                y=x+2*half*vm
                v=2*vm-v
            else:
                transient=fsum(d*sin(angle*(t-float(k)))/w for k,d in SLOPES if k<=t)
                y=g*(p2-transient)/(w*w)
            mid=(x+y)/2
            if method=="instant":
                # Retained continuous modes at the observation instant,
                # before the endpoint average used for recovered loads.
                z=t-half
                wave=fsum(d*sin(w*(z-float(k)))/w for k,d in SLOPES if k<=z)
                mid=g*((p1+p2)/2-wave)/(w*w)
            accel=g*(p1+p2)/2-w*w*mid
            force = (-w*mid if method in ("instant","rod") else
                     sin(phase)*(-segments*mid + accel/(6*segments)))
            f0+=force
            f1+=(-1)**j*force
            u+=s*y
            prev[j]=(y,v)
        rows.append((f0,f1,u))
    return rows


def differences(a,b):
    assert len(a)==len(b)
    return [max(abs(x[k]-y[k]) for x,y in zip(a,b)) for k in range(3)]


def read_sweep(path):
    traces = {}
    for line in path.read_text().splitlines():
        if not line.startswith("{"):
            continue
        row = json.loads(line)
        assert row["format"] == "piping-axial/1" and row["verdict"] is None
        key = (row["ticksPerTransit"],row["modes"])
        assert key not in traces, ("duplicate",key)
        traces[key] = row
    assert set(traces) == {(t,n) for t in (64,256) for n in (4,8,16)}
    return traces


def numeric(x):
    return type(x) in (int,float) and isfinite(x)


def check_trace(row, ref, recurrence, peaks):
    ticks, modes = row["ticksPerTransit"], row["modes"]
    assert type(ticks) is int and type(modes) is int
    assert row["supportCheck"] == "review" and row["reducedModes"] == modes//2
    assert isinstance(row["stressIssues"],list) and row["stressVerified"] is (not row["stressIssues"])
    assert all(isinstance(x,str) for x in row["warnings"]+row["stressIssues"])
    assert all(numeric(row["modalMass"][k]) and 0 <= row["modalMass"][k] <= 1 for k in ("x","y","z","target"))
    assert len(row["frequenciesHz"]) == modes
    for n,f in enumerate(row["frequenciesHz"],1):
        c=cos(pi*n/80)
        expected=80*sqrt(6*(1-c)/(2+c))/(2*pi*TAU)
        assert numeric(f) and abs(f/expected-1) <= NUMERICAL, (n,f,expected)
    data=row["leftNRightNTravelM"]
    assert len(data) == len(row["midpointS"]) == len(row["endS"]) == 4*ticks
    assert all(len(x)==3 and all(map(numeric,x)) for x in data)
    assert row["dtS"] == row["endS"][0]
    for i,(mid,end) in enumerate(zip(row["midpointS"],row["endS"])):
        assert numeric(end) and abs(end/TAU-(i+1)/ticks) <= NUMERICAL
        assert mid == ((row["endS"][i-1] if i else 0)+end)/2
    scaled=[(a,b,u*EA/L) for a,b,u in data]
    same=[d/p for d,p in zip(differences(scaled,recurrence),peaks)]
    assert max(same) <= NUMERICAL, ("discrete recurrence mismatch",same)
    errors=[d/p for d,p in zip(differences(scaled,ref),peaks)]
    early=[max(abs(x[k]) for x,mid in zip(data,row["midpointS"]) if mid < d*TAU)
           for k,d in enumerate((ALPHA,1-ALPHA))]
    assert early == row["maxBeforeArrivalN"]
    return dict(engineVsRecurrence=same, engineVsContinuum=errors, maxBeforeArrivalN=early)


def main():
    if not __debug__: raise SystemExit("Run with assertions enabled, without -O")
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace",type=Path,help="Cargo log with all six PIPING_AXIAL_TRACE runs")
    parser.add_argument("--html",type=Path,help="write the checked traces to a standalone chart")
    args=parser.parse_args()
    if args.html and not args.trace:
        parser.error("--html requires --trace")
    traces=read_sweep(args.trace) if args.trace else {}
    grid=256
    exact=[]
    for j in range(8*grid+1):
        t=Q(j,2*grid)
        a=images(t)
        b=fourier(t)
        assert a==b,(t,a,b)
        exact.append(a)
    assert area(Q(2))==20 and images(Q(0))==(0,0,0)
    for k,d in enumerate((ALPHA,1-ALPHA)):
        assert all(exact[j][k]==0 for j in range(int(2*grid*d)+1))
        assert exact[int(2*grid*d)+1][k]<0
    report=dict(tauS=TAU,waveSpeedMS=L/TAU,EA=EA,mu=MU,firstHz=1/(2*TAU),
                exactTriples=len(exact),firstArrivalS=[float(d)*TAU for d in (ALPHA,1-ALPHA)],
                channelOrder=["leftForceN","rightForceN","sourceTravelM"],cases=[])
    for ticks in (64,256):
        scale=grid//ticks
        ref=[]
        for i in range(4*ticks):
            lo,mi,hi=[exact[(2*i+k)*scale] for k in range(3)]
            # Each delayed change of slope is an interval boundary.
            assert all(mi[k]==(lo[k]+hi[k])/2 for k in (0,1))
            ref.append(tuple(map(float,(*mi[:2],hi[2]))))
        peaks=[max(map(abs,x)) for x in zip(*ref)]
        exact_peaks=[*peaks[:2],peaks[2]*L/EA]
        if traces:
            for n in (4,8,16):
                traces[ticks,n]["exact"] = [(a,b,u*L/EA) for a,b,u in ref]
        for n in [4,8,16]:
            instant,rod,mesh,discrete,recurrence=(series(n,80,ticks,s) for s in
                                                  ("instant","rod","mesh","discrete","recurrence"))
            diffs={}
            for key,a,b in [("continuumTruncation",ref,instant),
                            ("endpointAverage",instant,rod),("meshAtSameModes",rod,mesh),
                            ("timeIntegration",mesh,discrete),("total",ref,discrete),
                            ("recurrenceVsClosedForm",discrete,recurrence)]:
                diffs[key]=[d/p for d,p in zip(differences(a,b),peaks)]
            assert all(isfinite(d) for v in diffs.values() for d in v)
            assert all(fsum(u*v for u,v in zip(x,y))>0 for x,y in zip(zip(*ref),zip(*discrete)))
            assert max(diffs["recurrenceVsClosedForm"]) <= NUMERICAL
            case=dict(ticks=ticks,modes=n,exactPeaks=exact_peaks,normalizedByExactPeak=diffs)
            if traces:
                case.update(check_trace(traces[ticks,n],ref,recurrence,peaks))
            report["cases"].append(case)
    if args.html:
        template=Path(__file__).with_name("axial.html").read_text()
        payload=json.dumps(dict(tauS=TAU,cases=list(traces.values())),allow_nan=False)
        args.html.write_text(template.replace("__AXIAL_DATA__",payload.replace("<",r"\u003c")))
    print(json.dumps(report,indent=2,allow_nan=False))


if __name__=="__main__":
    main()
