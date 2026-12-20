//! Two additional topologies with fixed input families for Dynamics 11.
//! The amplitudes and time scales are independent of the computed modes.
use super::{network, station, zero, Case, LoadChannel, LoadHistory, DURATION_S};

pub(super) fn ladder(parts: usize) -> Case {
    // Two cells sharing N2–N5, unequal header sizes and three anchor legs.
    let points = [
        [0., 0., 4.],
        [5., 0., 4.],
        [12., 0., 4.],
        [0., 4., 4.],
        [5., 4., 5.],
        [12., 4., 6.],
        [0., 0., 0.],
        [12., -3., 3.],
        [5., 4., 0.],
    ];
    let runs = [
        (1, 2, 200),
        (2, 3, 200),
        (4, 5, 100),
        (5, 6, 100),
        (1, 4, 80),
        (2, 5, 150),
        (3, 6, 80),
        (1, 7, 150),
        (3, 8, 100),
        (5, 9, 150),
    ];
    make("Dynamics 11 ladder", points, &runs, parts)
}

pub(super) fn fork(parts: usize) -> Case {
    // N1 and N2 have degree three. N4 is the free end of an overhang.
    let points = [
        [0., 0., 3.],
        [-6., 0., 3.],
        [0., 0., 9.],
        [3., 0., 3.],
        [-6., 5., 3.],
        [0., -7., 9.],
        [-10., 0., 3.],
        [-6., 5., 0.],
        [4., -7., 7.],
    ];
    let runs = [
        (1, 2, 150),
        (1, 3, 100),
        (1, 4, 150),
        (2, 7, 150),
        (2, 5, 80),
        (5, 8, 80),
        (3, 6, 100),
        (6, 9, 100),
    ];
    make("Dynamics 11 fork", points, &runs, parts)
}

fn make(name: &str, points: [[f64; 3]; 9], runs: &[(usize, usize, u32)], parts: usize) -> Case {
    let nodes = points
        .into_iter()
        .enumerate()
        .map(|(i, p)| station(i + 1, p, i >= 6))
        .collect();
    let channels = vec![
        LoadChannel {
            node_id: 1,
            axis: [1., 2., -1.],
        },
        LoadChannel {
            node_id: 4,
            axis: [1., 2., -1.],
        },
        LoadChannel {
            node_id: 6,
            axis: [0., 0., 1.],
        },
    ];
    Case {
        net: network(name, nodes, runs, parts),
        channels,
        loads: loads(),
    }
}

// All knots lie on a 0.5 ms grid. The last knot of each pattern has zero force.
fn ramp(start: usize, width: usize, amp: f64, pattern: &[(usize, f64)]) -> LoadHistory {
    let mut knots_s = vec![0.];
    let mut force_n = vec![0.];
    for &(k, a) in pattern {
        knots_s.push((start + k * width) as f64 / 2000.);
        force_n.push(amp * a);
    }
    knots_s.push(DURATION_S);
    force_n.push(0.);
    LoadHistory { knots_s, force_n }
}

fn loads() -> Vec<(&'static str, Vec<LoadHistory>)> {
    let mut loads = Vec::new();
    for (name, w) in [("h01", 1), ("h02", 8), ("h03", 48)] {
        let echo = [
            (0, 0.),
            (1, 1.),
            (4, 1.),
            (5, 0.),
            (9, 0.),
            (10, -0.65),
            (13, 0.),
        ];
        loads.push((
            name,
            vec![
                ramp(13, w, 1800., &echo),
                ramp(28, w, -1400., &echo),
                ramp(64, w, 900., &echo),
            ],
        ));
    }
    for (name, w) in [("h04", 2), ("h05", 20), ("h06", 160)] {
        let pair = [(0, 0.), (1, 1.), (5, 1.), (6, 0.)];
        loads.push((
            name,
            vec![
                ramp(20, w, 2100., &pair),
                ramp(20, w, -2100., &pair),
                zero(),
            ],
        ));
    }
    // Twelve cycles at 12.5, 100 or 250 Hz, with quarter-cycle channel delays.
    let mut train = vec![(0, 0.)];
    for k in 0..12 {
        train.extend([(4 * k + 1, 1.), (4 * k + 3, -1.)]);
    }
    train.push((48, 0.));
    for (name, w) in [("h07", 40), ("h08", 5), ("h09", 2)] {
        loads.push((
            name,
            vec![
                ramp(5, w, 1200., &train),
                ramp(5 + w, w, 900., &train),
                ramp(5 + 2 * w, w, -600., &train),
            ],
        ));
    }
    for (name, w) in [("h10", 3), ("h11", 15), ("h12", 90)] {
        let flip = [(0, 0.), (4, 1.), (9, 1.), (10, -1.5), (12, -1.5), (17, 0.)];
        loads.push((
            name,
            vec![
                ramp(11, w, 1000., &flip),
                ramp(18, w, -1350., &flip),
                ramp(22, w, 1800., &flip),
            ],
        ));
    }
    loads
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn force_couples_expose_complementary_blind_spots() {
        use super::super::{build, ritz, Integration, DAMPING};
        for (case, load, blocks, node) in [(ladder(6), "h05", 8, 9), (fork(6), "h04", 16, 8)] {
            let model = build(&case, 24).unwrap();
            let loads = &case.loads.iter().find(|(name, _)| *name == load).unwrap().1;
            let (probe, _) = model.reaction_review_basis(blocks).unwrap();
            let reference = ritz::reaction_history(
                &model.complete().unwrap().0,
                DAMPING,
                loads,
                DURATION_S,
                2400,
                Integration::Analytical,
            )
            .unwrap();
            for method in [
                Integration::Analytical,
                Integration::Newmark { substeps: 8 },
            ] {
                let (trace, report) = probe
                    .review(DAMPING, loads, DURATION_S, 2400, method)
                    .unwrap();
                let truth = ritz::compare(&trace, &reference).unwrap();
                let target = truth.anchors.iter().find(|a| a.node_id == node).unwrap();
                let decision = report.anchors.iter().find(|a| a.node_id == node).unwrap();
                if load == "h05" {
                    assert!((5.2..5.3).contains(&target.force_kn.percent));
                    let f = decision.force;
                    assert!(f.review && f.nested && f.forward && !f.estimate);
                } else {
                    assert!((13.2..13.4).contains(&target.moment_knm.percent));
                    let m = decision.moment;
                    assert!(m.review && m.nested && !m.forward && m.estimate);
                }
            }
        }
    }

    #[test]
    fn two_distinct_graphs_share_twelve_grid_aligned_load_families() {
        for (case, circuits) in [(ladder(6), 2), (fork(6), 0)] {
            assert_eq!(case.net.edges.len() + 1 - case.net.nodes.len(), circuits);
            assert_eq!(case.loads.len(), 12);
            for (i, (name, channels)) in case.loads.iter().enumerate() {
                assert_eq!(*name, format!("h{:02}", i + 1));
                assert_eq!(channels.len(), 3);
                for h in channels {
                    assert_eq!(h.knots_s.len(), h.force_n.len());
                    assert_eq!(h.knots_s[0], 0.);
                    assert_eq!(*h.knots_s.last().unwrap(), DURATION_S);
                    assert_eq!(h.force_n[0], 0.);
                    assert_eq!(*h.force_n.last().unwrap(), 0.);
                    assert!(h.knots_s.windows(2).all(|t| t[0] < t[1]));
                    for t in &h.knots_s {
                        assert!((t * 2000. - (t * 2000.).round()).abs() < 1e-8);
                    }
                }
                if (3..6).contains(&i) {
                    assert_eq!(channels[0].knots_s, channels[1].knots_s);
                    for (a, b) in channels[0].force_n.iter().zip(&channels[1].force_n) {
                        assert_eq!(a + b, 0.);
                    }
                    assert!(channels[2].force_n.iter().all(|&a| a == 0.));
                }
            }
        }
    }
}
