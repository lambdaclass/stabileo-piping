//! Semismooth Newton on unilateral reactions and Coulomb disks.
use super::{Seat, Vector};
use crate::pressure_cycle::PressureContact;
use std::array::from_fn;

type Forces = Vec<f64>;
type Jacobian = Vec<Forces>;
const TOL: f64 = 1e-10;

fn correction(mut k: Jacobian, mut r: Forces) -> Result<Forces, String> {
    let dofs = r.len();
    for j in 0..dofs {
        let p = (j..dofs)
            .max_by(|&a, &b| k[a][j].abs().total_cmp(&k[b][j].abs()))
            .unwrap();
        k.swap(j, p);
        r.swap(j, p);
        if k[j][j].abs() < 1e-14 {
            return Err("Singular wall contact tangent".into());
        }
        for i in j + 1..dofs {
            let m = k[i][j] / k[j][j];
            for c in j + 1..dofs {
                k[i][c] -= m * k[j][c]
            }
            r[i] -= m * r[j];
        }
    }
    for i in (0..dofs).rev() {
        for j in i + 1..dofs {
            r[i] -= k[i][j] * r[j]
        }
        r[i] /= k[i][i];
    }
    Ok(r)
}

#[derive(Clone)]
pub(super) struct Memory {
    force: Forces,
    origin: Vec<[f64; 2]>,
}

impl Memory {
    pub fn new(count: usize) -> Self {
        Self {
            force: vec![0.; 3 * count],
            origin: vec![[0.; 2]; count],
        }
    }
    pub fn advance(
        &mut self,
        fields: &[Vec<f64>],
        seats: &[Seat],
        mpa: f64,
    ) -> Result<Vec<PressureContact>, String> {
        let dofs = fields.len();
        let compliance = |i: usize| {
            let s = &seats[i / 3];
            if i % 3 == 2 {
                1. / s.kn
            } else if s.mu > 0. {
                1. / (s.mu * s.kn)
            } else {
                0.
            }
        };
        let mut rho: Forces = (0..dofs)
            .map(|i| 1. / (fields[i][i] + compliance(i)))
            .collect();
        for a in (0..dofs).step_by(3) {
            rho[a] = rho[a].min(rho[a + 1]);
            rho[a + 1] = rho[a];
        }
        let motion = |f: &[f64]| -> Forces {
            fields
                .iter()
                .map(|row| {
                    row[dofs]
                        + mpa * row[dofs + 1]
                        + row.iter().zip(f).map(|(a, b)| a * b).sum::<f64>()
                })
                .collect()
        };
        let mut eye = vec![vec![0.; dofs]; dofs];
        for (i, row) in eye.iter_mut().enumerate() {
            row[i] = 1.;
        }
        let dy: Jacobian = (0..dofs)
            .map(|i| {
                (0..dofs)
                    .map(|j| eye[i][j] - rho[i] * (fields[i][j] + eye[i][j] * compliance(i)))
                    .collect()
            })
            .collect();
        let residual = |f: &[f64]| {
            let u = motion(f);
            let y: Forces = (0..dofs)
                .map(|i| {
                    let origin = if i % 3 == 2 {
                        0.
                    } else {
                        self.origin[i / 3][i % 3]
                    };
                    f[i] - rho[i] * (u[i] + compliance(i) * f[i] - origin)
                })
                .collect();
            let mut r = f.to_vec();
            let mut jac = eye.clone();
            for (s, seat) in seats.iter().enumerate() {
                let a = 3 * s;
                let n = a + 2;
                if y[n] <= 0. {
                    continue;
                }
                r[n] -= y[n];
                for j in 0..dofs {
                    jac[n][j] -= dy[n][j];
                }
                if seat.mu == 0. {
                    continue;
                }
                let limit = seat.mu * y[n];
                let len = y[a].hypot(y[a + 1]);
                for i in a..n {
                    if len <= limit {
                        r[i] -= y[i];
                        for j in 0..dofs {
                            jac[i][j] -= dy[i][j];
                        }
                    } else {
                        let d = y[i] / len;
                        r[i] -= d * limit;
                        for j in 0..dofs {
                            let dl = (y[a] * dy[a][j] + y[a + 1] * dy[a + 1][j]) / len;
                            jac[i][j] -= d * seat.mu * dy[n][j] + limit / len * (dy[i][j] - d * dl);
                        }
                    }
                }
            }
            (r, jac)
        };
        let norm = |r: &[f64]| r.iter().map(|x| x * x).sum::<f64>().sqrt();
        // Small scaled residuals can hide a non-negligible penalty mismatch
        // on stiff supports. Continue Newton until the physical laws also hold.
        let spring_ok = |i: usize, seat: &Seat, f: &[f64], u: &[f64]| {
            let z = u[i + 2];
            let limit = f[i + 2].max(0.) * seat.mu;
            let kt = seat.mu * seat.kn;
            let trial: [f64; 2] = from_fn(|k| -kt * (u[i + k] - self.origin[i / 3][k]));
            let length = trial[0].hypot(trial[1]);
            let factor = if length > limit { limit / length } else { 1. };
            u[i..i + 3]
                .iter()
                .chain(&trial)
                .chain(&[limit, length])
                .all(|x| x.is_finite())
                && (f[i + 2] - seat.kn * (-z).max(0.)).abs() <= 1e-7
                && (0..2).all(|k| (f[i + k] - trial[k] * factor).abs() <= 1e-7)
        };
        let newton = |mut f: Forces, damped: bool| -> Result<Forces, String> {
            for _ in 0..60 {
                let (r, k) = residual(&f);
                let error = norm(&r);
                if error <= TOL {
                    let u = motion(&f);
                    if seats
                        .iter()
                        .enumerate()
                        .all(|(s, seat)| spring_ok(3 * s, seat, &f, &u))
                    {
                        return Ok(f);
                    }
                }
                let step = correction(k, r)?;
                if !damped {
                    for (v, d) in f.iter_mut().zip(step) {
                        *v -= d;
                    }
                    if !f.iter().all(|v| v.is_finite()) {
                        return Err("Non-finite wall contact iterate".into());
                    }
                    continue;
                }
                f = (0..24)
                    .find_map(|j| {
                        let scale = 0.5_f64.powi(j);
                        let trial: Forces =
                            f.iter().zip(&step).map(|(v, d)| v - d * scale).collect();
                        (norm(&residual(&trial).0) < error).then_some(trial)
                    })
                    .ok_or("Wall contact line search stalled")?;
            }
            Err("Wall contact did not equilibrate".into())
        };
        // A projection kink can trap a decreasing-residual search on the
        // wrong active set. First restart from zero. If that also stalls,
        // allow full Newton steps from the last accepted reaction to cross
        // the kink. Every attempt uses the same pressure and slip origins,
        // and must satisfy both the projection and the physical spring laws.
        let f = newton(self.force.clone(), true)
            .or_else(|err| {
                if self.force.iter().all(|&v| v == 0.) {
                    return Err(err);
                }
                newton(vec![0.; dofs], true)
            })
            .or_else(|_| newton(self.force.clone(), false))?;
        let u = motion(&f);
        let mut out = Vec::new();
        let mut next = self.origin.clone();
        for (s, seat) in seats.iter().enumerate() {
            let i = 3 * s;
            let relative_m: Vector = from_fn(|k| u[i + k]);
            let z = u[i + 2];
            let normal = f[i + 2].max(0.);
            let limit = normal * seat.mu;
            let kt = seat.mu * seat.kn;
            let trial: [f64; 2] = from_fn(|k| -kt * (u[i + k] - self.origin[s][k]));
            let length = trial[0].hypot(trial[1]);
            let state = if z > 0. {
                "open"
            } else if seat.mu == 0. {
                "frictionless"
            } else if length > limit {
                "slide"
            } else {
                "stick"
            };
            // Recheck the physical spring laws separately from the scaled projection.
            if !spring_ok(i, seat, &f, &u) {
                return Err("Wall contact spring check failed".into());
            }
            let shear = if z > 0. || kt == 0. {
                [0.; 3]
            } else {
                [f[i], f[i + 1], 0.]
            };
            if state != "stick" && kt > 0. {
                next[s] = from_fn(|k| u[i + k] + shear[k] / kt);
                let work: f64 = (0..2)
                    .map(|k| shear[k] * (next[s][k] - self.origin[s][k]))
                    .sum();
                if !work.is_finite() || work > 1e-14 {
                    return Err("Positive friction work in wall contact".into());
                }
            }
            out.push(PressureContact {
                node_id: seat.id,
                gap_id: seat.gap,
                state,
                normal: [0., 0., 1.],
                normal_kn: if z > 0. { 0. } else { normal },
                friction_kn: shear,
                relative_m,
                opening_m: z.max(0.),
                limit_kn: if z > 0. { 0. } else { limit },
            });
        }
        self.force = f;
        self.origin = next;
        Ok(out)
    }
}
