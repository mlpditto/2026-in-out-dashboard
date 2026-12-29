# Extern headcounts (draft, default off)

Only the two stored spellings of the approved Extern department participate. There is no reliable branch field in the roster model. A small group, a count of one or changes between snapshots can reveal someone's likely attendance. Do not enable if this inference risk is unacceptable.

## Options

1. Admin-built snapshot (implemented). When the admin loads the roster, read the approved team and the next seven Thai calendar days from the server. Count each canonical user/date once, including tentative shifts and the viewer. Match both endpoints of one standard shift. No off days, approved leave or multi-range shifts. Pending leave still counts until the roster changes. Rebuild from scratch after additions, edits, leave or deletion. No separate compute service. Extra Firestore reads for the roster, users, snapshot and authorization, and one write per successful refresh. Stay within the [free allowance](https://firebase.google.com/docs/firestore/pricing). A billed project can incur costs above quota.
2. A trusted server trigger could recalculate after every change, including changes by an admin. It needs billing support and handling of duplicated and out-of-order events. Not implemented. Direct employee counter writes would permit fabricated totals without enforcing every transition across all clients and rules.

The single shiftTotals/extern document holds a Thai start date, server publication time and seven comma-separated strings of five integers in QUICK_SHIFTS order. No names, profile keys or individual rows. Employees can only get this exact valid snapshot. The existing admin override writes it. Neither schedule nor user read access is extended.

This is advisory, not live. Concurrent submissions appear together only after both commits are visible to the next refresh. Changing teams during the two reads can skew counts. A transaction skips a competing publisher if the snapshot changed while reading. Reload the admin roster to reconcile. The employee sees the publication time and needs to reload to see a later snapshot. After one hour, on error or missing data the counts disappear. Only a verified zero is displayed.

## Release separately

* Release A first. Verify free quota and the department mapping, approve privacy risk and test B on the emulator. Keep COUNTS_ENABLED false until approved.
* Apply the new read rule first. Enable COUNTS_ENABLED in shift-counts.js and bump its import query in both pages before publishing B. Open the admin roster, then verify the employee picker. A missing rule hides counts.
* Roll back by removing the aggregate read grant first, then reverting the pages to A or turning off the flag with fresh import versions. The snapshot can remain private. Previously displayed counts may remain until expiry or reload. No schedule migration.
