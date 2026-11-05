# Foodcost recovery — 2026-11-05

Approved scope: exclude Berehomet (Poster spot 24) from the working foodcost roster effective 2026-10-20. This is an operational boundary based on absent sales, not proof of the physical closure date. Retain historical runs and facts. Recover 2026-10-22 through 2026-11-04 for the remaining 25 stores.

## Observed initial state

Migration 059 and the source changes selecting v_foodcost_stores were already present in the workspace when this continuation started. Live SQL readback confirmed the closure row and the new roster view already existed. The current foodcost roster contained 25 stores and matched access.getSpots. This continuation did not apply migration 059.

Only one of the 350 required date/store cells was already complete. The recovery reused syncPosterSalesSpotDay with missingOnly=true, its per-cell lease and completion RPC, and count/order/monetary readback. Two concurrent requests were used. The first invocation stopped on database transport errors after 249 successful returns. A second missing-only preflight found 251 complete cells, skipped them, and completed the remaining 99. Final SQL readback: all 14 dates have 25 completed stores, with zero failed or running run versions in the recovery window.

Berehomet history readback is unchanged: completed 2026-10-19 snapshot paid 279838 minor units (UAH 2798.38), followed by zero-paid completed snapshots for October 20 and 21. No history was deleted. No source sales or store-directory records were modified.

## Code and validation

Foodcost roster verification and command-center store selector use v_foodcost_stores instead of the shared v_stores directory. Unknown differences against Poster continue to fail closed. Added an explicit test asserting use of the foodcost-specific roster.

38 focused tests passed. Typecheck and production build passed. Build retains existing lint warnings in absences/schedules and an outdated Browserslist warning.

Live server-loader checks after recovery: 7 days complete (175/175), 14 days complete (350/350), 30 days complete (750/750), 60 days complete (1500/1500). These checks use current time as asOf so the recovery snapshots are visible.

Historical period totals still explicitly use the current roster and historicalRosterVerified=false, as before. Retaining spot 24 history does not mean this change introduces date-dependent membership into aggregated historical periods.

## Deployment limitation

The locally available VERCEL_TOKEN returned HTTP 403 forbidden for the configured project. No deployment or git push was performed. Production browser behavior and the next scheduled cron execution are not verified. The old deployed code can still fail against shared v_stores until the corrected source is deployed. A valid Vercel credential or an authorized deployment through the project's normal pipeline is required.

Recovery utilities are in feedback-admin/.scratch/foodcost-recovery-2026-11-05/ (git ignored). They are bounded to the approved 14 dates and 25 verified stores; completed snapshots are skipped.

