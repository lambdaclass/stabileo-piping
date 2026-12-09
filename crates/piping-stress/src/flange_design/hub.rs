//! ASME BPVC VIII-1 (2015), Table 2-7.1 and Figures 2-7.1 through 2-7.6.

pub(super) struct RingFactors {
    pub t: f64,
    pub u: f64,
    pub y: f64,
    pub z: f64,
}

impl RingFactors {
    #[allow(clippy::approx_constant)] // Keep the decimal coefficients of Figure 2-7.1.
    pub fn new(k: f64) -> Self {
        let k2 = k * k;
        let log = k.log10();
        let numerator = k2 * (1.0 + 8.55246 * log) - 1.0;
        Self {
            t: numerator / ((1.04720 + 1.9448 * k2) * (k - 1.0)),
            u: numerator / (1.36136 * (k2 - 1.0) * (k - 1.0)),
            y: (0.66845 + 5.71690 * k2 * log / (k2 - 1.0)) / (k - 1.0),
            z: (k2 + 1.0) / (k2 - 1.0),
        }
    }
}

pub(super) struct HubFactors {
    pub f_flexibility: f64,
    pub v: f64,
    pub f_stress: f64,
}

impl HubFactors {
    pub fn new(g1_over_g0: f64, h_over_h0: f64, integral: bool) -> Self {
        if integral && g1_over_g0 == 1.0 {
            return Self {
                f_flexibility: 0.908920,
                v: 0.550103,
                f_stress: 1.0,
            };
        }

        let a = g1_over_g0 - 1.0;
        let a2 = a * a;
        let a3 = a2 * a;
        let c = 43.68 * h_over_h0.powi(4);
        let c1 = 1.0 / 3.0 + a / 12.0;
        let c2 = 5.0 / 42.0 + 17.0 * a / 336.0;
        let c3 = 1.0 / 210.0 + a / 360.0;
        let c5 = 1.0 / 90.0 + 5.0 * a / 1008.0 - g1_over_g0.powi(3) / c;
        let c7 = 215.0 / 2772.0
            + 51.0 * a / 1232.0
            + (60.0 / 7.0 + 225.0 * a / 14.0 + 75.0 * a2 / 7.0 + 5.0 * a3 / 2.0) / c;
        let c8 = 31.0 / 6930.0
            + 128.0 * a / 45045.0
            + (6.0 / 7.0 + 15.0 * a / 7.0 + 12.0 * a2 / 7.0 + 5.0 * a3 / 11.0) / c;
        let c10 = 29.0 / 3780.0 + 3.0 * a / 704.0
            - (0.5 + 33.0 * a / 14.0 + 81.0 * a2 / 28.0 + 13.0 * a3 / 12.0) / c;
        let c12 = 1.0 / 2925.0
            + 71.0 * a / 300300.0
            + (8.0 / 35.0 + 18.0 * a / 35.0 + 156.0 * a2 / 385.0 + 6.0 * a3 / 55.0) / c;
        let c14 = 197.0 / 415800.0 + 103.0 * a / 332640.0
            - (1.0 / 35.0 + 6.0 * a / 35.0 + 17.0 * a2 / 70.0 + a3 / 10.0) / c;

        // Table 2-7.1 eqs. (18)–(27) are ratios of determinants with one column replaced.
        let col1 = [c1, c2, c3];
        let col2 = [c2, c7, c8];
        let col3 = [c3, c8, c12];
        let c16 = determinant(col1, col2, col3);
        let second_load = [c5, c10, c14];
        let c18 = determinant(second_load, col2, col3) / c16;
        let c21 = determinant(col1, second_load, col3) / c16;
        let c24 = determinant(col1, col2, second_load) / c16;

        let f_divisor = (c / 2.73).powf(0.25) * g1_over_g0.powi(3) / c;
        let v_divisor = (2.73 / c).powf(0.25) * g1_over_g0.powi(3);
        let bending = |e1, e2, e3| {
            e1 * (0.5 + a / 6.0) + e2 * (0.25 + 11.0 * a / 84.0) + e3 * (1.0 / 70.0 + a / 105.0)
        };
        if !integral {
            return Self {
                f_flexibility: ((1.0 / 40.0 + a / 72.0) - bending(c18, c21, c24)) / f_divisor,
                v: (0.25 - c24 / 5.0 - 1.5 * c21 - c18) / v_divisor,
                f_stress: 1.0,
            };
        }

        let c4 = 11.0 / 360.0 + 59.0 * a / 5040.0 + (1.0 + 3.0 * a) / c;
        let c6 = 1.0 / 120.0 + 17.0 * a / 5040.0 + 1.0 / c;
        let c9 = 533.0 / 30240.0
            + 653.0 * a / 73920.0
            + (0.5 + 33.0 * a / 14.0 + 39.0 * a2 / 28.0 + 25.0 * a3 / 84.0) / c;
        let c11 = 31.0 / 6048.0
            + 1763.0 * a / 665280.0
            + (0.5 + 6.0 * a / 7.0 + 15.0 * a2 / 28.0 + 5.0 * a3 / 42.0) / c;
        let c13 = 761.0 / 831600.0
            + 937.0 * a / 1663200.0
            + (1.0 / 35.0 + 6.0 * a / 35.0 + 11.0 * a2 / 70.0 + 3.0 * a3 / 70.0) / c;
        let c15 = 233.0 / 831600.0
            + 97.0 * a / 554400.0
            + (1.0 / 35.0 + 3.0 * a / 35.0 + a2 / 14.0 + 2.0 * a3 / 105.0) / c;

        let second = [c4, c9, c13];
        let third = [c6, c11, c15];
        let c17 = determinant(second, col2, col3) / c16;
        let c19 = determinant(third, col2, col3) / c16;
        let c20 = determinant(col1, second, col3) / c16;
        let c22 = determinant(col1, third, col3) / c16;
        let c23 = determinant(col1, col2, second) / c16;
        let c25 = determinant(col1, col2, third) / c16;

        let c26 = -(c / 4.0).powf(0.25);
        let c27 = c20 - c17 - 5.0 / 12.0 + c17 * c26;
        let c28 = c22 - c19 - 1.0 / 12.0 + c19 * c26;
        let c29 = -(c / 4.0).sqrt();
        let c30 = -(c / 4.0).powf(0.75);
        let c31 = 1.5 * a - c17 * c30;
        let c32 = 0.5 - c19 * c30;
        let c33 = 0.5 * c26 * c32 + c28 * c31 * c29 - (0.5 * c30 * c28 + c32 * c27 * c29);
        let c34 = 1.0 / 12.0 + c18 - c21 - c18 * c26;
        let c35 = c18 * c30;
        let c36 = (c28 * c35 * c29 - c32 * c34 * c29) / c33;
        let c37 = (0.5 * c26 * c35 + c34 * c31 * c29 - (0.5 * c30 * c34 + c35 * c27 * c29)) / c33;

        let e1 = c17 * c36 + c18 + c19 * c37;
        let e2 = c20 * c36 + c21 + c22 * c37;
        let e3 = c23 * c36 + c24 + c25 * c37;
        let e4 = 0.25 + c37 / 12.0 + c36 / 4.0 - e3 / 5.0 - 1.5 * e2 - e1;
        let e6 = bending(e1, e2, e3)
            - c36 * (7.0 / 120.0 + a / 36.0 + 3.0 * a / c)
            - 1.0 / 40.0
            - a / 72.0
            - c37 * (1.0 / 60.0 + a / 120.0 + 1.0 / c);
        Self {
            f_flexibility: -e6 / f_divisor,
            v: e4 / v_divisor,
            f_stress: (c36 / g1_over_g0).max(1.0),
        }
    }
}

fn determinant([a, d, g]: [f64; 3], [b, e, h]: [f64; 3], [c, f, i]: [f64; 3]) -> f64 {
    a * (e * i - f * h) + b * (f * g - d * i) + c * (d * h - e * g)
}
