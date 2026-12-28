# Find an imported run

A sample of five local CAESAR II reference screens showed how engineers associate a table entry with a specific node or an ordered From/To pair. The earlier section search matched text anywhere, so a request for N10 could include N100 and DN100. Opening a run closed the review before the user could compare neighboring rows.

Open **Issues → Import review → Sections**. Use the search box with the current model IDs. Returned files can have different numbers.

| Query | Matches |
| --- | --- |
| E2 | Only run 2 |
| N20 | All runs ending or starting at node 20 |
| 20-30 | A direct connection between the two nodes in either direction |
| 20>30 | From node 20 to node 30 only |
| "E2" | The original substring search, including tags and longer IDs |

Pairs accept optional N prefixes. The directed form also accepts an arrow. Parallel runs remain separate. Tag, material, size and schedule text still work with the section status and sort controls.

Click an ordinary table cell or press ↑ and ↓ in the search box. The highlighted row shows the two endpoint support types and signed differences in plant coordinates, in mm. These are end coordinates subtracted in the run's stored direction, even when searching in reverse. They are neither thermal movements nor developed pipe lengths. Select a node in the preview to inspect its properties. Use the edge link, **Locate**, or Enter in the search box to inspect the run. Locating closes the review. Changing the filter or sort resets the selection to the first match.

The preview changes no project data. **Export all JSON** still includes every section. The Sections search covers the current table. The [model explorer](PIPE_STRESS_WORKFLOW.md#find-an-element-from-the-drawing-or-input-table) uses the same exact ID and endpoint syntax with its own line filter. Neither maps source nodes across imports or resolves missing support definitions.
