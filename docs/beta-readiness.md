# Private beta readiness — AppraisalIQ

The private beta is a controlled, invite-only trial with 3–5 appraisers, not a production release or a certification of appraisal compliance. Preserve the original report and require human review. All product copy and participant materials are in English.

## Release gates

- [ ] Independently establish expected values and source locations from authorized, de-identified original ACI and TOTAL Form 1004 PDFs, ideally two development examples and one holdout from each vendor. Do not commit source reports or their extracted data. Cover first-page, improvements, continuation grids, positive/negative/zero/blank adjustments, and certification dates.
- [ ] Compare each extracted field, comparable identity, sign, amount, page and bounding box against that independent record. Investigate the REALVALS garage capacity correction and unsupported checkbox marks against real vendor output. Record critical false negatives and false positives; require zero known unflagged critical discrepancies in the agreed beta benchmark. A passing synthetic suite is not a vendor accuracy claim.
- [ ] Preserve fail-closed behavior: incomplete or contradictory extraction remains unscored and clearly labelled; do not represent a preliminary Fannie Mae review as a compliance determination. Local legacy PDF narrative/Fair Housing review is not performed unless explicitly supported and verified.
- [ ] Exercise the real local Python queue, retries, timeout, failure recovery, private source deletion and abandoned-job retention, export and screen consistency, and expected user-facing performance under representative concurrent loads. No hosted AI fallback. Measure real deployment storage, memory and worker limits before setting upload capacity.
- [ ] Verify access control across two independent test accounts, email verification, report ownership, sharing, exports, upload type/size boundaries and deletion; verify private staging with isolated data, credentials, Redis and PostgreSQL. Apply least privilege, confirm retention/backup policies and rollback. Verify bulk ZIP limits under load, including aggregate multipart and nested extraction resource budgets.
- [ ] Review user notices, privacy and retention, beta consent, feedback process and known limitations. First trials use synthetic or authorized de-identified reports only.
- [ ] Obtain owner approval before enabling public access, production deployment, merging into main, changing billing or contacting prospective beta users.

## Beta recruitment

Once the above gates are independently verified, identify 3–5 independent appraisers using public business contact information. Ask for approval of recipients and an English invitation before sending. Offer a short private walkthrough, no-cost test, and structured feedback on evidence accuracy, false flags, missed findings, ease of use, and time saved. Do not request real client reports without appropriate authorization and redaction. Do not claim GSE approval or replace professional judgment.

## Development checkpoint — 2027-01-01 (UAD upload boundary)

The single-UAD and bulk-UAD routes now reject authenticated users without an upload account before multipart parsing. The single-UAD handler owns cleanup immediately after Multer succeeds, including invalid context/signature, extraction failure, upload-capacity database failures, and analysis insert failures. Isolated real HTTP/PGlite tests verify rejection, no unexpected analysis rows or capacity mutations, removal of uploaded/extracted temporary files, and successful deterministic XML persistence. Existing PDF/Bulk Mode and billing configuration are unchanged. This does not verify production filesystem retention after process termination, real Redis scheduling, throughput, or independent vendor accuracy.
