# Take the selected centreline into CAD

Open [Cooling water](examples/cooling-water-review.json) and choose **Deliverables → Line sheets → Drawing**. Select **CW-102** and open **3D axes DXF**. Check the line, spool, number of runs and draft status, then choose **Save DXF**. Open the file in model space, use millimetres and zoom to extents. The trace sits below the plan. Use an isometric view to inspect risers that overlap in plan.

**Scope.** The DXF contains the complete selection across every sheet. **Reverse view** and page navigation affect the displayed projection only. **Save SVG** still saves the displayed sheet. A split at N13 produces SP-01 with six runs and SP-02 with five. Both files share the original plant origin and the split node. A draft is marked in the filename and in the drawing. The network fingerprint identifies the source model. Draft changes are recorded separately.

**Geometry.** ASCII R2000 model space uses global XYZ with Z up. Coordinates and node-to-node dimensions are in mm at 1:1. The six data layers can be hidden independently.

| Layer | Contents |
|---|---|
| AXES | One 3D line per pipe or bend chord |
| COMPONENTS | One line per other run, including the pump in the full model |
| NODES | Point at each distinct terminal or intermediate node and its number |
| LENGTHS | Editable text with run, true 3D distance, nodes and type |
| SUPPORTS | Recorded support text at supported nodes |
| TRACE | Project, line, revision, draft, network hash, warnings, check status and applicable records |

Text positions can move to separate labels in plan. Snap to points and line endpoints. The labels keep up to three decimal places in mm. Editing a line in CAD does not update the label. Node-to-node dimensions include no tangent deductions, weld preparation or end allowances. Use [the line registers](LINE_TAKEOFF.md) to review those separately. The exchange does not contain fitted bend arcs, equipment solids, associative dimensions, paper-space layouts or fabrication approval.

A missing position, conflicting node, zero span, inconsistent length, invalid split or unresolved plan prevents a new file. After a project change, reopen the sheets. Review warnings and the design check independently.

## Independent readback

With the web build and Chromium available, run the browser test in an empty output directory. The optional Python reader uses ezdxf 1.4.5. It is separate from the web build.

```sh
out=$(mktemp -d)
(cd web && LINE_DXF_EXPORTS="$out" node --test tests/line-dxf-ui.test.mjs)
uv run --no-project --with ezdxf==1.4.5 python experimental/line-dxf/verify_demo.py "$out"
```

On the public example the reader audited all four files without repairs or errors. It compared the LINE and POINT coordinates directly to the project, including the pump layer, direction, labels, represented support IDs, length rounding and draft flags. Within each file an in-memory change of 1 mm to one endpoint elevation failed the check.

| Scope | Runs | Nodes | Supports |
|---|---:|---:|---:|
| All | 19 | 20 | 11 |
| CW-102 | 11 | 12 | 7 |
| SP-01 | 6 | 7 | 4 |
| SP-02 | 5 | 6 | 4 |

The browser test also rejects stale export, verifies unchanged output when flipping the projection or changing pages and checks that an invalid split disables download. This is one public model and an independent file reader. A target CAD application round trip, large drawing legibility, dimension editing and project plotting conventions remain open.
