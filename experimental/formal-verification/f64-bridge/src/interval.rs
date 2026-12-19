//! Outward-rounded interval arithmetic with exact directed rounding: each endpoint is
//! computed to nearest, its residual is recovered exactly (TwoSum for `+`, FMA for `·`, `/`
//! and `√`), and the endpoint steps one ulp outward only when the operation was inexact
//! (always below 2^-962, where an FMA residual could underflow). Stepping
//! unconditionally, as Stabileo's `certify::interval` does, is also sound but turns exact
//! zeros into ±5e-324, which then exceed production values that are exactly zero.
//!
//! Nothing here is trusted by the Lean checker: the upper endpoints are only *proposed*
//! as witnesses, and `PipingCertBundle.lean` re-checks every inequality exactly.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct I {
    pub lo: f64,
    pub hi: f64,
}

fn dn(x: f64) -> f64 {
    if x == 0.0 { -f64::from_bits(1) } else { x.next_down() }
}
fn up(x: f64) -> f64 {
    if x == 0.0 { f64::from_bits(1) } else { x.next_up() }
}

/// `r` is the round-to-nearest result and `e` the sign-correct residual `exact − r` (or a
/// value of the same sign). Directed results: unchanged when exact, one ulp out otherwise.
/// `tiny` forces widening where the residual itself may have underflowed.
/// Overflow: a lower end of `+∞` becomes `f64::MAX` (the exact value is finite or larger,
/// either way at least `MAX`), an upper end of `−∞` becomes `−MAX`.
fn rd(r: f64, e: f64, tiny: bool) -> f64 {
    if r == f64::INFINITY {
        f64::MAX
    } else if tiny || e < 0.0 {
        dn(r)
    } else {
        r
    }
}
fn ru(r: f64, e: f64, tiny: bool) -> f64 {
    if r == f64::NEG_INFINITY {
        -f64::MAX
    } else if tiny || e > 0.0 {
        up(r)
    } else {
        r
    }
}
/// Below this magnitude an FMA residual (product, quotient or square-root residual) may
/// fall under 2^-1074 and round to zero or lose its exactness, so the endpoint is widened
/// regardless. 2^-962 = 2^-1022 · 2^60 leaves more than the 106 bits a residual can need.
const TINY: f64 = f64::MIN_POSITIVE * (1u64 << 60) as f64;
/// `2^k` exactly, for a normal exponent `-1022 ≤ k ≤ 1023`.
fn pow2(k: i32) -> f64 {
    assert!((-1022..=1023).contains(&k));
    f64::from_bits(((k + 1023) as u64) << 52)
}
fn tiny(x: f64) -> bool {
    x.abs() < TINY
}

/// TwoSum: the error of `a + b` is exact, with no underflow caveat.
fn add_err(a: f64, b: f64) -> (f64, f64) {
    let s = a + b;
    let bb = s - a;
    (s, (a - (s - bb)) + (b - bb))
}
/// `a·b − p` through FMA; exact unless the product is in the subnormal range.
fn mul_err(a: f64, b: f64) -> (f64, f64, bool) {
    let p = a * b;
    (p, a.mul_add(b, -p), a != 0.0 && b != 0.0 && tiny(p))
}
fn mul_rd(a: f64, b: f64) -> f64 {
    let (p, e, t) = mul_err(a, b);
    rd(p, e, t)
}
fn mul_ru(a: f64, b: f64) -> f64 {
    let (p, e, t) = mul_err(a, b);
    ru(p, e, t)
}
/// `a/b` for `b > 0`; the residual `a − q·b` has the sign of `a/b − q`.
fn div_err(a: f64, b: f64) -> (f64, f64, bool) {
    let q = a / b;
    (q, (-q).mul_add(b, a), a != 0.0 && (tiny(q) || tiny(a)))
}
fn div_rd(a: f64, b: f64) -> f64 {
    let (q, e, t) = div_err(a, b);
    rd(q, e, t)
}
fn div_ru(a: f64, b: f64) -> f64 {
    let (q, e, t) = div_err(a, b);
    ru(q, e, t)
}
/// `sqrt x` for `x ≥ 0`; the residual `x − s²` has the sign of `√x − s`.
fn sqrt_err(x: f64) -> (f64, f64, bool) {
    let s = x.sqrt();
    (s, (-s).mul_add(s, x), x != 0.0 && tiny(x))
}

impl I {
    pub fn pt(x: f64) -> I {
        I { lo: x, hi: x }
    }
    pub fn finite(&self) -> bool {
        self.lo.is_finite() && self.hi.is_finite() && self.lo <= self.hi
    }
    pub fn add(self, o: I) -> I {
        let (l, el) = add_err(self.lo, o.lo);
        let (h, eh) = add_err(self.hi, o.hi);
        I { lo: rd(l, el, false), hi: ru(h, eh, false) }
    }
    pub fn sub(self, o: I) -> I {
        self.add(o.neg())
    }
    pub fn neg(self) -> I {
        I { lo: -self.hi, hi: -self.lo }
    }
    pub fn mul(self, o: I) -> I {
        let pairs = [(self.lo, o.lo), (self.lo, o.hi), (self.hi, o.lo), (self.hi, o.hi)];
        let lo = pairs.iter().map(|&(a, b)| mul_rd(a, b)).fold(f64::INFINITY, f64::min);
        let hi = pairs.iter().map(|&(a, b)| mul_ru(a, b)).fold(f64::NEG_INFINITY, f64::max);
        I { lo, hi }
    }
    /// Division by an interval that is strictly positive.
    pub fn div(self, o: I) -> I {
        assert!(o.lo > 0.0, "division by a non-positive interval");
        let pairs = [(self.lo, o.lo), (self.lo, o.hi), (self.hi, o.lo), (self.hi, o.hi)];
        let lo = pairs.iter().map(|&(a, b)| div_rd(a, b)).fold(f64::INFINITY, f64::min);
        let hi = pairs.iter().map(|&(a, b)| div_ru(a, b)).fold(f64::NEG_INFINITY, f64::max);
        I { lo, hi }
    }
    pub fn abs(self) -> I {
        if self.lo >= 0.0 {
            self
        } else if self.hi <= 0.0 {
            self.neg()
        } else {
            I { lo: 0.0, hi: (-self.lo).max(self.hi) }
        }
    }
    pub fn sq(self) -> I {
        let a = self.abs();
        I { lo: mul_rd(a.lo, a.lo).max(0.0), hi: mul_ru(a.hi, a.hi) }
    }
    pub fn sqrt(self) -> I {
        let lo = if self.lo <= 0.0 {
            0.0
        } else {
            let (s, e, t) = sqrt_err(self.lo);
            rd(s, e, t).max(0.0)
        };
        let (s, e, t) = sqrt_err(self.hi.max(0.0));
        I { lo, hi: ru(s, e, t) }
    }
    /// `√(x² + y²)`, intersected with `max(|x|, |y|) ≤ hypot ≤ |x| + |y|`: squaring a tiny
    /// value and widening it one ulp (5e-324) would otherwise give a root of 2e-162.
    pub fn hypot(self, o: I) -> I {
        let (a, b) = (self.abs(), o.abs());
        // Scale by an exact power of two so the squares neither overflow nor underflow.
        let m = a.hi.max(b.hi);
        let r = if m.is_finite() && m > 0.0 && !(2f64.powi(-400)..2f64.powi(400)).contains(&m) {
            // Both 2^k and 2^-k must be finite normal numbers: `powi(1074)` is ∞ and its
            // reciprocal 0, which once turned hypot(2^-1074, 0) into [0, 0].
            let k = (m.log2().floor() as i32).clamp(-1022, 1022);
            let (s, inv) = (I::pt(pow2(-k)), I::pt(pow2(k)));
            let (x, y) = (a.mul(s), b.mul(s));
            x.sq().add(y.sq()).sqrt().mul(inv)
        } else {
            self.sq().add(o.sq()).sqrt()
        };
        let tri = a.add(b);
        I { lo: r.lo.max(a.lo.max(b.lo)), hi: r.hi.min(tri.hi) }
    }
    pub fn max(self, o: I) -> I {
        I { lo: self.lo.max(o.lo), hi: self.hi.max(o.hi) }
    }
    pub fn min(self, o: I) -> I {
        I { lo: self.lo.min(o.lo), hi: self.hi.min(o.hi) }
    }
}

#[cfg(test)]
mod tests {
    use super::I;
    #[test]
    fn hypot_of_the_smallest_subnormal_is_not_zero() {
        let x = I { lo: 0.0, hi: f64::from_bits(1) };
        let h = x.hypot(I::pt(0.0));
        assert!(h.hi >= f64::from_bits(1));
        let xx = I::pt(f64::from_bits(1)).div(I::pt(1.0 / 256.0)).div(I::pt(1000.0));
        let h = xx.hypot(I::pt(0.0));
        assert!(h.hi >= xx.hi && xx.hi > 0.0);
        // and at the other end: squares that would overflow
        let big = I::pt(f64::MAX);
        let h = big.hypot(big);
        assert!(h.lo >= f64::MAX && h.hi == f64::INFINITY);
        let h = I::pt(3.0 * 2f64.powi(-1000)).hypot(I::pt(4.0 * 2f64.powi(-1000)));
        assert!(h.lo <= 5.0 * 2f64.powi(-1000) && 5.0 * 2f64.powi(-1000) <= h.hi);
    }
}
