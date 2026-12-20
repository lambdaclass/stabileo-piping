//! Twenty-node serendipity brick. The natural axes are radius, azimuth and
//! length. Reduced volume integration matches the C3D20R comparison. Surface
//! tractions use a separate 3×3 rule on the actual curved faces.
use super::{add, cross, dot, scale, Section, Vector};

pub(super) const NODES: [[i32; 3]; 20] = [
    [-1, -1, -1],
    [1, -1, -1],
    [1, 1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
    [1, -1, 1],
    [1, 1, 1],
    [-1, 1, 1],
    [0, -1, -1],
    [1, 0, -1],
    [0, 1, -1],
    [-1, 0, -1],
    [0, -1, 1],
    [1, 0, 1],
    [0, 1, 1],
    [-1, 0, 1],
    [-1, -1, 0],
    [1, -1, 0],
    [1, 1, 0],
    [-1, 1, 0],
];

fn shape(x: Vector, node: [i32; 3]) -> (f64, Vector) {
    let s = node.map(f64::from);
    let mut f = [0.; 3];
    let mut d = s;
    let mut corner = true;
    for i in 0..3 {
        if s[i] == 0. {
            f[i] = 1. - x[i] * x[i];
            d[i] = -2. * x[i];
            corner = false;
        } else {
            f[i] = 1. + s[i] * x[i];
        }
    }
    let k = if corner { (dot(x, s) - 2.) / 8. } else { 0.25 };
    let product = f[0] * f[1] * f[2];
    (
        k * product,
        std::array::from_fn(|i| {
            k * d[i] * f[(i + 1) % 3] * f[(i + 2) % 3]
                + if corner { s[i] * product / 8. } else { 0. }
        }),
    )
}

struct Point {
    shape: [(f64, Vector); 20],
    weight: f64,
}
impl Point {
    fn new(x: Vector, weight: f64) -> Self {
        Self {
            shape: NODES.map(|node| shape(x, node)),
            weight,
        }
    }
    fn cofactors(&self, xyz: &[Vector; 20]) -> [Vector; 3] {
        let mut axes = [[0.; 3]; 3];
        for (&(_, grad), &p) in self.shape.iter().zip(xyz) {
            for k in 0..3 {
                axes[k] = add(axes[k], scale(p, grad[k]));
            }
        }
        let [r, a, x] = axes;
        [cross(a, x), cross(x, r), cross(r, a)]
    }
}

pub(super) struct Rule {
    volume: Vec<Point>,
    bore: Vec<Point>,
    cap: Vec<Point>,
}
impl Rule {
    pub fn new() -> Self {
        let mut volume = Vec::new();
        let mut bore = Vec::new();
        let mut cap = Vec::new();
        let g = (1_f64 / 3.).sqrt();
        for r in [-g, g] {
            for a in [-g, g] {
                for x in [-g, g] {
                    volume.push(Point::new([r, a, x], 1.));
                }
            }
        }
        let b = (3_f64 / 5.).sqrt();
        let rule = [(-b, 5. / 9.), (0., 8. / 9.), (b, 5. / 9.)];
        for (u, wu) in rule {
            for (v, wv) in rule {
                bore.push(Point::new([-1., u, v], wu * wv));
                cap.push(Point::new([u, v, 1.], wu * wv));
            }
        }
        Self { volume, bore, cap }
    }
    pub fn assemble(
        &self,
        sec: &Section,
        xyz: [Vector; 20],
        ids: [Option<usize>; 20],
        bore: bool,
        cap: bool,
        rows: &mut [Vec<f64>],
        gravity: usize,
    ) -> Result<(), String> {
        let shear = sec.e / (2. * (1. + sec.nu));
        let lambda = 2. * shear * sec.nu / (1. - 2. * sec.nu);
        for q in &self.volume {
            let cof = q.cofactors(&xyz);
            let mut dr = [0.; 3];
            for (&(_, d), &p) in q.shape.iter().zip(&xyz) {
                dr = add(dr, scale(p, d[0]));
            }
            let det = dot(dr, cof[0]);
            if !(det > 0. && det.is_finite()) {
                return Err("Invalid Jacobian at wall tee".into());
            }
            let inv = 1. / det.sqrt();
            let grads = q.shape.map(|(_, d)| {
                scale(
                    add(
                        add(scale(cof[0], d[0]), scale(cof[1], d[1])),
                        scale(cof[2], d[2]),
                    ),
                    inv,
                )
            });
            for (i, &id) in ids.iter().enumerate() {
                let Some(id) = id else { continue };
                rows[id + 2][gravity] -= det * sec.body * q.shape[i].0;
                let g = grads[i];
                for (j, &other) in ids.iter().enumerate() {
                    let Some(other) = other else { continue };
                    if id < other {
                        continue;
                    }
                    let h = grads[j];
                    let diagonal = shear * dot(g, h);
                    for a in 0..3 {
                        let row = &mut rows[id + a][other..other + 3];
                        row[a] += diagonal;
                        for b in 0..3 {
                            row[b] += lambda * g[a] * h[b] + shear * g[b] * h[a];
                        }
                    }
                }
            }
        }
        for (active, rule, axis, ratio) in [
            (bore, &self.bore, 0, 1.),
            (cap, &self.cap, 2, sec.cap_ratio),
        ] {
            if !active {
                continue;
            }
            for q in rule {
                let load = scale(q.cofactors(&xyz)[axis], 1000. * ratio * q.weight);
                for (i, &id) in ids.iter().enumerate() {
                    if let Some(id) = id {
                        for a in 0..3 {
                            rows[id + a][gravity + 1] += load[a] * q.shape[i].0;
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quadratic_brick_reproduces_linear_fields_and_their_gradients() {
        let rule = Rule::new();
        for q in rule.volume.iter().chain(&rule.bore).chain(&rule.cap) {
            let mut total = 0.;
            let mut gradient = [0.; 3];
            let mut jacobian = [[0.; 3]; 3];
            for ((value, derivative), node) in q.shape.into_iter().zip(NODES) {
                total += value;
                gradient = add(gradient, derivative);
                for i in 0..3 {
                    jacobian[i] = add(jacobian[i], scale(derivative, node[i] as f64));
                }
            }
            assert!((total - 1.).abs() < 1e-14);
            assert!(gradient.iter().all(|x| x.abs() < 1e-14));
            for (i, row) in jacobian.iter().enumerate() {
                for (j, x) in row.iter().enumerate() {
                    assert!((x - u8::from(i == j) as f64).abs() < 1e-14);
                }
            }
        }
    }
}
