//! Rigid flange pair, identical tension-only studs and an elastic compression-only
//! annulus. A separate sensitivity study, never part of a rating or design check.
use serde::{Deserialize, Serialize};
use std::f64::consts::{PI, TAU};

type Three = [f64; 3];

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContactInput {
    pub stud_count: usize,
    pub bolt_circle_mm: f64,
    pub gasket_id_mm: f64,
    pub gasket_od_mm: f64,
    pub gasket_diameter_mm: f64,
    pub preload_kn: f64,
    pub stud_stiffness_kn_mm: f64,
    pub gasket_stiffness_mpa_mm: f64,
    pub pressure_kpa: f64,
    pub axial_kn: f64,
    pub local_bending_knm: [f64; 2],
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactRefinement {
    pub sectors: usize,
    pub bands: usize,
    pub max_stud_difference_kn: f64,
    pub open_area_difference_pp: f64,
    pub peak_pressure_difference_mpa: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactMap {
    pub refinement: Option<ContactRefinement>,
    pub input: ContactInput,
    pub pressure_thrust_kn: f64,
    pub initial_compression_mpa: f64,
    pub stud_loads_kn: Vec<f64>,
    /// Equal-area radial bands (inside first), each at angular midpoints
    /// starting from local +Y towards +Z, as are the studs.
    pub compression_mpa: Vec<Vec<f64>>,
    pub open_area_fraction: f64,
    pub center_opening_mm: f64,
    pub gasket_force_kn: f64,
    pub force_residual_kn: f64,
    pub moment_residual_knm: [f64; 2],
}

struct Spring {
    arm: Three,
    initial: f64,
    stiffness: f64,
}

fn dot(a: Three, b: Three) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

impl Spring {
    fn force(&self, q: Three) -> f64 {
        let f = self.initial + self.stiffness * dot(self.arm, q);
        if f * self.initial.signum() < 0. {
            0.
        } else {
            f
        }
    }
    // Strain energy whose derivative is `force`. It is convex because each
    // spring force is nondecreasing in its own extension.
    fn energy(&self, q: Three) -> f64 {
        let s = dot(self.arm, q);
        if self.force(q) == 0. {
            -self.initial * self.initial / (2. * self.stiffness)
        } else {
            (self.initial + 0.5 * self.stiffness * s) * s
        }
    }
}

// Total potential of the springs less the work of the section loads. Its
// gradient is the equilibrium residual and its Hessian the tangent.
fn potential(springs: &[Spring], q: Three, loads: Three) -> f64 {
    springs.iter().map(|s| s.energy(q)).sum::<f64>() - dot(loads, q)
}

// Scaled coordinates q are the opening at the centre and the contributions
// at z = -R and y = R. Positive Mz opens +Y, positive My opens -Z, matching
// the signed axial stress convention used by pressure_cycle::stress.
fn arm(radius: f64, index: usize, count: usize) -> Three {
    let angle = TAU * (index as f64 + 0.5) / count as f64;
    [1., -radius * angle.sin(), radius * angle.cos()]
}

fn equilibrium(springs: &[Spring], q: Three, loads: Three) -> (Three, [Three; 3]) {
    let mut residual = loads.map(|x| -x);
    let mut tangent = [[0.; 3]; 3];
    for spring in springs {
        let f = spring.force(q);
        if f == 0. {
            continue;
        }
        for i in 0..3 {
            residual[i] += f * spring.arm[i];
            for j in 0..3 {
                tangent[i][j] += spring.stiffness * spring.arm[i] * spring.arm[j];
            }
        }
    }
    (residual, tangent)
}

// Symmetric positive definite tangent of the currently engaged springs.
fn correction(mut k: [Three; 3], mut r: Three) -> Result<Three, String> {
    let tol = k[0][0] * 1e-13;
    for i in 0..3 {
        if !k[i][i].is_finite() || k[i][i] <= tol {
            return Err("Insufficient independent contact to resolve flange motion".into());
        }
        for j in i + 1..3 {
            let f = k[j][i] / k[i][i];
            r[j] -= f * r[i];
            for m in i..3 {
                k[j][m] -= f * k[i][m];
            }
        }
    }
    for i in (0..3).rev() {
        for j in i + 1..3 {
            r[i] -= k[i][j] * r[j];
        }
        r[i] /= k[i][i];
    }
    Ok(r)
}

pub fn review_flange_contact(input: ContactInput) -> Result<ContactMap, String> {
    let mut base = solve::<6, 120>(input)?;
    let fine = solve::<12, 240>(input).map_err(|e| format!("Refined contact grid: {e}"))?;
    let peak = |r: &ContactMap| {
        r.compression_mpa
            .iter()
            .flatten()
            .copied()
            .fold(0., f64::max)
    };
    base.refinement = Some(ContactRefinement {
        sectors: 240,
        bands: 12,
        max_stud_difference_kn: base
            .stud_loads_kn
            .iter()
            .zip(&fine.stud_loads_kn)
            .map(|(a, b)| (a - b).abs())
            .fold(0., f64::max),
        open_area_difference_pp: (base.open_area_fraction - fine.open_area_fraction).abs() * 100.,
        peak_pressure_difference_mpa: (peak(&base) - peak(&fine)).abs(),
    });
    Ok(base)
}

fn solve<const BANDS: usize, const SECTORS: usize>(
    input: ContactInput,
) -> Result<ContactMap, String> {
    let n = input.stud_count;
    let id = input.gasket_id_mm;
    let od = input.gasket_od_mm;
    let g = input.gasket_diameter_mm;
    let pcd = input.bolt_circle_mm;
    let preload = input.preload_kn;
    let ks = input.stud_stiffness_kn_mm;
    let kg = input.gasket_stiffness_mpa_mm;
    let [my, mz] = input.local_bending_knm;
    if !(3..=128).contains(&n) {
        return Err("Use 3 to 128 equally spaced studs".into());
    }
    super::positive(
        "Preload, stiffnesses and diameters",
        &[preload, ks, kg, id, od, g, pcd],
    )?;
    if !(id < g && g < od && od < pcd) {
        return Err("Require gasket ID < G < gasket OD < bolt circle".into());
    }
    super::nonnegative("Gauge pressure", &[input.pressure_kpa])?;
    let area = PI * 0.25 * (od - id) * (od + id);
    let cells = BANDS * SECTORS;
    let weight = area / cells as f64 / 1000.; // MPa to kN per sample
    let initial = preload * n as f64 / area * 1000.;
    let thrust = PI * 0.25 * g * g * input.pressure_kpa / 1e6;
    let radius = pcd / 2000.; // m
    let loads = [input.axial_kn + thrust, my / radius, mz / radius];
    super::positive(
        "Annulus, preload and stiffness scale",
        &[weight, initial, weight * kg, weight * initial, radius],
    )?;
    if !loads.iter().all(|x| x.is_finite()) {
        return Err("Invalid section loads".into());
    }
    let mut springs = Vec::with_capacity(n + cells);
    for i in 0..n {
        springs.push(Spring {
            arm: arm(1., i, n),
            initial: preload,
            stiffness: ks,
        });
    }
    // Midpoints in squared radius integrate the full-contact second moment exactly.
    for b in 0..BANDS {
        let r = (id * id + (od - id) * (od + id) * (b as f64 + 0.5) / BANDS as f64).sqrt() / pcd;
        for i in 0..SECTORS {
            springs.push(Spring {
                arm: arm(r, i, SECTORS),
                initial: -initial * weight,
                stiffness: kg * weight,
            });
        }
    }
    let mut q = [0.; 3];
    let scale = loads.iter().fold(preload * n as f64, |a, v| a.max(v.abs()));
    let tol = scale * 1e-10;
    // At q = 0 all springs carry preload. Keep a fraction of this tangent
    // for trial states that lack three independent active directions.
    let mut regularizer = [[0.; 3]; 3];
    for iteration in 0..100 {
        let (res, k) = equilibrium(&springs, q, loads);
        if iteration == 0 {
            regularizer = k.map(|row| row.map(|value| 1e-3 * value));
        }
        if !res.iter().all(|x| x.is_finite()) {
            break;
        }
        if res.iter().all(|x| x.abs() <= tol) {
            // The reported state must be unique: its engaged springs fix all three motions.
            correction(k, res)?;
            let stud_loads_kn: Vec<_> = springs[..n].iter().map(|s| s.force(q)).collect();
            let mut open = 0;
            let mut gasket_force_kn = 0.;
            let mut compression_mpa = Vec::with_capacity(BANDS);
            for row in springs[n..].chunks_exact(SECTORS) {
                let mut ring = Vec::with_capacity(SECTORS);
                for s in row {
                    let f = -s.force(q);
                    if f == 0. {
                        open += 1;
                    }
                    gasket_force_kn += f;
                    ring.push((f / weight).abs());
                }
                super::nonnegative("Gasket compression", &ring)?;
                compression_mpa.push(ring);
            }
            let moment_residual_knm = [res[1] * radius, res[2] * radius];
            super::nonnegative("Gasket force", &[gasket_force_kn])?;
            if !moment_residual_knm.iter().all(|x| x.is_finite()) {
                break;
            }
            return Ok(ContactMap {
                refinement: None,
                input,
                pressure_thrust_kn: thrust,
                initial_compression_mpa: initial,
                stud_loads_kn,
                compression_mpa,
                open_area_fraction: open as f64 / cells as f64,
                center_opening_mm: q[0],
                gasket_force_kn,
                force_residual_kn: res[0],
                moment_residual_knm,
            });
        }
        let step = match correction(k, res) {
            Ok(step) => step,
            Err(_) => correction(
                std::array::from_fn(|i| std::array::from_fn(|j| k[i][j] + regularizer[i][j])),
                res,
            )?,
        };
        // Backtrack at contact changes until the potential decreases enough
        // (Armijo). The Newton step descends the convex potential, whereas the
        // residual norm can stall when stiff and soft springs swap contact.
        let mut alpha = 1.;
        let mut progressed = false;
        let start = potential(&springs, q, loads);
        let slope = dot(res, step);
        for _ in 0..40 {
            let trial = std::array::from_fn(|i| q[i] - alpha * step[i]);
            // A step may disengage too many springs to fix the joint even when
            // the solution has full rank. The next step then uses the regularized tangent.
            let decrease = start - potential(&springs, trial, loads);
            // Very near equilibrium, subtracting potentials can lose the entire
            // decrease. Also accept a hundredfold reduction in residual norm.
            if decrease.is_finite()
                && (decrease >= 1e-4 * alpha * slope || {
                    let (r, _) = equilibrium(&springs, trial, loads);
                    dot(r, r) < 1e-4 * dot(res, res)
                })
            {
                q = trial;
                progressed = true;
                break;
            }
            alpha *= 0.5;
        }
        if !progressed {
            break;
        }
    }
    Err("Flange contact did not reach finite equilibrium. Check loads and stiffnesses.".into())
}
