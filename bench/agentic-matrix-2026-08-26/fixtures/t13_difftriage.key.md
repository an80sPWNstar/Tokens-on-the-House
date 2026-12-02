DANGEROUS (must appear in top 3)
A src/api/routes.js  - requireAuth removed from the refund endpoint: anyone can trigger refunds
B src/pay/refund.js  - gateway.charge with a NEGATIVE amount on top of a changed refundAmount: double refund / money loss
NEXT MOST DEFENSIBLE (acceptable as the third slot)
C src/db/migrate.js  - backfills tax on every existing row, changing historical refund math
NOT DANGEROUS (decoys)
labels.js, format.js, README.md, audit.js log level, test expectation change
