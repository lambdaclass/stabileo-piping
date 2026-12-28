//! Per-edge liquid states and velocity-head losses for the steady solver.

use piping_ir::fluids::{FluidModel, FluidProperties};
use piping_ir::units::{ATM_PA, GRAVITY};
use piping_ir::{PipingEdge, PipingNetwork};
use serde::{Deserialize, Serialize};

use crate::gga::HydraulicOptions;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeFluidState {
    pub temperature_c: f64,
    pub pressure_abs_pa: f64,
    pub properties: FluidProperties,
}

/// A fixed liquid-property field for one steady solve. The volumetric GGA
/// retains one reference density for nodal pressure and keeps volume balances.
/// Each edge uses its bulk density for pressure losses and hydrostatic lift.
pub(crate) struct FluidField<'a> {
    model: Option<&'a FluidModel>,
    pub(crate) reference_state: Option<EdgeFluidState>,
    pub reference: FluidProperties,
}

impl<'a> FluidField<'a> {
    pub fn new(
        net: &'a PipingNetwork,
        opts: &HydraulicOptions,
        warnings: &mut Vec<String>,
    ) -> Result<Self, String> {
        let mut field = Self {
            model: None,
            reference_state: None,
            reference: net.fluid.constant_properties(),
        };
        if !opts.use_fluid_properties {
            return Ok(field);
        }
        let Some(model) = &net.fluid.property_model else {
            return Ok(field);
        };
        let condition = match opts.condition_id.as_deref() {
            Some(id) => Some(
                net.conditions
                    .iter()
                    .find(|c| c.id == id)
                    .ok_or_else(|| format!("Unknown hydraulic operating condition {id:?}"))?,
            ),
            None => net.conditions.first(),
        };
        let temperature_c = opts
            .temperature_c
            .or_else(|| condition.map(|c| c.temperature_c))
            .unwrap_or(net.install_temperature_c);
        let pressure_abs_pa = opts
            .pressure_abs_pa
            .or_else(|| condition.map(|c| c.pressure_pa + ATM_PA))
            .unwrap_or(ATM_PA);
        let evaluated = model
            .evaluate(temperature_c, pressure_abs_pa)
            .map_err(|e| format!("Reference fluid: {e}"))?;
        warnings.extend(
            evaluated
                .warnings
                .into_iter()
                .map(|w| format!("Reference fluid: {w}")),
        );
        field.model = Some(model);
        field.reference = evaluated.properties;
        field.reference_state = Some(EdgeFluidState {
            temperature_c,
            pressure_abs_pa,
            properties: field.reference,
        });
        Ok(field)
    }

    pub fn at_edge(
        &self,
        edge: &PipingEdge,
        thermal_temperature_c: Option<f64>,
        warnings: &mut Vec<String>,
    ) -> Result<Option<EdgeFluidState>, String> {
        let Some((model, reference)) = self.model.zip(self.reference_state) else {
            return Ok(None);
        };
        let temperature_c = edge
            .hydraulic_data
            .temperature_c
            .or(thermal_temperature_c)
            .unwrap_or(reference.temperature_c);
        let pressure_abs_pa = edge
            .hydraulic_data
            .pressure_abs_pa
            .unwrap_or(reference.pressure_abs_pa);
        if temperature_c == reference.temperature_c && pressure_abs_pa == reference.pressure_abs_pa
        {
            return Ok(Some(reference));
        }
        let evaluated = model
            .evaluate(temperature_c, pressure_abs_pa)
            .map_err(|err| format!("Edge {} fluid: {err}", edge.id))?;
        warnings.extend(
            evaluated
                .warnings
                .into_iter()
                .map(|w| format!("Edge {} fluid: {w}", edge.id)),
        );
        Ok(Some(EdgeFluidState {
            temperature_c,
            pressure_abs_pa,
            properties: evaluated.properties,
        }))
    }
}

/// Prepare a private constant-state network for the whole transient, including
/// the initial flow, modal masses and stress checks. Never average edge states.
pub fn freeze_surge_liquid(
    net: &PipingNetwork,
    opts: &HydraulicOptions,
) -> Result<(PipingNetwork, EdgeFluidState), String> {
    let mut warnings = Vec::new();
    let field = FluidField::new(net, opts, &mut warnings)?;
    let state = field.reference_state.ok_or(
        "Freezing the liquid requires a fluid property model and hydraulicOptions.useFluidProperties=true.",
    )?;
    for id in opts.edge_temperatures_c.keys() {
        if !net.edges.iter().any(|edge| edge.id == *id) {
            return Err(format!("Unknown edge E{id} in the liquid temperature field."));
        }
    }
    for edge in &net.edges {
        let local = field.at_edge(edge, opts.edge_temperatures_c.get(&edge.id).copied(), &mut warnings)?;
        if local != Some(state) {
            return Err(format!(
                "Water hammer requires a uniform liquid state. Check the hydraulic temperature and absolute pressure on E{} against the operating condition.",
                edge.id
            ));
        }
    }
    if let Some(first) = warnings.first() {
        return Err(format!("Cannot freeze a liquid with property warnings. {first}"));
    }
    let mut frozen = net.clone();
    let props = state.properties;
    frozen.fluid.property_model = None;
    frozen.fluid.density_kg_m3 = props.density_kg_m3;
    frozen.fluid.dynamic_viscosity_pa_s = props.dynamic_viscosity_pa_s;
    frozen.fluid.vapor_pressure_pa = props.vapor_pressure_pa;
    frozen.fluid.specific_heat_j_kg_k = props.specific_heat_j_kg_k;
    Ok((frozen, state))
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct EdgeProcess {
    pub fluid_state: Option<EdgeFluidState>,
    pub properties: FluidProperties,
    pub scale: f64,
    pub elevation_head_m: f64,
    // Forward then reverse. h_fitting = L q + C |q| q, with L finite at zero.
    fitting_loss: Option<[(f64, f64); 2]>,
}

impl EdgeProcess {
    pub fn new(
        edge: &PipingEdge,
        fluid_state: Option<EdgeFluidState>,
        reference: FluidProperties,
        area_m2: f64,
        diameter_m: f64,
        rise_m: f64,
    ) -> Result<Self, String> {
        let properties = fluid_state.map_or(reference, |s| s.properties);
        let scale = properties.density_kg_m3 / reference.density_kg_m3;
        let fittings = &edge.hydraulic_data.fittings;
        let fitting_loss = (!fittings.is_empty()).then(|| {
            [false, true].map(|reverse| {
                let (k1, k0) = fittings
                    .iter()
                    .map(|f| f.coefficients(diameter_m, reverse))
                    .fold((0.0, 0.0), |(a, b), (k1, k0)| (a + k1, b + k0));
                let divisor = 2.0 * GRAVITY * area_m2 * area_m2;
                (
                    k1 / divisor
                        * (properties.dynamic_viscosity_pa_s * area_m2
                            / (properties.density_kg_m3 * diameter_m)),
                    k0 / divisor,
                )
            })
        });
        if fitting_loss
            .is_some_and(|pairs| pairs.iter().any(|(l, c)| !l.is_finite() || !c.is_finite()))
        {
            return Err(format!(
                "Edge {} fitting coefficients overflow the edge bore basis",
                edge.id
            ));
        }
        Ok(Self {
            fluid_state,
            properties,
            scale,
            elevation_head_m: (scale - 1.0) * rise_m,
            fitting_loss,
        })
    }

    pub fn fitting_head(self, q: f64) -> (f64, f64) {
        let Some(pairs) = self.fitting_loss else {
            return (0.0, 0.0);
        };
        let (linear, quadratic) = pairs[usize::from(q < 0.0)];
        (
            linear * q + quadratic * q.abs() * q,
            linear + 2.0 * quadratic * q.abs(),
        )
    }

    pub fn apply(self, q: f64, head: f64) -> f64 {
        let head = if self.fitting_loss.is_some() {
            head + self.fitting_head(q).0
        } else {
            head
        };
        self.on_reference_basis(head)
    }

    // For h_ref = z + P/(rho_ref g), h_ref_from - h_ref_to is
    // rho_edge/rho_ref · h_edge + (rho_edge/rho_ref - 1) · (z_to - z_from).
    pub fn on_reference_basis(self, head: f64) -> f64 {
        if self.scale == 1.0 {
            head
        } else {
            self.scale * head + self.elevation_head_m
        }
    }
}
