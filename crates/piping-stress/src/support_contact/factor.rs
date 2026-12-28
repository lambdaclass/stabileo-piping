/// Columns factored per panel. A panel of pivot rows stays in cache while the trailing
/// rows are swept once each, instead of the whole trailing matrix once per column.
const LU_PANEL: usize = 48;

/// Blocked form of the plain right-looking elimination kept as `dense_lu_reference` in the
/// tests. Every entry still receives `x -= m·p` for the same pivots in the same ascending
/// order, with the same multipliers, row exchanges, pivot threshold and zero-multiplier
/// skip, and Rust never contracts the product into a fused multiply-add: the solution is
/// bit-identical. Multipliers are stored below the diagonal, which the plain form never
/// reads again.
pub(super) fn dense_lu(a: &mut [f64], b: &mut [f64], n: usize, scale: f64) -> Option<()> {
    let mut active: Vec<(f64, usize)> = Vec::with_capacity(LU_PANEL);
    let mut p0 = 0;
    while p0 < n {
        let p1 = (p0 + LU_PANEL).min(n);
        // Panel: pivot search and elimination restricted to columns p0..p1 and `b`.
        for col in p0..p1 {
            let piv =
                (col..n).max_by(|&i, &j| a[i * n + col].abs().total_cmp(&a[j * n + col].abs()))?;
            if a[piv * n + col].abs() <= 1e-13 * scale {
                return None;
            }
            if piv != col {
                let (head, tail) = a.split_at_mut(piv * n);
                head[col * n..(col + 1) * n].swap_with_slice(&mut tail[..n]);
                b.swap(piv, col);
            }
            let (head, tail) = a.split_at_mut((col + 1) * n);
            let pivot = &head[col * n..];
            let d = pivot[col];
            let bc = b[col];
            for (row, br) in tail.chunks_exact_mut(n).zip(&mut b[col + 1..]) {
                let m = row[col] / d;
                row[col] = m;
                if m == 0.0 {
                    continue;
                }
                for (x, p) in row[col + 1..p1].iter_mut().zip(&pivot[col + 1..p1]) {
                    *x -= m * p;
                }
                *br -= m * bc;
            }
        }
        // Trailing columns: each row takes the panel pivots in ascending order. Rows are
        // visited top down, so a pivot row is final before any later row reads it.
        if p1 < n {
            for r in p0 + 1..n {
                let (head, tail) = a.split_at_mut(r * n);
                active.clear();
                active.extend(
                    (p0..r.min(p1))
                        .map(|k| (tail[k], k))
                        .filter(|&(m, _)| m != 0.0),
                );
                let row = &mut tail[p1..n];
                let pivot = |k: usize| &head[k * n + p1..(k + 1) * n];
                let mut quads = active.chunks_exact(4);
                for q in &mut quads {
                    let (m0, m1, m2, m3) = (q[0].0, q[1].0, q[2].0, q[3].0);
                    let (r0, r1, r2, r3) =
                        (pivot(q[0].1), pivot(q[1].1), pivot(q[2].1), pivot(q[3].1));
                    for ((((x, p0), p1), p2), p3) in row.iter_mut().zip(r0).zip(r1).zip(r2).zip(r3)
                    {
                        let mut v = *x;
                        v -= m0 * p0;
                        v -= m1 * p1;
                        v -= m2 * p2;
                        v -= m3 * p3;
                        *x = v;
                    }
                }
                for &(m, k) in quads.remainder() {
                    for (x, p) in row.iter_mut().zip(pivot(k)) {
                        *x -= m * p;
                    }
                }
            }
        }
        p0 = p1;
    }
    for col in (0..n).rev() {
        let mut v = b[col];
        for (x, y) in a[col * n + col + 1..(col + 1) * n]
            .iter()
            .zip(&b[col + 1..])
        {
            v -= x * y;
        }
        b[col] = v / a[col * n + col];
    }
    b.iter().all(|v| v.is_finite()).then_some(())
}

#[cfg(test)]
fn dense_lu_reference(a: &mut [f64], b: &mut [f64], n: usize, scale: f64) -> Option<()> {
    for col in 0..n {
        let piv =
            (col..n).max_by(|&i, &j| a[i * n + col].abs().total_cmp(&a[j * n + col].abs()))?;
        if a[piv * n + col].abs() <= 1e-13 * scale {
            return None;
        }
        if piv != col {
            for c in 0..n {
                a.swap(piv * n + c, col * n + c);
            }
            b.swap(piv, col);
        }
        let d = a[col * n + col];
        for r in col + 1..n {
            let m = a[r * n + col] / d;
            if m == 0.0 {
                continue;
            }
            for c in col..n {
                a[r * n + c] -= m * a[col * n + c];
            }
            b[r] -= m * b[col];
        }
    }
    for col in (0..n).rev() {
        let mut v = b[col];
        for c in col + 1..n {
            v -= a[col * n + c] * b[c];
        }
        b[col] = v / a[col * n + col];
    }
    b.iter().all(|v| v.is_finite()).then_some(())
}

#[cfg(test)]
mod dense_lu_tests {
    use super::{dense_lu, dense_lu_reference};

    fn rng(seed: u64) -> impl FnMut() -> f64 {
        let mut s = seed;
        move || {
            s = s
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((s >> 11) as f64) / ((1u64 << 53) as f64) - 0.5
        }
    }

    /// `I + C·D` with `D` block diagonal by node and zero on `inactive` of every `period`
    /// nodes, as a contact tangent whose gaps sit on their reference stiffness.
    fn tangent(n: usize, seed: u64, inactive: usize, period: usize) -> (Vec<f64>, Vec<f64>) {
        let mut next = rng(seed);
        let mut a = vec![0.0; n * n];
        for node in 0..n / 3 {
            if node % period < inactive {
                continue;
            }
            let d: [f64; 9] = std::array::from_fn(|_| 4.0 * next());
            for r in 0..n {
                let c: [f64; 3] =
                    std::array::from_fn(|_| next() / (1.0 + (r / 3).abs_diff(node) as f64).sqrt());
                for k in 0..3 {
                    a[r * n + 3 * node + k] = (0..3).map(|j| c[j] * d[3 * j + k]).sum();
                }
            }
        }
        for i in 0..n {
            a[i * n + i] += 1.0;
        }
        (a, (0..n).map(|_| next()).collect())
    }

    fn scale(a: &[f64]) -> f64 {
        a.iter().fold(0.0_f64, |m, v| m.max(v.abs()))
    }

    fn same(mut a: Vec<f64>, mut b: Vec<f64>, n: usize, scale: f64) {
        let (mut ar, mut br) = (a.clone(), b.clone());
        let got = dense_lu(&mut a, &mut b, n, scale);
        assert_eq!(got, dense_lu_reference(&mut ar, &mut br, n, scale));
        let bits = |v: &[f64]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
        assert_eq!(bits(&b), bits(&br), "n = {n}");
    }

    #[test]
    fn blocked_elimination_is_bit_identical_to_the_plain_one() {
        for (n, inactive, period) in [
            (3, 0, 1),
            (48, 0, 1),
            (51, 1, 2),
            (99, 0, 1),
            (147, 2, 3),
            (300, 9, 10),
            (303, 1, 4),
        ] {
            let (a, b) = tangent(n, n as u64, inactive, period);
            same(a.clone(), b.clone(), n, scale(&a));
            // Sparse rows give exact zero multipliers, signed zeros and row exchanges.
            let mut sparse = a.clone();
            let mut next = rng(7 + n as u64);
            for v in sparse.iter_mut() {
                let u = next();
                if u < 0.2 {
                    *v = if u < -0.3 { -0.0 } else { 0.0 };
                }
            }
            same(sparse.clone(), b.clone(), n, scale(&sparse));
            // A pivot below the threshold part way through, and non-finite entries.
            let mut singular = a.clone();
            let from = n * (n / 2);
            singular.copy_within(from..from + n, from.saturating_sub(n));
            same(singular.clone(), b.clone(), n, scale(&singular));
            let mut broken = a.clone();
            broken[n * (n - 1) + n / 2] = f64::NAN;
            broken[n / 3] = f64::INFINITY;
            same(broken, b, n, scale(&a));
        }
    }
}
