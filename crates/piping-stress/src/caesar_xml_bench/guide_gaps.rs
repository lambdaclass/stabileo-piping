//! Isolated replay of an XML guide merged into a fully restrained translation.
//! The ordinary import and design model retain their existing support.
use super::*;
use piping_ir::SupportKind;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Guide {
    pub node: usize,
    side_mm: f64,
    axial_mm: f64,
    friction: f64,
    // Original export axes, like the vectors in Comparison.
    side: [f64; 3],
    axial: [f64; 3],
}

fn parallel(a: [f64; 3], b: [f64; 3]) -> bool {
    let dot = |v: [f64; 3]| (0..3).map(|j| a[j] * v[j]).sum::<f64>();
    (dot(a).sqrt() - 1.).abs() < 1e-7 && (dot(b).abs() - 1.).abs() < 1e-7
}

pub(super) fn read(raw: &CiiRaw) -> Result<Vec<Guide>, String> {
    if raw.z_up != Some(false) {
        return Err("The bilateral guide trial requires a confirmed Y-up export.".into());
    }
    if raw
        .format_warnings
        .iter()
        .any(|w| w.code == "ciiRestraintSkipped")
    {
        return Err("The bilateral guide trial cannot verify skipped restraint types.".into());
    }
    let mm = raw
        .units
        .filter(|u| u[0].is_finite() && u[0] > 0.)
        .map(|u| 25.4 / u[0])
        .ok_or("Missing XML gap units.")?;
    let mut rows = BTreeMap::new();
    for r in raw.restraints.iter().flatten() {
        rows.entry(r.node).or_insert_with(Vec::new).push(r);
    }
    let mut guides = Vec::new();
    for (node, group) in rows {
        // CII codes after XML translation. Placeholder directions are zero
        // vectors, deliberately rejected even on axis-aligned runs.
        let find = |kind| group.iter().copied().find(|r| r.restraint_type == kind);
        let (Some(seat), Some(side), Some(stop)) = (find(3), find(8), find(9)) else {
            continue;
        };
        if !group.iter().any(|r| r.gap != 0.) {
            continue;
        }
        if group.len() != 3
            || raw.displacements.iter().any(|d| d.node == node)
            || group
                .iter()
                .any(|r| r.connecting_node != 0 || r.stiffness != 0. || !(r.gap * mm).is_finite())
            || seat.gap != 0.
            || side.gap <= 0.
            || stop.gap <= 0.
            || !parallel(seat.cosines, [0., 1., 0.])
            || !seat.friction.is_finite()
            || seat.friction < 0.
            || side.friction != 0.
            || stop.friction != 0.
        {
            return Err(format!("Unsupported bilateral guide N{node}. Check gaps, stiffness, friction and restraint directions."));
        }
        guides.push(Guide {
            node,
            side_mm: side.gap * mm,
            axial_mm: stop.gap * mm,
            friction: seat.friction,
            side: side.cosines,
            axial: stop.cosines,
        });
    }
    if guides.is_empty() {
        return Err(
            "No eligible two-way vertical restraint with gapped guide and axial stop.".into(),
        );
    }
    Ok(guides)
}

impl Guide {
    pub(super) fn install(
        &self,
        net: &mut PipingNetwork,
        notes: &mut Vec<String>,
    ) -> Result<(), String> {
        let id = self.node;
        let invalid = || {
            format!("Cannot safely restore bilateral guide N{id}. Check the merged support, adjoining runs and XML axes.")
        };
        let s = &mut net.stress_data;
        let index = net
            .nodes
            .iter()
            .position(|n| n.id == id)
            .ok_or_else(invalid)?;
        if !matches!(net.nodes[index].support,SupportKind::Flexible {k_rot_knm_rad,..} if k_rot_knm_rad==[0.;3])
            || s.fixed_dofs.get(&id) != Some(&[true, true, true, false, false, false])
            || net.nodes[index].imposed_displacement_m.is_some()
            || s.one_way_dofs.contains_key(&id)
            || s.guide_stops.contains_key(&id)
            || s.bilinear_stops.contains_key(&id)
            || s.node_links.iter().any(|l| l.a == id || l.b == id)
        {
            return Err(invalid());
        }
        let [x, y, z] = net.nodes[index].position;
        let mut runs = 0;
        for e in net.edges.iter().filter(|e| e.from == id || e.to == id) {
            let other = if e.from == id { e.to } else { e.from };
            let [u, v, w] = net
                .nodes
                .iter()
                .find(|n| n.id == other)
                .ok_or_else(invalid)?
                .position;
            let (dx, dy) = (u - x, v - y);
            let l = dx.hypot(dy);
            if l <= 0.
                || (w - z).abs() > 1e-8 * l
                || !parallel(self.axial, [dx / l, 0., -dy / l])
                || !parallel(self.side, [dy / l, 0., dx / l])
            {
                return Err(invalid());
            }
            runs += 1;
        }
        if runs == 0 {
            return Err(invalid());
        }
        s.fixed_dofs.remove(&id);
        s.guide_stops.insert(id, self.axial_mm * 0.001);
        net.nodes[index].support = SupportKind::Guide {
            clearance_m: self.side_mm * 0.001,
            friction: self.friction,
        };
        notes.push(format!("Bilateral guide trial N{id}: XML guide {:.4} mm, axial stop {:.4} mm. Two opposing vertical faces with zero clearance, model-derived stiffness and input friction {:.4} before case multipliers. Import warnings describe the base model.", self.side_mm,self.axial_mm,self.friction));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> CiiRaw {
        let xml = include_str!("../../../../docs/examples/commercial-review/DEMO_INPUT.XML")
            .replacen(
                "</PIPINGELEMENT>",
                r#"
            <RESTRAINT NODE="20" TYPE="2" XCOSINE="0" YCOSINE="1" ZCOSINE="0" FRIC_COEF="0.3"/>
            <RESTRAINT NODE="20" TYPE="7" XCOSINE="0" YCOSINE="0" ZCOSINE="1" GAP="4"/>
            <RESTRAINT NODE="20" TYPE="10" XCOSINE="-1" YCOSINE="0" ZCOSINE="0" GAP="3"/>
            </PIPINGELEMENT>"#,
                1,
            );
        let mut raw = piping_interop::caesar_xml::parse_caesar_input_xml(&xml).unwrap();
        raw.z_up = Some(false);
        raw
    }

    #[test]
    fn guide_compiles_three_opposing_pairs_and_scales_only_vertical_friction() {
        let raw = input();
        let guide = read(&raw).unwrap().pop().unwrap();
        let mut net = import_cii_raw(raw).unwrap().network;
        let mut opts = StressOptions::default();
        let condition = net.conditions[0].clone();
        let base = crate::compiler::compile_network(&net, &condition, &opts).unwrap();
        assert!(base.gap_elements.iter().all(|g| g.node_j != 20));
        guide.install(&mut net, &mut Vec::new()).unwrap();
        opts.review_geometry.bilateral_guides.push(20);
        for scale in [1., 0.5, 0.] {
            net.stress_data
                .cases
                .entry(condition.id.clone())
                .or_default()
                .friction_multiplier = Some(scale);
            let model = crate::compiler::compile_network(&net, &condition, &opts).unwrap();
            let faces: Vec<_> = model
                .gap_elements
                .iter()
                .filter(|g| g.node_j == 20)
                .collect();
            assert_eq!(faces.len(), 6);
            for (axis, gap) in [0.003, 0.004, 0.].iter().enumerate() {
                for sign in [-1., 1.] {
                    let g = faces.iter().find(|g| g.normal()[axis] == sign).unwrap();
                    assert!((g.initial_gap - gap).abs() < 1e-12);
                    assert_eq!(
                        g.friction_coefficient.or(g.friction),
                        (axis == 2 && scale > 0.).then_some(0.3 * scale)
                    );
                    assert_eq!(g.stiffness, faces[0].stiffness);
                    assert_eq!(g.node_i, faces[0].node_i);
                }
            }
        }
    }

    #[test]
    fn require_y_up_and_convert_gap_units() {
        let mut raw = input();
        raw.z_up = None;
        assert!(read(&raw).is_err());
        raw.z_up = Some(true);
        assert!(read(&raw).is_err());
        raw.z_up = Some(false);
        raw.units.as_mut().unwrap()[0] = 1.;
        let g = read(&raw).unwrap().pop().unwrap();
        assert_eq!(g.side_mm, 4. * 25.4);
        assert_eq!(g.axial_mm, 3. * 25.4);
    }
}
