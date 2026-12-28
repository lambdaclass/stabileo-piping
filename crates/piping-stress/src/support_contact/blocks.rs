//! Independent portions of a condensed contact model. The tangent is I+C·D
//! with D block diagonal by gap node. Keep all three translations together,
//! even when the *current* tangent couples only one. An exact zero block of
//! C in both directions is the only evidence of independence used here.

use super::{dense_lu, lu_solve};

#[derive(Clone, Default)]
pub(super) struct Blocks(Vec<Vec<usize>>);

impl Blocks {
    pub(super) fn from_compliance(c: &[f64], n: usize) -> Self {
        // Avoid graph traversal and packing on small or nearly connected systems.
        if n < 600 {
            return Self::default();
        }
        debug_assert_eq!(n % 3, 0);
        let mut seen = vec![false; n / 3];
        let mut groups = Vec::new();
        for start in 0..seen.len() {
            if seen[start] {
                continue;
            }
            let mut queue = vec![start];
            seen[start] = true;
            let mut group = Vec::new();
            while let Some(i) = queue.pop() {
                group.extend(3 * i..3 * i + 3);
                if group.len() > n * 9 / 10 {
                    return Self::default();
                }
                for (k, visited) in seen.iter_mut().enumerate() {
                    if !*visited
                        && (0..3).any(|a| {
                            (0..3).any(|b| {
                                c[(3 * i + a) * n + 3 * k + b] != 0.
                                    || c[(3 * k + b) * n + 3 * i + a] != 0.
                            })
                        })
                    {
                        *visited = true;
                        queue.push(k);
                    }
                }
            }
            // Preserve elimination order, including the last-row pivot tie break.
            group.sort_unstable();
            groups.push(group);
        }
        Self(groups)
    }

    /// Every block sees the original global pivot threshold. Only the Newton
    /// correction is split. Step length, convergence, full replay and search
    /// for alternative equilibria still use the complete set of contacts.
    pub(super) fn solve(&self, a: &mut [f64], b: &mut [f64]) -> Option<()> {
        let n = b.len();
        if self.0.is_empty() {
            return lu_solve(a, b, n);
        }
        let mut scale = 0.0_f64;
        for &v in a.iter() {
            if !v.is_finite() {
                return None;
            }
            scale = scale.max(v.abs());
        }
        let mut block = Vec::new();
        let mut rhs = Vec::new();
        for group in &self.0 {
            let m = group.len();
            block.clear();
            block.reserve(m * m);
            for &i in group {
                let row = &a[i * n..(i + 1) * n];
                block.extend(group.iter().map(|&k| row[k]));
            }
            rhs.clear();
            rhs.extend(group.iter().map(|&i| b[i]));
            dense_lu(&mut block, &mut rhs, m, scale)?;
            for (&i, &v) in group.iter().zip(&rhs) {
                b[i] = v
            }
        }
        Some(())
    }
}

use super::{newton, Condensed, GapElement, Hold};

impl Condensed {
    /// Try a direct solution per independent component so that a change of
    /// contact regime cannot shorten the Newton step of an unrelated line.
    /// Each component starts from the original state. Validate their union
    /// on the full equations before letting the normal replay proceed.
    pub(super) fn independent_start(
        &self,
        gaps: &[GapElement],
        offsets: &[(f64, f64)],
        held: &[Hold],
        initial: &[Hold],
        max_iter: usize,
        tol: f64,
    ) -> Option<(Vec<f64>, usize)> {
        let groups = &self.blocks.0;
        if groups.is_empty() {
            return None;
        }
        let solve = |group: &[usize]| {
            let mut index = vec![usize::MAX; self.n / 3];
            for (k, &i) in group.iter().step_by(3).enumerate() {
                index[i / 3] = k;
            }
            let ids: Vec<_> = (0..gaps.len())
                .filter(|&k| index[self.node[k]] != usize::MAX)
                .collect();
            let local = Condensed {
                blocks: Blocks::default(),
                compare_steps: true,
                n: group.len(),
                u0: group.iter().map(|&i| self.u0[i]).collect(),
                c: group
                    .iter()
                    .flat_map(|&i| group.iter().map(move |&j| self.c[i * self.n + j]))
                    .collect(),
                node: ids.iter().map(|&k| index[self.node[k]]).collect(),
                ground: ids.iter().map(|&k| self.ground[k]).collect(),
                kref: ids.iter().map(|&k| self.kref[k]).collect(),
            };
            let local_gaps: Vec<_> = ids.iter().map(|&k| gaps[k].clone()).collect();
            let local_offsets: Vec<_> = ids.iter().map(|&k| offsets[k]).collect();
            let local_held: Vec<_> = ids.iter().map(|&k| held[k]).collect();
            let local_initial: Vec<_> = ids.iter().map(|&k| initial[k]).collect();
            let mut u = local.u0.clone();
            let (ok, it) = newton(
                &local,
                &local_gaps,
                &mut u,
                1.,
                &local_offsets,
                &local_held,
                Some(&local_initial),
                max_iter,
                tol,
            );
            (ok && u.iter().all(|x| x.is_finite())).then_some((u, it))
        };
        let mut u = self.u0.clone();
        let mut iterations = 0;
        // One global iteration corresponds to one step on every unfinished
        // component. Limit concurrent work and use the serial path on WASM.
        for batch in groups.chunks(3) {
            #[cfg(not(target_arch = "wasm32"))]
            let results = if batch.len() > 1 && batch.iter().filter(|v| v.len() >= 300).count() > 1
            {
                std::thread::scope(|s| {
                    let workers: Vec<_> = batch
                        .iter()
                        .skip(1)
                        .map(|g| {
                            std::thread::Builder::new()
                                .spawn_scoped(s, || solve(g))
                                .ok()
                        })
                        .collect();
                    let mut v = vec![solve(&batch[0])];
                    for (worker, g) in workers.into_iter().zip(&batch[1..]) {
                        v.push(match worker {
                            Some(h) => h.join().expect("contact component"),
                            None => solve(g),
                        });
                    }
                    v
                })
            } else {
                batch.iter().map(|g| solve(g)).collect::<Vec<_>>()
            };
            #[cfg(target_arch = "wasm32")]
            let results: Vec<_> = batch.iter().map(|g| solve(g)).collect();
            for (group, result) in batch.iter().zip(results) {
                let (x, it) = result?;
                iterations = iterations.max(it);
                for (&i, value) in group.iter().zip(x) {
                    u[i] = value;
                }
            }
        }
        let (r, _, _) = self.eval(gaps, &u, 1., offsets, held, false);
        r.iter()
            .all(|x| x.is_finite() && x.abs() <= tol)
            .then_some((u, iterations))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const N: usize = 600;
    // Interleaved components with one-directional coupling of only one axis.
    fn split() -> (Vec<f64>, Blocks) {
        let mut c = vec![0.; N * N];
        for i in 0..N / 3 - 2 {
            c[(3 * i + 8) * N + 3 * i] = 1.;
        }
        let groups = Blocks::from_compliance(&c, N);
        assert_eq!(groups.0.len(), 2);
        assert_eq!(groups.0[0][..6], [0, 1, 2, 6, 7, 8]);
        (c, groups)
    }

    #[test]
    fn tiny_cross_term_or_small_system_stays_dense() {
        let (mut c, _) = split();
        c[3] = 1e-30;
        assert!(Blocks::from_compliance(&c, N).0.is_empty());
        assert!(Blocks::from_compliance(&[0.; 36], 6).0.is_empty());
    }

    #[test]
    fn interleaved_blocks_keep_pivots_and_exact_solution() {
        let (_, groups) = split();
        let mut a = vec![0.; N * N];
        let mut b = (0..N).map(|i| (i as f64 + 0.5).sin()).collect::<Vec<_>>();
        for group in &groups.0 {
            for (k, &i) in group.iter().enumerate() {
                for &j in group {
                    a[i * N + j] = ((i * N + j) as f64).cos() / 10.;
                }
                // Force row exchanges. The first column also has a pivot tie.
                a[i * N + group[(k + 1) % group.len()]] = 2.;
            }
            a[group[4] * N + group[0]] = -2.;
        }
        let mut reference = b.clone();
        lu_solve(&mut a.clone(), &mut reference, N).unwrap();
        groups.solve(&mut a, &mut b).unwrap();
        assert_eq!(b, reference);
    }

    #[test]
    fn a_small_block_cannot_bypass_the_global_pivot_threshold() {
        let (_, groups) = split();
        let mut a = vec![0.; N * N];
        for i in 0..N {
            a[i * N + i] = if i / 3 % 2 == 0 { 1. } else { 1e-14 };
        }
        assert!(groups.solve(&mut a, &mut vec![1.; N]).is_none());
    }
    #[test]
    fn independent_start_keeps_gap_mapping_and_checks_the_whole_residual() {
        use super::{Condensed, GapElement, Hold};
        use crate::support_contact::{newton, Status};
        // Two interleaved, internally coupled groups. Reverse the gap order
        // and vary ground motion, lift-off, friction and slider origins.
        let mut c = vec![0.; N * N];
        let mut u0 = vec![0.; N];
        let count = N / 3;
        for i in 0..N {
            c[i * N + i] = 0.001;
            if i >= 6 {
                c[i * N + i - 6] = 0.0001;
                c[(i - 6) * N + i] = 0.0001;
            }
            u0[i] = 0.001 * ((i + 1) as f64).cos();
        }
        let gaps: Vec<_> = (0..count)
            .map(|k| GapElement {
                id: k,
                node_i: 1000 + k,
                node_j: count - k,
                direction: 2,
                initial_gap: 0.00001,
                stiffness: 100.,
                friction: Some(0.25),
                friction_direction: Some(1),
                friction_direction_2: Some(0),
                friction_coefficient: None,
                frame: None,
            })
            .collect();
        let mut sys = Condensed {
            blocks: Blocks::from_compliance(&c, N),
            compare_steps: false,
            n: N,
            u0,
            c,
            node: (0..count).rev().collect(),
            ground: (0..count)
                .map(|k| [0., 0., 0.0001 * (k as f64).sin()])
                .collect(),
            kref: vec![[[25., 0., 0.], [0., 25., 0.], [0., 0., 100.]]; count],
        };
        let offsets: Vec<_> = (0..count).map(|k| (k as f64 * 1e-6, 0.)).collect();
        let held: Vec<_> = (0..count)
            .map(|i| {
                if i % 5 == 1 {
                    Hold::Normal(false)
                } else {
                    Hold::Free
                }
            })
            .collect();
        let seed = vec![
            Hold::Frozen(Status {
                closed: true,
                slip: (0., 0.)
            });
            count
        ];
        let solve = |s: &Condensed| s.independent_start(&gaps, &offsets, &held, &seed, 40, 1e-12);
        let mut reference = sys.u0.clone();
        assert!(
            newton(
                &sys,
                &gaps,
                &mut reference,
                1.,
                &offsets,
                &held,
                Some(&seed),
                40,
                1e-12
            )
            .0
        );
        let (local, steps) = solve(&sys).unwrap();
        assert!(steps > 0 && steps <= 40);
        assert!(reference
            .iter()
            .zip(&local)
            .all(|(a, b)| (a - b).abs() < 1e-12));
        assert!(sys
            .independent_start(&gaps, &offsets, &held, &seed, 1, 1e-12)
            .is_none());
        // Deliberately corrupt the partition by adding a cross term after
        // discovery. The original equations must still veto the candidate.
        sys.c[5] = 0.1;
        assert!(solve(&sys).is_none());
    }
}
