//! Argentine occasional actions for piping from INPRES-CIRSOC 103-I (2018)
//! and CIRSOC 102 (2025). The static checks use ASME B31.3 §302.3.6.

mod seismic;
mod tables;
mod wind;

pub use seismic::*;
pub use wind::*;

use crate::StressOptions;

fn linear_options(opts: &StressOptions) -> StressOptions {
    StressOptions {
        use_nonlinear_contact: false,
        certify_linear: false,
        ..opts.clone()
    }
}

fn positive(value: f64, name: &str) -> Result<(), String> {
    if value.is_finite() && value > 0.0 {
        Ok(())
    } else {
        Err(format!("{name} must be finite and positive, got {value}"))
    }
}
