//! Quadratic axial and thickness interpolation, real Fourier basis around
//! the circumference. All displacement coefficients are Cartesian. The
//! geometry uses the same basis so rigid motion has zero strain.
use super::{add, cross, dot, scale, Frame, Section, Vector, ORDER};
use std::f64::consts::TAU;

const H: usize = 2 * ORDER + 1;
const ANGLES: usize = 4 * (ORDER + 1);
const NS: usize = 9 * H;
const WIDTH: usize = 9 * H; // one ring, three layers x H x three translations
const D: usize = 3 * WIDTH;
const RULE: [(f64, f64); 3] = [
    (-0.7745966692414834, 5. / 9.),
    (0., 8. / 9.),
    (0.7745966692414834, 5. / 9.),
];

fn quadratic(x: f64) -> [(f64, f64); 3] {
    [
        (x * (x - 1.) / 2., x - 0.5),
        (1. - x * x, -2. * x),
        (x * (x + 1.) / 2., x + 0.5),
    ]
}

pub(super) struct Element {
    // Blocks Kij for scalar shapes i >= j, stored as full 3x3 matrices.
    k: Vec<[Vector; 3]>,
    gravity: Vec<f64>,
    pressure: Vec<Vector>,
}

impl Element {
    pub fn new(frames: [Frame; 3], sec: &Section, cap: bool) -> Result<Self, String> {
        let mut out = Self {
            k: vec![[[0.; 3]; 3]; NS * (NS + 1) / 2],
            gravity: vec![0.; NS],
            pressure: vec![[0.; 3]; NS],
        };
        let shear = sec.e / (2. * (1. + sec.nu));
        let lambda = 2. * shear * sec.nu / (1. - 2. * sec.nu);
        let half = (sec.ro - sec.ri) / 2.;
        for angle in 0..ANGLES {
            let theta = TAU * angle as f64 / ANGLES as f64;
            let (st, ct) = theta.sin_cos();
            let mut trig = [(1., 0.); H];
            for m in 1..=ORDER {
                let (s, c) = (m as f64 * theta).sin_cos();
                trig[m] = (c, -s * m as f64);
                trig[ORDER + m] = (s, c * m as f64);
            }
            // Add surface quadrature at the bore (r=-1) and closed end (x=1).
            for (x, wx) in RULE.into_iter().chain(cap.then_some((1., 1.))) {
                for (r, wr) in RULE.into_iter().chain([(-1., 1.)]) {
                    if x == 1. && r == -1. {
                        continue;
                    }
                    let weight = wx * wr * TAU / ANGLES as f64;
                    let radius = sec.ri + (r + 1.) * half;
                    let (mut dx, mut dr, mut dt) = ([0.; 3], [0.; 3], [0.; 3]);
                    let l = quadratic(x);
                    for (f, (v, dv)) in frames.iter().zip(l) {
                        let radial = add(scale(f.a, ct), scale(f.b, st));
                        let tangential = add(scale(f.b, ct), scale(f.a, -st));
                        dx = add(dx, scale(add(f.p, scale(radial, radius)), dv));
                        dr = add(dr, scale(radial, v * half));
                        dt = add(dt, scale(tangential, v * radius));
                    }
                    let ax = cross(dr, dt);
                    let ar = cross(dt, dx);
                    let at = cross(dx, dr);
                    let det = dot(dx, ax);
                    if !det.is_finite() || det <= 0. {
                        return Err("Inverted or degenerate wall element".into());
                    }
                    let surface = if x == 1. {
                        Some(scale(ax, 1000. * weight * sec.cap_ratio))
                    } else if r == -1. {
                        Some(scale(ar, 1000. * weight))
                    } else {
                        None
                    };
                    let mut grads = [[0.; 3]; NS];
                    for (i, (u, du)) in l.into_iter().enumerate() {
                        for (j, (v, dv)) in quadratic(r).into_iter().enumerate() {
                            for (k, (t, d)) in trig.into_iter().enumerate() {
                                let a = (3 * i + j) * H + k;
                                if let Some(force) = surface {
                                    out.pressure[a] = add(out.pressure[a], scale(force, u * v * t));
                                } else {
                                    out.gravity[a] -= weight * det * sec.body * u * v * t;
                                    grads[a] = scale(
                                        add(
                                            add(scale(ax, du * v * t), scale(ar, u * dv * t)),
                                            scale(at, u * v * d),
                                        ),
                                        (weight / det).sqrt(),
                                    );
                                }
                            }
                        }
                    }
                    if surface.is_some() {
                        continue;
                    }
                    // Integral of lambda div(u) div(v) + 2G eps(u):eps(v).
                    for (i, &gi) in grads.iter().enumerate() {
                        let start = i * (i + 1) / 2;
                        for (block, &gj) in out.k[start..start + i + 1].iter_mut().zip(&grads) {
                            let diag = shear * dot(gi, gj);
                            for a in 0..3 {
                                block[a][a] += diag;
                                for b in 0..3 {
                                    block[a][b] += lambda * gi[a] * gj[b] + shear * gj[a] * gi[b];
                                }
                            }
                        }
                    }
                }
            }
        }
        Ok(out)
    }
}

// Symmetric augmented matrix [K F; F' 0]. Eliminate only the mechanical
// coordinates. The final block is -F' K^-1 F. Only the contact rows
// are needed. Memory is independent of the number of axial elements.
pub(super) struct Assembly {
    a: Vec<f64>,
    first: bool,
    size: usize,
}

impl Assembly {
    pub fn new(seats: usize) -> Self {
        let size = D + 3 * seats + 2; // unit forces, gravity and pressure
        Self {
            size,
            a: vec![0.; size * size],
            first: true,
        }
    }
    fn eliminate(&mut self, start: usize, end: usize) -> Result<(), String> {
        let size = self.size;
        for i in start..end {
            let (head, tail) = self.a.split_at_mut((i + 1) * size);
            let pivot = &head[i * size..];
            if !pivot[i].is_finite() || pivot[i] <= 0. {
                return Err("Wall stiffness is not positive definite".into());
            }
            let inv = pivot[i].recip();
            for (j, row) in (i + 1..size).zip(tail.chunks_exact_mut(size)) {
                let factor = pivot[j] * inv;
                for (v, p) in row[j..].iter_mut().zip(&pivot[j..]) {
                    *v -= factor * p;
                }
            }
        }
        Ok(())
    }
    pub fn push(
        &mut self,
        element: &Element,
        rot: [Vector; 3],
        seat: Option<usize>,
    ) -> Result<(), String> {
        let size = self.size;
        if !self.first {
            // Retain the outgoing ring and accumulated work for the next element.
            for i in 0..WIDTH {
                let start = (2 * WIDTH + i) * size;
                self.a
                    .copy_within(start + 2 * WIDTH + i..start + D, i * size + i);
                self.a.copy_within(start + D..start + size, i * size + D);
                self.a[i * size + WIDTH..i * size + D].fill(0.);
            }
            self.a[WIDTH * size..D * size].fill(0.);
        }
        for i in 0..NS {
            let p = element.pressure[i];
            for a in 0..3 {
                let row = (3 * i + a) * size;
                if a == 2 {
                    self.a[row + size - 2] += element.gravity[i]
                }
                self.a[row + size - 1] += dot(rot[a], p);
            }
            for j in 0..=i {
                let k = element.k[i * (i + 1) / 2 + j];
                for a in 0..3 {
                    let row = (3 * j + a) * size + 3 * i;
                    let r = k.map(|v| dot(v, rot[a]));
                    for b in 0..3 {
                        self.a[row + b] += dot(rot[b], r);
                    }
                }
            }
        }
        if let Some(s) = seat {
            // Unit ring resultant, conjugate to the inner/outer mean displacement.
            for layer in [0, 2] {
                for axis in 0..3 {
                    self.a[(2 * WIDTH + 3 * layer * H + axis) * size + D + s * 3 + axis] += 0.5;
                }
            }
        }
        let start = if self.first { WIDTH } else { 0 };
        self.first = false;
        self.eliminate(start, 2 * WIDTH)
    }
    // Condense the outgoing ring onto its six rigid motions. For any
    // radius r, u = translation + rotation x r. The constant and first
    // sine/cosine coefficients represent that field exactly on all layers.
    pub fn rigid_tip(
        &mut self,
        sec: &Section,
        a: Vector,
        b: Vector,
        loads: &[super::branch::Wrench],
    ) -> Result<(), String> {
        let mut basis = [[0.; 6]; WIDTH];
        for (layer, r) in [sec.ri, (sec.ri + sec.ro) / 2., sec.ro]
            .into_iter()
            .enumerate()
        {
            let row = 3 * layer * H;
            for (j, axis) in super::EYE.into_iter().enumerate() {
                basis[row + j][j] = 1.;
                for (offset, direction) in [(1, a), (ORDER + 1, b)] {
                    let movement = cross(axis, scale(direction, r));
                    for k in 0..3 {
                        basis[row + 3 * offset + k][3 + j] = movement[k];
                    }
                }
            }
        }
        let size = self.size;
        let mut projected = vec![vec![0.; 6 + loads.len()]; 6];
        for (i, bi) in basis.iter().enumerate() {
            let row = (2 * WIDTH + i) * size;
            for (j, &v) in bi.iter().enumerate() {
                if v == 0. {
                    continue;
                }
                for (k, bk) in basis.iter().enumerate() {
                    let entry = if k >= i {
                        self.a[row + 2 * WIDTH + k]
                    } else {
                        self.a[(2 * WIDTH + k) * size + 2 * WIDTH + i]
                    };
                    for (c, &w) in bk.iter().enumerate() {
                        projected[j][c] += v * entry * w;
                    }
                }
                for c in 0..loads.len() {
                    projected[j][6 + c] += v * self.a[row + D + c];
                }
            }
        }
        for (j, row) in projected.iter_mut().enumerate() {
            for (c, wrench) in loads.iter().enumerate() {
                row[6 + c] += wrench[j];
            }
            let first = (D - 6 + j) * size + D - 6;
            self.a[first..first + row.len()].copy_from_slice(row);
        }
        self.eliminate(D - 6, D)
    }
    pub fn free_tip(&mut self) -> Result<(), String> {
        self.eliminate(2 * WIDTH, D)
    }
    pub fn add_work(&self, fields: &mut [Vec<f64>]) {
        let size = self.size;
        for (i, row) in fields.iter_mut().enumerate() {
            for (j, entry) in row.iter_mut().enumerate() {
                *entry -= self.a[(D + i.min(j)) * size + D + i.max(j)];
            }
        }
    }
}

// A single branch sees only a subset of unit loads. Check positive
// definiteness after summing the complementary energies of the whole tree.
pub(super) fn check_work(fields: &[Vec<f64>]) -> Result<(), String> {
    if !fields.iter().flatten().all(|v| v.is_finite()) {
        return Err("Nonfinite wall response".into());
    }
    let mut k = fields.to_vec();
    for i in 0..k.len() {
        if !k[i][i].is_finite() || k[i][i] <= 0. {
            return Err("Wall compliance is not positive definite".into());
        }
        for j in i + 1..k.len() {
            let factor = k[i][j] / k[i][i];
            for c in j..k.len() {
                k[j][c] -= factor * k[i][c];
            }
        }
    }
    Ok(())
}
