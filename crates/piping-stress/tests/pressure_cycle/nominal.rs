//! Independent free-body and wall-tensor calculation on the offset riser.
//! All support forces come from the unit-load reference pressure_3d.py.
use super::{close, line, review_pressure_cycle, PipingNetwork, ReferencePath, ReferenceStep, PI};

const RI: f64 = 0.1683 / 2. - 0.00711;
const RO: f64 = 0.1683 / 2.;
const AREA: f64 = PI * (RO * RO - RI * RI);
const I: f64 = AREA * (RO * RO + RI * RI) / 4.;

#[derive(Clone, Copy)]
struct Cut {
    p: f64, // kPa
    axial: f64,
    torsion: f64,
    my: f64,
    mz: f64,
}

impl Cut {
    // Tractions on the positive face from the forces to the right of the
    // cut. Include all downstream self-weights at their centroids.
    fn at(step: &ReferenceStep, edge: usize, end: usize) -> Self {
        let points = [
            [0., 0., 0.],
            [0.5, 0., 0.],
            [1., 0., 0.],
            [1., 0., 1.5],
            [1., 0.5, 1.5],
        ];
        let weight = 9.80665 * (7850. * AREA + 998.2 * PI * RI * RI) / 1000.;
        let mut force = [0.; 3];
        let mut moment = [0.; 3];
        let [x, y, z] = points[edge + end];
        let mut add = |[a, b, c]: [f64; 3], [fx, fy, fz]: [f64; 3]| {
            force[0] += fx;
            force[1] += fy;
            force[2] += fz;
            moment[0] += (b - y) * fz - (c - z) * fy;
            moment[1] += (c - z) * fx - (a - x) * fz;
            moment[2] += (a - x) * fy - (b - y) * fx;
        };
        for (&j, r) in [1, 4].iter().zip(&step.contacts) {
            if j > edge {
                add(points[j], [r.shear[0], r.shear[1], r.normal]);
            }
        }
        for k in edge + end..4 {
            let mid = std::array::from_fn(|j| (points[k][j] + points[k + 1][j]) / 2.);
            add(mid, [0., 0., -weight * [0.5, 0.5, 1.5, 0.5][k]]);
        }
        let [u, v, w] = moment;
        let (axial, torsion, my, mz) = match edge {
            0 | 1 => (force[0], u, v, w),
            2 => (force[2], w, -v, u),
            3 => (force[1], v, -u, w),
            _ => unreachable!(),
        };
        Self {
            p: step.pressure_kpa,
            axial,
            torsion,
            my,
            mz,
        }
    }

    // Full nominal stress vector [axial, hoop, radial, tangential shear].
    // At the bore the radial stress is -p. On the exterior it vanishes.
    fn tensor(&self, inner: bool, angle: f64) -> [f64; 4] {
        let r = if inner { RI } else { RO };
        self.tensor_at(r, angle)
    }

    fn tensor_at(&self, r: f64, angle: f64) -> [f64; 4] {
        let (sin, cos) = angle.sin_cos();
        let pressure_axial = self.p * PI * RI * RI / AREA;
        let radial = pressure_axial * (1. - (RO / r).powi(2));
        let hoop = 2. * pressure_axial - radial;
        let axial = pressure_axial + self.axial / AREA + (self.my * sin - self.mz * cos) * r / I;
        let shear = self.torsion * r / (2. * I);
        [axial, hoop, radial, shear]
    }

    fn range(self, other: Self, inner: bool, angle: f64) -> f64 {
        let a = self.tensor(inner, angle);
        let b = other.tensor(inner, angle);
        Self::equivalent(a, b)
    }

    fn equivalent(a: [f64; 4], b: [f64; 4]) -> f64 {
        let [x, h, r, t] = std::array::from_fn(|i| a[i] - b[i]);
        (((x - h).powi(2) + (h - r).powi(2) + (r - x).powi(2)) / 2. + 3. * t * t).sqrt() / 1000.
    }

    // For each governing pair search the entire wall independently of the
    // predicted fibre and the assumption that a surface must govern.
    fn wall_grid(self, other: Self) -> f64 {
        let mut peak = 0.0_f64;
        for i in 0..=20 {
            let radius = RI + (RO - RI) * i as f64 / 20.;
            for j in 0..1440 {
                let angle = j as f64 * PI / 720.;
                peak = peak.max(Self::equivalent(
                    self.tensor_at(radius, angle),
                    other.tensor_at(radius, angle),
                ));
            }
        }
        peak
    }

    fn maximum(self, other: Self) -> f64 {
        let angle = (self.my - other.my).atan2(other.mz - self.mz);
        [angle, angle + PI]
            .into_iter()
            .map(|t| self.range(other, true, t).max(self.range(other, false, t)))
            .fold(0., f64::max)
    }
}

fn check_radius(edge: usize, loc: &piping_stress::pressure_cycle::Location) {
    let (s, c) = loc.angle_deg.to_radians().sin_cos();
    // Local Y/Z of the three member directions in the reference geometry.
    let expected = match edge {
        0 | 1 => [0., c, s],
        2 => [s, -c, 0.],
        3 => [-c, 0., s],
        _ => unreachable!(),
    };
    for (a, b) in loc.radial_direction.into_iter().zip(expected) {
        close(a, b, 1e-12);
    }
}

#[test]
fn spatial_wall_stresses_and_all_pairs_match_independent_section_tensors() {
    let req: serde_json::Value =
        serde_json::from_str(include_str!("../../../../docs/examples/pressure-3d.json")).unwrap();
    let n: PipingNetwork = serde_json::from_value(req["network"].clone()).unwrap();
    let paths: Vec<ReferencePath> =
        serde_json::from_str(include_str!("../data/pressure_3d.json")).unwrap();
    let zero = Cut {
        p: 0.,
        axial: 0.,
        torsion: 0.,
        my: 0.,
        mz: 0.,
    };
    for (index, reference) in paths.iter().enumerate() {
        let (a, b) = if index < 2 {
            ("LOW", "HIGH")
        } else {
            ("HIGH", "LOW")
        };
        let path = review_pressure_cycle(&n, a, b, reference.steps_per_leg, 2).unwrap();
        assert_eq!(path.stress_ranges.len(), 4, "{:?}", path.warnings);
        for (i, step) in path.steps.iter().enumerate() {
            assert_eq!(step.motions.len(), 5);
            assert_eq!(step.stresses.len(), 4);
            for (node, r) in [2, 5].into_iter().zip(&reference.steps[i].contacts) {
                let m = step.motions.iter().find(|m| m.node_id == node).unwrap();
                for (v, u) in m.displacement_m.into_iter().zip(r.motion) {
                    close(v, u, 1e-10);
                }
            }
        }
        for edge in 0..4 {
            let ends: Vec<[Cut; 2]> = reference
                .steps
                .iter()
                .map(|s| [Cut::at(s, edge, 0), Cut::at(s, edge, 1)])
                .collect();
            let mut max_range = 0.0_f64;
            for (j, step) in path.steps.iter().enumerate() {
                let row = &step.stresses[edge];
                assert_eq!(row.edge_id, edge + 1);
                let mut peak = 0.0_f64;
                for (e, &cut) in ends[j].iter().enumerate() {
                    peak = peak.max(cut.maximum(zero));
                    for before in &ends[..j] {
                        max_range = max_range.max(cut.maximum(before[e]));
                    }
                }
                close(row.von_mises_mpa, peak, 1e-8);
                let loc = &row.location;
                check_radius(edge, loc);
                let governing = ends[j][usize::from(loc.end == "end")];
                close(
                    row.von_mises_mpa,
                    governing.range(zero, loc.surface == "inner", loc.angle_deg.to_radians()),
                    1e-8,
                );
            }
            let row = &path.stress_ranges[edge];
            assert_eq!(row.edge_id, edge + 1);
            close(row.range_mpa, max_range, 1e-8);
            assert!(row.from_step < row.to_step);
            assert_eq!(row.involves_initial_state, row.from_step == 0);
            let loc = &row.location;
            check_radius(edge, loc);
            let e = usize::from(loc.end == "end");
            let a = ends[row.from_step][e];
            let b = ends[row.to_step][e];
            let grid = b.wall_grid(a);
            assert!(grid <= row.range_mpa + 1e-8);
            close(grid, row.range_mpa, row.range_mpa * 3e-6);
            close(
                row.range_mpa,
                b.range(a, loc.surface == "inner", loc.angle_deg.to_radians()),
                1e-8,
            );
        }
    }
}

#[test]
fn pressure_thrust_counts_once_and_constant_torque_cancels_in_the_range() {
    let mut n = line();
    n.nodes[1].external_load_kn = Some([0., 0., 0., 10., 0., 0.]);
    let result = review_pressure_cycle(&n, "LOW", "HIGH", 8, 2).unwrap();
    let row = &result.stress_ranges[0];
    // Gravity and applied torque do not vary. Only the hydrostatic wall
    // stresses and the axial restraint reaction vary on this level member.
    let p = 0.99;
    let dt = 2. * 0.258553 / 1000. / AREA;
    close(
        row.range_mpa,
        (3. * (p * PI * RO * RO / AREA).powi(2) + dt * dt).sqrt(),
        1e-6,
    );
    let values = result
        .steps
        .iter()
        .map(|s| s.stresses[0].von_mises_mpa)
        .collect::<Vec<_>>();
    let envelope = values.iter().copied().fold(0., f64::max)
        - values.iter().copied().fold(f64::INFINITY, f64::min);
    assert!(row.range_mpa > envelope + 1.);
    assert!(result
        .steps
        .iter()
        .all(|s| s.stresses[0].location.surface == "outer"));
    let json = serde_json::to_value(&result).unwrap();
    assert!(json["stressRanges"][0]["angleDeg"].is_number());
    assert_eq!(
        json["stressRanges"][0]["involvesInitialState"],
        row.from_step == 0
    );
    assert_eq!(
        json["stressRanges"][0]["radialDirection"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert!(json["steps"][0]["stresses"][0]["vonMisesMpa"].is_number());
}

#[test]
fn excluded_rigid_component_preserves_motions_and_contact_without_fabricating_stress() {
    let mut n = line();
    n.stress_data.sections.insert(
        1,
        serde_json::from_value(serde_json::json!({
            "odM":0.1683, "wallM":0.00711, "fluidDensityKgM3":998.2, "rigidMassKg":100.
        }))
        .unwrap(),
    );
    let result = review_pressure_cycle(&n, "LOW", "HIGH", 8, 1).unwrap();
    assert!(result.stress_ranges.is_empty());
    assert!(result
        .warnings
        .iter()
        .any(|w| w.contains("ranges unavailable")));
    for step in &result.steps {
        assert!(step.stresses.is_empty());
        assert_eq!(step.motions.len(), 2);
        assert_eq!(step.contacts.len(), 1);
        assert_eq!(step.motions[1].displacement_m, step.contacts[0].relative_m);
    }
}

#[test]
fn nominal_wall_warns_for_line_and_section_corrosion_allowances() {
    let mut net = line();
    let solve = |net: &PipingNetwork| review_pressure_cycle(net, "LOW", "HIGH", 4, 1).unwrap();
    let baseline = solve(&net);
    assert!(!baseline.warnings.iter().any(|w| w.contains("corrosion")));
    net.stress_data.corrosion_allowance_m = Some(0.003);
    let line_allowance = solve(&net);
    net.stress_data.corrosion_allowance_m = None;
    net.stress_data.sections.insert(
        1,
        serde_json::from_value(serde_json::json!({
            "odM":0.1683,"wallM":0.00711,"fluidDensityKgM3":998.2,"corrosionAllowanceM":0.003
        }))
        .unwrap(),
    );
    for path in [line_allowance, solve(&net)] {
        assert_eq!(
            path.warnings
                .iter()
                .filter(|w| w.contains("corrosion allowance"))
                .count(),
            1
        );
        assert!(!path.stress_ranges.is_empty());
    }
    net.stress_data
        .sections
        .get_mut(&1)
        .unwrap()
        .corrosion_allowance_m = Some(0.);
    net.stress_data.corrosion_allowance_m = Some(0.003);
    assert!(!solve(&net).warnings.iter().any(|w| w.contains("corrosion")));
}
