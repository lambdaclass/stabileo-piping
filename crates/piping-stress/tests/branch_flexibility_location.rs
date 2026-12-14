//! ASME B31J-2017 Figure 1-6 and Table 1-1 Note (1): the branch flexibility of a branch
//! connection sits on the run pipe surface, at the end of a rigid length from the run
//! centerline, and the branch SIFs apply at the intersection point when do/Do > 0.5 and at the
//! branch centerline on the run pipe surface when do/Do <= 0.5.
//!
//! A branch cantilevered from a header anchored at both ends, loaded at its tip: the branch
//! moment is statically determinate, `P·s` at a distance `s` from the tip, so the sustained
//! stress the tip load adds tells where the branch was checked.

use std::collections::BTreeMap;
use std::f64::consts::PI;

use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::{
    solve_stress,
    tees::{BranchSpec, BranchType},
    StressOptions,
};

const BRANCH_EDGE: usize = 3;
const BRANCH_LENGTH_M: f64 = 1.0;
const TIP_LOAD_KN: f64 = 5.0;

fn node(id: usize, position: [f64; 3], support: SupportKind, load_kn: f64) -> PipingNode {
    PipingNode {
        id,
        name: None,
        position,
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: None,
        external_load_kn: (load_kn != 0.0).then_some([0.0, 0.0, -load_kn, 0.0, 0.0, 0.0]),
    }
}

fn pipe(id: usize, from: usize, to: usize, dn: u32) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
        from,
        to,
        kind: EdgeKind::Pipe {
            dn,
            schedule: "STD".into(),
            roughness_m: 4.5e-5,
            minor_loss_k: 0.0,
            bend_radius_m: None,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
        },
        material: "a106".into(),
    }
}

/// Header along X between anchors at x = ±3 m, through the tee at the origin; branch along Y
/// to a free tip, loaded downward there. Empty, unpressurized, at installation temperature.
fn tee(header_dn: u32, branch_dn: u32, tip_load_kn: f64) -> PipingNetwork {
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());
    let mut fluid = Fluid::water_20c();
    fluid.density_kg_m3 = 0.0;
    PipingNetwork {
        version: 1,
        name: "branch cantilevered from an anchored header".into(),
        install_temperature_c: 21.0,
        fluid,
        materials,
        conditions: vec![OperatingCondition {
            id: "AMB".into(),
            name: "AMB".into(),
            temperature_c: 21.0,
            pressure_pa: 0.0,
            cycles: 7_000,
        }],
        nodes: vec![
            node(1, [-3.0, 0.0, 0.0], SupportKind::Anchor, 0.0),
            node(2, [0.0, 0.0, 0.0], SupportKind::Free, 0.0),
            node(3, [3.0, 0.0, 0.0], SupportKind::Anchor, 0.0),
            node(4, [0.0, BRANCH_LENGTH_M, 0.0], SupportKind::Free, tip_load_kn),
        ],
        edges: vec![
            pipe(1, 1, 2, header_dn),
            pipe(2, 2, 3, header_dn),
            pipe(BRANCH_EDGE, 2, 4, branch_dn),
        ],
        obstacles: vec![],
        stress_data: Default::default(),
    }
}

/// Distance from the tip to where the branch was checked, from the sustained stress the tip
/// load adds: with no pressure, axial force or torsion, `S_L = I·M/Z`, linear in the moment.
fn checked_lever_arm(header_dn: u32, branch_dn: u32) -> f64 {
    let opts = StressOptions {
        use_nonlinear_contact: false,
        enable_tee_fittings: true,
        corrosion_allowance_m: 0.0,
        branch_specs: vec![BranchSpec {
            node_id: 2,
            branch_type: BranchType::WeldingTee,
            geometry: Default::default(),
        }],
        ..StressOptions::default()
    };
    let sl = |load: f64| {
        let res = solve_stress(&tee(header_dn, branch_dn, load), &opts).unwrap();
        let e = res.edges.iter().find(|e| e.edge_id == BRANCH_EDGE).unwrap().clone();
        (e.sl_mpa, e.sif_in_plane.max(e.sif_out_plane))
    };
    let (loaded, i) = sl(TIP_LOAD_KN);
    let (unloaded, _) = sl(0.0);
    assert!(i > 1.5, "a B31J branch SIF applies: {i}");
    let d = lookup_pipe(branch_dn, "STD").unwrap();
    let bore = d.od_m - 2.0 * d.wall_m;
    let z = PI / 32.0 * (d.od_m.powi(4) - bore.powi(4)) / d.od_m;
    let i_sus = (0.75 * i).max(1.0);
    (loaded - unloaded) * 1000.0 * z / (i_sus * TIP_LOAD_KN)
}

#[test]
fn branch_sifs_apply_at_the_intersection_point_when_do_over_do_exceeds_one_half() {
    // DN 150 on DN 150: do/Do = 1.
    let arm = checked_lever_arm(150, 150);
    assert!((arm - BRANCH_LENGTH_M).abs() < 1e-6, "{arm}");
}

#[test]
fn branch_sifs_apply_on_the_run_surface_when_do_over_do_is_at_most_one_half() {
    // DN 100 on DN 300: do/Do = 114.3/323.85 = 0.35. The surface is Do/2 from the centerline.
    let header = lookup_pipe(300, "STD").unwrap();
    let arm = checked_lever_arm(300, 100);
    let expected = BRANCH_LENGTH_M - 0.5 * header.od_m;
    assert!((arm - expected).abs() < 1e-6, "{arm} vs {expected}");
}

/// The rigid length is stiffened 100 times for its stiffness, not its mass: B31J-2017 Figure
/// C-2-3 gives it no weight, and the run pipe already carries the metal there. The modal mass
/// is the header's plus the branch's from the run surface to the tip.
#[test]
fn the_rigid_length_carries_no_mass() {
    let net = tee(300, 100, 0.0);
    let modal = piping_stress::dynamics::solve_modal_piping(
        &net,
        &piping_stress::dynamics::ModalOptions { num_modes: 4, ..Default::default() },
    )
    .unwrap();
    let rho = MaterialSpec::a106_gr_b().density_kg_m3;
    let (header, branch) = (lookup_pipe(300, "STD").unwrap(), lookup_pipe(100, "STD").unwrap());
    let expected = rho
        * (header.area_metal_m2 * 6.0 + branch.area_metal_m2 * (BRANCH_LENGTH_M - 0.5 * header.od_m));
    assert!(
        (modal.total_mass_kg - expected).abs() < 1e-6 * expected,
        "{} vs {expected}",
        modal.total_mass_kg
    );
}

/// The rigid length carries no weight, so it takes no inertia either: under a horizontal
/// acceleration `a`, the occasional reactions add up to `a` times the weight the sustained
/// reactions carry. Giving the rigid length the branch's weight per metre would add
/// `a·w_branch·D_o/2`.
#[test]
fn the_rigid_length_takes_no_occasional_inertia() {
    use piping_stress::occasional::{solve_occasional, OccasionalLoadCase};
    let opts = StressOptions {
        use_nonlinear_contact: false,
        enable_tee_fittings: true,
        branch_specs: vec![BranchSpec {
            node_id: 2,
            branch_type: BranchType::WeldingTee,
            geometry: Default::default(),
        }],
        ..StressOptions::default()
    };
    let net = tee(150, 150, 0.0);
    let a = 0.5;
    let res = solve_occasional(&net, &net.conditions[0], &OccasionalLoadCase::seismic("X", [a, 0.0, 0.0]), &opts)
        .unwrap();
    let weight: f64 = res.reactions.iter().map(|r| r.sus_force_kn[2]).sum();
    let inertia: f64 = res.reactions.iter().map(|r| r.occ_force_kn[0]).sum();
    let d = lookup_pipe(150, "STD").unwrap();
    let rigid_share = a * d.area_metal_m2 * 7_850.0 * 9.80665 / 1000.0 * d.od_m / 2.0;
    assert!(
        (inertia.abs() - a * weight).abs() < 0.05 * rigid_share,
        "occasional reactions {inertia} kN against a·W = {} kN (the rigid length's share would be {rigid_share} kN)",
        a * weight
    );
}
