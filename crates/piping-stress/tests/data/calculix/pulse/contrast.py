"""Analyse cross.py controls, optionally verifying published reference data."""
import json
import math
import sys
from pathlib import Path

PAIRS = ('AD', 'AC', 'BD', 'AB', 'CD')
AXES = 'XYZ'


def sub(x, y):
    return [a-b for a,b in zip(x,y)]


def norm(v):
    return math.hypot(*v)


def analyze(rows, clock):
    # Use the original fine peak as the common denominator, channel by
    # channel. Also expose percentages using the finer arm of each pair.
    assert set(rows) == set('ABCD')
    for vectors in rows.values():
        assert len(vectors) == len(clock) == 960
        assert all(len(v)==3 and all(map(math.isfinite,v)) for v in vectors)
    peak_i = max(range(len(clock)), key=lambda i: norm(rows['D'][i]))
    peak = norm(rows['D'][peak_i])
    axes = [max(map(abs,a)) for a in zip(*rows['D'])]
    assert peak > 0 and min(axes) > 0
    hist = {p:[sub(x,y) for x,y in zip(rows[p[0]], rows[p[1]])] for p in PAIRS}
    hist['interaction'] = [sub(x,y) for x,y in zip(hist['AC'],hist['BD'])]
    def idx(vs):
        return max(range(len(clock)), key=lambda i: norm(vs[i]))
    t = idx(hist['AD'])
    delta = hist['AD'][t]
    assert norm(delta) > 0
    summaries = {}
    for pair, vs in hist.items():
        j = idx(vs)
        p = sum(x*y for x,y in zip(vs[t],delta))/norm(delta)
        values = dict(maxNorm=norm(vs[j]), timeS=clock[j], vector=vs[j],
                      maxPctD=100*norm(vs[j])/peak, atAD=vs[t],
                      projectedPointsAtAD=100*p/peak, axis={})
        if pair in PAIRS:
            values['maxPctSecond']=100*norm(vs[j])/max(map(norm,rows[pair[1]]))
        for n,k in enumerate(AXES):
            h = max(range(len(clock)), key=lambda i: abs(vs[i][n]))
            values['axis'][k] = dict(signed=vs[h][n], timeS=clock[h],
                                     maxPctDaxis=100*abs(vs[h][n])/axes[n])
        summaries[pair] = values
    proj = {p:s['projectedPointsAtAD'] for p,s in summaries.items()}
    for a,b in [('AC','CD'),('AB','BD')]:
        assert math.isclose(proj[a]+proj[b], summaries['AD']['maxPctD'])
        for v,w,d in zip(hist[a],hist[b],hist['AD']):
            assert math.dist(sub(d,v), w) <= 1e-12 * peak  # arithmetic identity
    return dict(peakD=peak, peakTimeS=clock[peak_i], peakDaxis=axes, pairs=summaries,
                avgFixedTipPoints=(proj['AC']+proj['BD'])/2,
                avgChangedTipPoints=(proj['AB']+proj['CD'])/2)


def main():
    if not __debug__ or len(sys.argv) not in (2,3):
        raise SystemExit('Use python3 -B contrast.py path/to/controls.json [path/to/public/pulse]')
    data=json.loads(Path(sys.argv[1]).read_text())
    meta=data['checks']
    assert {k:(v['elementsPerM'],v['tipM']) for k,v in meta.items()} == {
        'A':(1,.125),'B':(1,.0625),'C':(2,.125),'D':(2,.0625)}
    assert len(data['midpointS']) == len(data['endS']) == 960
    for i,(mid,end) in enumerate(zip(data['midpointS'],data['endS'])):
        assert math.isclose(mid,(2*i+1)*.000625) and math.isclose(end,(i+1)*.00125)
    all_rows=data['cases']
    assert set(all_rows) == set("ABCD")
    assert all(set(v)==set(all_rows['D']) for v in all_rows.values())
    assert all(type(n) in (float, int) for arm in all_rows.values()
               for values in arm.values() for row in values for n in row)
    assert set(all_rows['D'])=={'N1_forceKn','N4_forceKn','N8_forceKn','N1_momentKnm','N8_momentKnm',
                               'N3_translationM','N4_translationM','N5_translationM','N6_translationM'}
    channels={}
    for key in all_rows['D']:
        unit = {'forceKn':'N','momentKnm':'Nm','translationM':'mm'}[key.split('_')[1]]
        series = {arm:[[x*1000 for x in row] for row in values[key]] for arm,values in all_rows.items()}
        clock=data['endS'] if unit=='mm' else data['midpointS']
        channels[key]=dict(unit=unit, **analyze(series,clock))
    if len(sys.argv)==3:
        root=Path(sys.argv[2])
        ref=json.loads((root/'three-axis-long.json').read_text())
        checks=json.loads((root/'three-axis-long-checks.json').read_text())
        assert all(ref[k]==data[k] for k in ('midpointS','endS'))
        assert ref['series']==all_rows['D']
        for key,row in channels.items():
            assert math.isclose(row['pairs']['AD']['maxPctD'],100*checks['meshChange'][key],
                                rel_tol=1e-13)
        print('Verified all 9 D histories, clocks and A-D peak metrics against the public fixture.')
    Path('summary.json').write_text(json.dumps(dict(checks=meta,channels=channels),indent=2,allow_nan=False)+'\n')
    doc = ['# CCX 2.24 regression tables','',
           'All pair differences are first minus second. Forces on pipe in N, moments in N m, translations in mm.',
           'Each vector percentage uses the same D peak for its channel. Times are seconds.',
           '', '| Channel | D peak | AD % | AC % | BD % | AB % | CD % | Interaction % | Mesh pp | Tip pp | t* |',
           '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
    axes = ['','## Independent axis maxima','',
            'Signed values at the largest absolute channel difference, followed by its time in seconds.',
            'Independent axis maxima do not form simultaneous vectors. D axis peak is absolute.',
            '', '| Channel | Axis | D axis peak | AD | AC | BD | AB | CD |',
            '|---|---|---:|---:|---:|---:|---:|---:|']
    for key,row in channels.items():
        pairs=row['pairs']
        name=key.split('_')[0]+' '+row['unit']
        maxima=' | '.join(f"{p['maxPctD']:.5f}" for p in pairs.values())
        doc.append(f"| {name} | {row['peakD']:.5f} | {maxima} | {row['avgFixedTipPoints']:.5f} | "
                   f"{row['avgChangedTipPoints']:.5f} | {pairs['AD']['timeS']:.6f} |")
        if row['unit']=='mm':
            continue
        for k,n in enumerate(AXES):
            cells=[pairs[p]['axis'][n] for p in PAIRS]
            values=' | '.join(f"{s['signed']:+.5f} @ {s['timeS']:.6f}" for s in cells)
            axes.append(f"| {name} | {n} | {row['peakDaxis'][k]:.5f} | {values} |")
    # Export the checked clocks and signed arrays only. The browser
    # recomputes its numbers from the selected pair at the native samples.
    view = Path(__file__).with_name("mesh-review.html").read_text()
    fields = {k: data[k] for k in ("midpointS", "endS", "cases")}
    payload = json.dumps(fields, allow_nan=False, separators=(",", ":")).replace("<", r"\u003c")
    Path("mesh-review.html").write_text(view.replace("__CONTROLS__", payload))
    Path('tables.md').write_text('\n'.join(doc+axes)+'\n')


if __name__=='__main__':
    main()
