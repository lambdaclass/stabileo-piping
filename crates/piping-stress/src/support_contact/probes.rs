//! A column of the contact compliance is a solve for one unit load. Traverse
//! the same sparse factor once for a batch, keeping the scalar engine's order
//! of operations within every column. Only sample the contact translations.
use dedaliano_engine::linalg::sparse_chol::NumericCholesky;

pub(super) fn fill(factor: &NumericCholesky, dofs: &[usize], out: &mut [f64]) {
    const WIDTH: usize = 8;
    let sym = &factor.symbolic;
    let n = dofs.len();
    let mut work = vec![[0.; WIDTH]; sym.n];
    for (chunk, loads) in dofs.chunks(WIDTH).enumerate() {
        work.fill([0.; WIDTH]);
        for (lane, &dof) in loads.iter().enumerate() {
            if dof < sym.n {
                work[sym.iperm[dof]][lane] = 1.;
            }
        }
        for j in 0..sym.n {
            let start = sym.l_col_ptr[j];
            let diag = factor.l_values[start];
            for v in &mut work[j] {
                *v /= diag;
            }
            let pivot = work[j];
            for k in start + 1..sym.l_col_ptr[j + 1] {
                let row = &mut work[sym.l_row_idx[k]];
                let l = factor.l_values[k];
                for lane in 0..WIDTH {
                    row[lane] -= l * pivot[lane];
                }
            }
        }
        for j in (0..sym.n).rev() {
            let start = sym.l_col_ptr[j];
            let mut v = work[j];
            for k in start + 1..sym.l_col_ptr[j + 1] {
                let row = &work[sym.l_row_idx[k]];
                let l = factor.l_values[k];
                for lane in 0..WIDTH {
                    v[lane] -= l * row[lane];
                }
            }
            let diag = factor.l_values[start];
            work[j] = v.map(|x| x / diag);
        }
        for (row, &dof) in dofs.iter().enumerate() {
            if dof < sym.n {
                let start = row * n + chunk * WIDTH;
                out[start..start + loads.len()]
                    .copy_from_slice(&work[sym.iperm[dof]][..loads.len()]);
            }
        }
    }
}

#[test]
fn batches_match_the_engine_with_repeated_and_prescribed_dofs() {
    use dedaliano_engine::linalg::{
        sparse::CscMatrix,
        sparse_chol::{numeric_cholesky, sparse_cholesky_solve, symbolic_cholesky_with_perm},
    };
    use std::rc::Rc;
    let n = 47;
    let mut rows = Vec::new();
    let mut cols = Vec::new();
    let mut values = Vec::new();
    for i in 0..n {
        for j in 0..=i {
            if i == j || i - j == 1 || (i + j) % 7 == 0 {
                rows.push(i);
                cols.push(j);
                values.push(if i == j {
                    15. + i as f64
                } else {
                    ((i + j) as f64).cos()
                });
            }
        }
    }
    let a = CscMatrix::from_triplets(n, &rows, &cols, &values);
    let perm: Vec<_> = (0..n).map(|i| 11 * i % n).collect();
    let sym = Rc::new(symbolic_cholesky_with_perm(&a, &perm));
    let factor = numeric_cholesky(&sym, &a).unwrap();
    for count in [1, 7, 8, 9, 96, 103] {
        let dofs: Vec<_> = (0..count).map(|i| i * 17 % (n + 3)).collect();
        let mut out = vec![0.; count * count];
        fill(&factor, &dofs, &mut out);
        for (col, &d) in dofs.iter().enumerate() {
            let mut b = vec![0.; n];
            if d < n {
                b[d] = 1.;
            }
            let x = sparse_cholesky_solve(&factor, &b);
            for (row, &g) in dofs.iter().enumerate() {
                assert_eq!(
                    out[row * count + col].to_bits(),
                    x.get(g).copied().unwrap_or(0.).to_bits()
                );
            }
        }
    }
}
