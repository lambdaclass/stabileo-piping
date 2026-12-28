"""Independent printed-data checks for CAESAR II Tutorial A, E1 at node 10.

No solver output is read. The observations, dimensions, arm and sign convention
are from the public crates/piping-stress/tests/caesar_tutorial_a.rs.
The historical expression and alternate nominal dimensions are documented in
docs/CORE_4_TEE_COMPARISON.md. Bounds refer only to nearest-last-digit printing
and the stated expression. They are not design or solver acceptance criteria.
"""
from decimal import Decimal as D, getcontext
import json

getcontext().prec = 55
PI = D("3.1415926535897932384626433832795028841971693993751058209749")
IN_MM = D("25.4")
HALF = D("0.5")


def printed(text):
    value = D(text)
    half = HALF * D(10) ** value.as_tuple().exponent
    return (value - half, value + half)


def sub(a, b):
    return a[0]-b[1], a[1]-b[0]


def mul(k, interval):
    return tuple(sorted(k * x for x in interval))


def magnitude(interval):
    assert interval[0] <= interval[1] and interval[0] * interval[1] > 0
    return tuple(sorted(abs(x) for x in interval))


def mid(r):
    return (r[0]+r[1])/2


def overlaps(a, b):
    return a[0] <= b[1] and b[0] <= a[1]


# Assume nearest rounding to the precision shown in the public RESTRAINTS
# entries, whole lb for forces and tenths of ft-lb for moments.
FX = sub(printed("814"), printed("22"))
FZ = sub(printed("-776"), printed("-11"))
MX = sub(printed("-10173.6"), printed("-77.8"))
MY = sub(printed("-2975.2"), printed("-18.8"))
MZ = sub(printed("-5905.3"), printed("597.2"))
# OPE minus installed SUS. No intermediate load remains in the difference.
# p5-p10 = (0,-2,0) ft. Cross product adds (-2 Fz,0,+2 Fx).
MI = magnitude(sub(MZ, mul(-2, FX)))
MO = magnitude(sub(MX, mul(2, FZ)))
MT = magnitude(MY)
SB = printed("15865.1")
SE = printed("16004.9")
I_IN = printed("1.996")
I_OUT = printed("2.328")
# Table of the known solver disagreement, docs/VV_MANUAL.md section 5.22.
# Fixed sensitivity input from a calculated value shown to five decimals.
B31J_I_IN = (D("2.12531"),) * 2


def implied_modulus(sb=SB, se=SE):
    # Eliminate both bending factors via SE² - Sb² = (12 Mt / Z)².
    assert se[0] > sb[1] > 0
    return tuple(12 * MT[i] / (se[1-i]**2 - sb[i]**2).sqrt() for i in (0,1))


def required_out_of_plane(ii, mi=MI, mo=MO, sb=SB, se=SE):
    # Substitute for Z before solving for io. Bounds use the monotonicity
    # of the positive terms, including the two appearances of Sb.
    z = implied_modulus(sb,se)
    return tuple(((sb[i]*z[i]/12)**2-(ii[1-i]*mi[1-i])**2).sqrt()/mo[1-i]
                 for i in (0,1))


def annulus(d, t):
    return PI*(d**4-(d-2*t)**4)/(32*d)


def node40(d, t):
    # Independent CASE 4 check. The straight 35-40 ends along +Z.
    # Its anchor gives local bending and torsion directly. No tee factors.
    mx, my, mz = (magnitude(printed(v)) for v in ("-1758.1","281.8","-128.7"))
    sb, st = printed("1392.6"), printed("50.3")
    bending = tuple(12 * (mx[i]**2+my[i]**2).sqrt()/sb[1-i] for i in (0,1))
    torsion = tuple(6 * mz[i]/st[1-i] for i in (0,1))
    c = printed("0.0313")
    z = annulus(d,t-mid(c))
    corroded = tuple(annulus(d,t-v) for v in reversed(c))
    return dict(impliedZFromBendingIn3=bending, impliedZFromTorsionIn3=torsion,
                corrodedZIn3=z, zAllowingCorrosionRoundingIn3=corroded,
                centerSbPsi=12*(mid(mx)**2+mid(my)**2).sqrt()/z,
                centerStPsi=6*mid(mz)/z,
                overlapsBending=overlaps(bending,corroded),overlapsTorsion=overlaps(torsion,corroded))


def review_dimensions(d, t, *, displayed_factors=False):
    """Use inputs as two distinct nominal specifications, without fitting."""
    z = annulus(d,t)
    h = D("3.1")*2*t/(d-t)
    io = max(D(1),D("0.9")/h**(D(2)/3))
    ii = D("0.75")*io + D("0.25")

    if displayed_factors:
        ii, io = mid(I_IN), mid(I_OUT)

    def forward(mi, mo, mt):
        sb = 12*((ii*mi)**2+(io*mo)**2).sqrt()/z
        return sb,(sb**2+(12*mt/z)**2).sqrt()

    sb,se = forward(mid(MI),mid(MO),mid(MT))
    low,high = [forward(MI[i],MO[i],MT[i]) for i in (0,1)]
    lo_sb,hi_sb = low[0],high[0]
    # Necessary joint test. The same Sb must explain both displayed
    # numbers. Passing it is not proof of the commercial model inputs.
    lower = max(SB[0],lo_sb,(SE[0]**2-(12*MT[1]/z)**2).sqrt())
    upper = min(SB[1],hi_sb,(SE[1]**2-(12*MT[0]/z)**2).sqrt())
    lo_z,hi_z = implied_modulus()
    return dict(factors="displayed" if displayed_factors else "calculated",
                node40Case4=node40(d,t), zIn3=z, insideImpliedModulus=lo_z <= z <= hi_z,
                iIn=ii, iOut=io, factorsRoundToPrint=I_IN[0]<=ii<=I_IN[1] and I_OUT[0]<=io<=I_OUT[1],
                centerSbPsi=sb,centerSePsi=se, sbFromActionsPsi=(lo_sb,hi_sb),
                seFromActionsPsi=(low[1],high[1]), overlapsPrintedBending=overlaps((lo_sb,hi_sb),SB),
                minSbForPrintedSePsi=(SE[0]**2-(12*MT[1]/z)**2).sqrt(),
                feasibleSbIntervalPsi=(lower,upper) if lower<=upper else None)


def review():
    inch = (D("8.625"), D("0.322"))
    metric = (D("219.1")/IN_MM, D("8.18")/IN_MM)
    # A witness in both display intervals is enough to disprove an
    # exclusion based solely on the unit labels of rounded dimensions.
    metric_display = (printed("219.1"), printed("8.18"))
    witness = tuple(x*IN_MM for x in inch)
    return dict(status="hold", verdict=None,
                metricDisplayMm=dict(od=metric_display[0], wall=metric_display[1],
                    inchPairMm=witness, containsInchPair=all(
                        low <= v <= high for v, (low, high) in zip(witness, metric_display))),
                absoluteMomentIntervalsFtLb=dict(inPlane=MI,outOfPlane=MO,torsion=MT),
                impliedZIn3=implied_modulus(),
                requiredOutPlaneGivenPrintedInPlane=required_out_of_plane(I_IN),
                requiredOutPlaneGivenB31JRunInPlane=required_out_of_plane(B31J_I_IN),
                requiredOutPlaneIfAxesSwapped=required_out_of_plane(I_IN,MO,MI),
                nominalInch=review_dimensions(*inch),
                nominalMetric=review_dimensions(*metric),
                metricWithDisplayedFactors=review_dimensions(*metric, displayed_factors=True))


if __name__ == "__main__":
    print(json.dumps(review(), indent=2, default=float, allow_nan=False))
