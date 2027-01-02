# Field-mapping validation harness

> Historical hosted-AI workflow below is disabled on the local-parser branch. Do not use it for beta validation. Use the offline queue and throughput harnesses below instead.

Drop real 1004 appraisal PDFs into `fixtures/` (this folder is gitignored —
never commit real PDFs here, they contain PII).

Run:

```
cd backend
node validation/run.js
```

This runs each PDF through the same extraction (`aiAnalysis.js`) and scoring
(`scoring.js`) code paths the app uses, and writes:

- `output/<filename>.json` — full extracted + scored result, one per PDF
- `output/_summary.md` — a table of quick stats (comp count, score, flag
  counts, missing-value warnings) to triage which files need the closest
  manual review first

`output/` is also gitignored, since the extracted JSON contains the same PII
as the source PDFs.

## Review process

For each file, open the source PDF next to its matching JSON and check:

- Comp count matches what's on the form (including addenda pages)
- Sale prices, adjustments, and GLA values match
- `narrativeTexts` fields are copied verbatim, not summarized or edited
- Flags in the summary table (0 comps, missing appraised value) usually
  indicate an extraction failure — check those first

Track mismatches in whatever format works for you (a copy of `_summary.md`
with a "correct/incorrect" column works fine) — no PII from that tracking
sheet should leave this gitignored folder either.

## Offline local-PDF queue and dashboard verification (no paid AI)

Run `node --experimental-test-module-mocks validation/pdfQueueHarness.mjs`
from backend for real parser/worker/persistence route checks with synthetic
fixtures and mocked external transports. With a fresh frontend production
build, installed Puppeteer-compatible Chrome and pdftotext, append
`--browser` for login, the saved dashboard, source review and owner-checked
PDF download. See `../local_pdf/DASHBOARD_QUEUE_VERIFICATION.md` for scope
and evidence. Unlike the older AI validation harness above, this path rejects
all hosted AI calls and does not use private reports.

## Local upload throughput smoke benchmark

Run `node --experimental-test-module-mocks validation/uploadThroughput.mjs`
or append `--large` for a 30-page synthetic PDF. This uses no hosted AI,
production services or real appraisal reports. The benchmark covers
1/2/4 simultaneous uploads with a simulated two-worker limit, actual
local parse and persistence, owner isolation, and temporary-file cleanup.
See [measured results and limitations](../../docs/upload-throughput.md).

## Real Redis/PostgreSQL queue smoke (disposable local services only)

This is opt-in. Do not point it at existing development or production data.
With Docker available, create fresh loopback-only containers (no volumes):

```sh
docker run --rm -d --name appraisal-smoke-pg -p 127.0.0.1:55432:5432 \
  -e POSTGRES_DB=appraisal_smoke -e POSTGRES_USER=appraisal_smoke \
  -e POSTGRES_PASSWORD=appraisal_smoke postgres:16
docker run --rm -d --name appraisal-smoke-redis -p 127.0.0.1:56379:6379 \
  redis:7 redis-server --save '' --appendonly no
# From backend, after PostgreSQL and Redis report ready:
node validation/realQueueSmoke.mjs --disposable-local-services
# Always remove the disposable services after testing:
docker stop appraisal-smoke-pg appraisal-smoke-redis
```

Install the existing Node and local Python test dependencies first. The script
refuses a non-empty test database or Redis logical DB, uses fixed loopback
ports and test-only credentials, ignores production connection settings, and
starts the real API/worker with a clean environment. It checks synthetic
concurrent uploads, ownership, completed-job payload removal, failed retries,
parser temporary-file cleanup, a real ten-second Redis acknowledgement stall
with recovery, and single/bulk UAD XML persistence and isolation. No hosted AI
calls are expected. The script
leaves synthetic records only in the disposable containers for inspection;
stop them after the run. A passing result is not a production failover,
load-capacity, retention-after-crash, or vendor-accuracy certification.

To include a destructive **test-process-only** hard termination and recovery
check, append `--worker-crash` to the real-service command. The harness pauses
a synthetic PDF parser invocation after it consumes its input pipe, kills
only the disposable API/worker process group, starts a fresh server, and
waits up to 120 seconds for the original queued report to finish. It asserts
the same report ID, no second upload-allowance consumption, owner isolation,
zero hosted AI calls, successful Redis payload removal, and no parser source
file on disk before or after the hard kill. It does not delete or inspect
existing development or production files.

For the repeated-worker-failure boundary, use `--repeated-crash` instead of
`--worker-crash`. It hard-kills the same synthetic PDF job twice, allows the
real BullMQ stall limit to be exceeded, and verifies one terminal, unscored
PostgreSQL error without duplicate allowance use. It then simulates loss of
the terminal database update by resetting only that test row to processing,
and verifies the periodic reconciliation repairs it. This test may take
several minutes because the real default lock and stall-check intervals are
unchanged. Do not run either hard-kill mode against non-disposable services.

### Failed PDF retention audit and isolated expiry observation

The historical `src/scripts/purgeStaleQueueJobs.js` entry point is now a
read-only diagnostic, even without arguments. It accepts `--dry-run` only
and requires explicit database and Redis URLs. Use read-only service
credentials. It samples at most 25 oldest completed and failed entries
per state, returns aggregate counts only and never retrieves job payloads.
A terminal candidate is advisory; it must not be used as a delete list.

With fresh dedicated local PostgreSQL and Redis services described above,
run `node validation/realPdfRetentionSmoke.mjs --disposable-local-services`.
This harness rejects a non-empty test database or Redis logical DB; it
does not use service URLs from the environment. It verifies the audit's
non-destructive behavior, then artificially ages synthetic failed jobs
and observes real BullMQ lazy eviction when another failure occurs.
An expired unresolved SQL row deliberately demonstrates an open recovery
gap. It is not a 24-hour elapsed-time or production retention test.

### Independent failed PDF source expiry (new queue policy)

In fresh dedicated disposable services run
`node validation/realPdfSourceExpirySmoke.mjs --disposable-local-services`.
This tests the atomic source tombstone, actual failure/retry behavior and
conditional SQL recovery without a production Redis connection or source
document. The prior `realPdfRetentionSmoke.mjs` intentionally retains the
old native eviction policy as a reproducible baseline.

For actual API/worker timer integration, append `--source-expiry` to
`realQueueSmoke.mjs --disposable-local-services`. The test artificially
ages the failed synthetic report, resets only its SQL terminal update,
and waits for the regular worker timer to strip the source and repair
the report. The existing 24-hour threshold is not shortened in code.

### Bounded terminal PDF metadata compaction

Run `node validation/realPdfTombstoneCompactionSmoke.mjs --disposable-local-services`
on fresh dedicated local PostgreSQL and Redis. It uses artificially aged
synthetic jobs, missing SQL service/read evidence, a dependent job and a
real retry deliberately interleaved between SQL read and Redis mutation.
Only verified standalone source-expired terminal metadata may disappear.
The actual worker timer smoke (`--source-expiry`) now verifies eventual
compaction after the History error is repaired. The previous direct
source-expiry fixture remains a separate test of the recoverable
tombstone phase alone.

### Durable local storage restart and copy retention

The independent harness starts and stops only fresh child processes at
dynamic loopback ports with its own temporary data directories. Pass
absolute paths to the PostgreSQL binary directory/share directory and
Redis executable as `APPRAISAL_TEST_PG_BIN`, `APPRAISAL_TEST_PG_SHARE`
and `APPRAISAL_TEST_REDIS_SERVER` (and any required local library path);
it does not accept existing service URLs.

Run `node validation/realPersistentRestartSmoke.mjs --disposable-local-services`.
Append `--active-crash` to additionally kill an active local parser,
API/worker, Redis and PostgreSQL and wait for BullMQ's real stall
recovery. It uses PostgreSQL durable WAL settings and Redis plain AOF
with appendfsync=always. The synthetic AOF observation and rewrite
are confined to the temporary fixture. These results do not establish
managed failover, production retention or secure erasure.

### Reference-only private PDF source prototype

Run `NODE_ENV=test node validation/realPrivatePdfSourceSmoke.mjs --disposable-local-services`
with an absolute `APPRAISAL_TEST_REDIS_SERVER` path and any required local
library path. It starts an independent real Redis with plain AOF and
appendfsync=always, stages a synthetic PDF in a private directory, enqueues
only an opaque source token plus analysis ID, kills Redis, reopens the
source store, and verifies the restored job succeeds after a real retry
using the local parser. It checks the plain AOF for the exact synthetic
raw and base64 bytes and confirms the token is present. It removes the
source after the fixture has observed successful completion.

This is an intentionally disconnected development-only prototype, **not**
an enabled API/worker or production storage configuration. The owner
binding is a trusted fixture in this test, not a production authorization
or SQL integration. File unlinking does not prove secure erasure.

### Development API/worker reference integration

Append `--private-source` (optionally `--active-crash`) to the existing
`realPersistentRestartSmoke.mjs --disposable-local-services` command.
The harness creates its own mode-0700 directory and applies
`db/migrations/20270101_private_pdf_sources_dev.sql` only to the disposable
database. It sets `LOCAL_PDF_SOURCE_DIR` only on the child's test runtime.
Actual HTTP uploads then use a SQL-bound opaque reference instead of
original PDF bytes, and the worker checks the SQL owner before reading.
The fixture verifies no raw or base64 synthetic PDF bytes appear in the
plain AOF; a durable Redis/PostgreSQL restart preserves pending work, and
successful source cleanup follows the committed report.

Do not apply the migration or set this environment variable in production:
the implementation refuses production mode. All participating development
API/worker processes must use the same private, durable directory and schema.
Ready sources without committed success or a durable terminal-failure
claim remain retained, including uncertain submissions and deleted-report
associations. Incomplete staging reservations have a separate lifecycle.
Tests in `privatePdfQueueSource.test.js` exercise authoritative binding,
legacy compatibility, ambiguous submission and committed-result recovery
using a disposable PGlite database.

### Failed reference source expiry

Run `NODE_ENV=test node validation/realPrivatePdfFailureExpirySmoke.mjs --disposable-local-services`
on the explicitly dedicated fresh PostgreSQL and Redis test services.
The synthetic fixture exercises the real BullMQ failure state, a retry
interleaved between SQL lookup and the Redis claim, active/waiting/locked
and fresh jobs, a reference mismatch, a filesystem refusal, interruption
after the Redis claim before SQL authorization, and lost acknowledgement
after source unlink. Recreating the sweeper resumes durable claim state;
a subsequent retry of an expired source cannot access the parser input.
The legacy inline-source sweep remains independent.

For the actual API/worker timer use the persistent restart harness with
`--private-source --private-source-failure`. It runs a failing local
parser, ages only its synthetic queue record, and waits for the ordinary
timer to expire the reference. No production retention setting changes.


### Incomplete private PDF stage abandonment

After 24 hours, a never-ready reservation can be claimed independently
of Redis. The producer locks the ledger row across durable publication
and readiness. The bounded worker sweep skips locked rows, records a
durable abandonment claim, and terminalizes a matching pending History
row without charging again. A ready reference with uncertain queue
submission is never treated as an incomplete stage.

The development store replaces the two exact reserved filesystem names
with empty mode-0600 barriers, in staging-then-publication order. This
prevents pathname resurrection by a late producer even if its database
connection was lost while holding an open descriptor. Claims are
retryable after filesystem refusal; unknown files, widened permissions
or a mismatched published binding are not blindly deleted. Empty barrier
files are intentionally retained; their metadata/capacity lifecycle and
backup erasure are separate gates.

Run `NODE_ENV=test node validation/realPrivatePdfStageAbandonmentSmoke.mjs --disposable-local-services`
against dedicated empty local PostgreSQL. The fixture verifies a live
row lock, a late open writer, partially written and fully published
never-ready sources, durable claim retry, fresh/ready sources and
normal producer operation. For the actual timer append
`--private-source --private-stage-abandonment` to the disposable
persistent restart harness. No production settings or real PDFs.

### Reference-only tombstone compaction

The development reference failure finalizer now stores the exact opaque
source token and Redis finalization time as small metadata fields.
Compaction requires a further 24-hour eligibility interval after
finalization, an aged failed queue record, matching SQL source/owner,
durable and correctly ordered readiness/expiry/removal timestamps, and
a consistent terminal report. The Redis compare-and-delete checks the
exact marker, minimal payload, claim index, lock, timestamp, job type,
dependencies and conflicting queue memberships atomically. Legacy
inline compaction refuses reference markers; older reference tombstones
without the new evidence are deliberately retained. Only the queue
hash, logs and failed membership are compacted; the SQL ledger and
History remain.

Run `NODE_ENV=test node validation/realReferenceTombstoneCompactionSmoke.mjs --disposable-local-services`
on dedicated empty PostgreSQL/Redis. The fixture creates actual failed
reference jobs, runs the real expiry lifecycle, tests fresh/aged
finalization, wrong/missing reference, owner, report and removal
evidence, pending claim, dependency, mixed membership, SQL outage,
actual retry and concurrent marker change. For the ordinary worker
timer append `--private-source --private-reference-compaction` to the
disposable persistent restart harness. Both require synthetic data only.

### Reference submission intents and acknowledgement recovery

New development reference uploads reserve a submission token and the
original validated policy/risk settings alongside the source association.
The SHA-256 digest binds those settings even after the temporary SQL
context is cleared. Before any application queue add, a compare-and-set
records the sole durable attempt. The API and periodic worker sweep
share this fence. After 30 seconds, the worker may submit a ready,
never-attempted reservation with authoritative owner and eligible
History state. A lost acknowledgement is reconciled only using matching
reference/token/digest and actual queue membership (bounded list
searches), or a worker that verifies the normalized context digest
before processing. An orphan job hash is not admission evidence.
The queue retains the stable analysis ID and existing retry options; the
recovery path never consumes another allowance.

Once an attempt is recorded, missing or mismatched queue state is
**not** permission to submit again. Old rows without the new intent
are not guessed/replayed. Temporary validated context (which may
contain submission identifiers) is cleared on confirmation or
authorized source cleanup; SQL/WAL/backup retention and indefinitely
uncertain attempted submissions require further privacy review.

Run `NODE_ENV=test node validation/realPrivatePdfSubmissionSmoke.mjs --disposable-local-services`
against dedicated empty PostgreSQL/Redis. It checks concurrent first
submission, lost acknowledgement, known never-attempted recovery,
missing/mismatched/orphan queue evidence, old/fresh/deleted/terminal
records, worker binding and unchanged policy/risk inputs. For the real
API/worker timer and local parser append
`--private-source --private-submission-recovery` to
`realPersistentRestartSmoke.mjs --disposable-local-services`.

### Private PDF lifecycle metadata audit (development only)

With the dedicated synthetic fixture PostgreSQL and Redis services
already running, execute
`NODE_ENV=test node validation/auditPrivatePdfLifecycle.mjs --disposable-local-services`.
The script uses the fixed disposable local fixture endpoints; it is
not a production/admin route and does not accept external connection
settings. The auditor samples at most 25 ledger rows plus a single
lookahead, joined to current History by analysis and authoritative owner.
Output contains only aggregate classification counts, including orphaned
retained references, retained submission context, removal state, old
intent-less rows, never-attempted and attempted/unconfirmed submissions.
For eligible attempted/unconfirmed rows, it checks bounded exact queue
metadata and membership without confirming, replaying or removing jobs.
Unavailable Redis evidence is distinct from absent proof. It does not
read PDF files or return IDs, settings, report values, or file names.
The sample is ordered by ledger key, not representative of the full
population; the flags describe ledger evidence, not filesystem erasure.
No negative result authorizes a resubmission, expiry or deletion.

The existing real submission fixture also verifies this read-only
classification of synthetic matching, missing, mismatched and orphaned
queue records and unchanged SQL ledger contents.

### Private PDF filesystem residue audit (development only)

For the dedicated synthetic fixture directory, set
`LOCAL_PDF_SOURCE_DIR` to that canonical, service-owned mode-0700
directory and run
`NODE_ENV=test node validation/auditPrivatePdfLifecycle.mjs --disposable-local-services --filesystem`.
The filesystem mode opens **no Redis connection** and never opens a
source file. It reads at most 25 directory entries plus one lookahead,
uses non-following file metadata, and joins at most 25 recognized
opaque references to their ledger metadata in one bounded SQL query.
It reports aggregate counts for published, partial, and temporary
fence names, unknown/unsafe/vanished entries, unassociated names,
ledger states, intentional-looking empty abandonment barriers, and
nonempty residue on a removed ledger record. Unknown names and
unsafe object types/permissions are not interpreted as source files.
Directory identity and permissions are rechecked; use only a trusted
private parent directory in a disposable development environment.
The count of logical bytes per sampled name can double-count hard
links; it is not total storage use. This is a non-atomic, unordered
sample, not proof of file content, correct binding, secure erasure,
or authority to remove unassociated files or empty barriers.

### UAD ZIP memory smoke (synthetic, offline)

Run `NODE_ENV=test node validation/uadFileMemorySmoke.mjs --synthetic-only`
from the backend directory. This creates a disposable 64 MiB stored ZIP
with four synthetic image payloads and the existing sample XML, processes
it in fresh buffer/file-backed child processes, and removes the temporary
archive and extracted files. It checks mapping, image count and the same
delivery-package review codes. Peak RSS and elapsed time are observations,
not CI thresholds or production capacity guarantees. The HTTP routes now
use the file-backed adapter; XML parsing remains bounded by its existing
separate limit. Concurrent request-wide disk and memory budgeting is still
a separate release-readiness concern.

### Concurrent UAD capacity smoke (synthetic, offline)

Run `NODE_ENV=test node validation/uadConcurrentCapacitySmoke.mjs --synthetic-only`.
The local HTTP test uses private workspaces and a disposable PGlite database.
Two 64 MiB single ZIPs and one bulk archive containing two 32 MiB ZIPs
reach persistence together; a fifth parser work unit is refused before
multipart storage or allowance consumption. After cleanup the rejected
request can be retried successfully. Sampled RSS includes the HTTP client
and database in the same process, and sampled disk usage is logical file
size under the active private workspaces. These are observations only.

Single and bulk uploads share four process-local work units. Single requests
reserve one unit, bulk requests reserve two and process at most two nested
archives simultaneously. Saturation returns HTTP 503 with Retry-After
before accepting files. Reservations are held through cleanup, including on
multipart errors. This bounds active work, not all storage occupancy: at
the current individual archive and expansion caps the theoretical live ZIP
file bound for two simultaneous bulk requests is 3,584 MiB (excluding
filesystem overhead, failed cleanup residue, PDF sources, and unrelated
files). Production disk capacity, crash residue and multi-process admission
are separate gates; do not treat the local limit as a deployment guarantee.

### Development-only upload reservation ledger

The proposed charging policy is one credit for a usable completed analysis,
zero for a terminal failure, broken/unsupported report or unusable extraction.
Actual appraisal findings do not make a usable analysis free. A retry of the
same logical submission must not debit a second time.

Run `node --test test/uploadReservationDev.test.js` from backend for the
isolated PGlite regression. For true SQL row-lock concurrency, use
`node validation/realUploadReservationSmoke.mjs --disposable-local-services`
with the explicit PostgreSQL binary/share paths documented above. The harness
creates its own database directory, never accepts an existing database URL.

The standalone ledger and development-only migration are **not wired into
HTTP endpoints or the worker**. Reservations hold capacity without debiting
the customer; settlement updates the result and balance in one transaction.
A repeated request ID or settlement replays the original ledger state.
Cross-cycle included reservations never consume the new cycle's allowance.
An ambiguous queue acknowledgement, missing job or retryable exception is
not terminal proof and must not release a hold. The development-only
database trigger fences old result/error/delete writers for reservation-backed
reports, including raw SQL repair scripts. Pending legacy terminal writes
are rejected, completed results cannot be rewritten by late jobs, and
settled reports may still be deleted without erasing the ledger. The trusted
settlement updates the ledger first, then the report, inside one transaction
with the account debit. An integration adapter must route proven terminal
events to settlement and handle uncertain acknowledgements without attempting
a legacy error write. Existing reports without a reservation are unchanged.

Activation blockers:
- Integrate the server-validated request-bound HMAC and stable request ID
  into authenticated endpoints; expose a clear retry/status flow.
- Migrate every active capacity consumer and all result/failure writers;
  existing route calls still debit at submission. Keep bulk/team product
  entitlements unchanged unless explicitly approved.
- Define conservative usable-result classification for both preliminary
  local PDF output (unscored does not necessarily mean unusable) and UAD
  output; protect incomplete/unsupported results from charges.
- Reconcile proven terminal queue outcomes and abandoned staging; preserve
  holds while acknowledgement or outcome is uncertain. Prevent outdated
  workers and deleted pending reports from creating contradictory states.
- Review Stripe renewal/idempotency and cross-cycle concurrency, privacy
  retention, existing balances, migration/rollback, reports and client UI.
  Verify actual integration and failure/restart paths before beta. No live
  migration or real balance mutation is authorized by this prototype.

#### Development-only usability classification
`uploadResultUsability.js` defines a conservative, versioned no-charge default.
For the preliminary legacy local PDF review it requires one physically
identified subject first page, grounded GLA/value consensus, at least three
contiguously identified comparable rows with sale amount, net adjustment,
adjusted amount and GLA, and no unresolved extraction warnings (supported
arithmetic discrepancies and partial coordinate grids are not by themselves
disqualifying). Three rows is a product coverage floor, not a declaration
of three closed sales or investor compliance. Missing source or unsupported
extraction is free; unscored but sufficiently grounded output may be useful.
For UAD XML, require one subject and valuation service, reported comparable
ordinals matching displayed identities, known transaction status and
unambiguous current amount (list amount for active/pending). Existing
schema/package findings and risk scores do not determine eligibility.
All six public Appendix D-1 XML examples now meet the preliminary floor.
The mapper resolves the most recent sale using a unique unlabeled current
record, valid dates, strict chronology, Sale transfer type and SettledSale
status; prior-history labels vary by sample. This conservative supported
shape follows the source roles in Appendix G-1 data points 1800.0342,
1800.0272, 1800.0273 and 0800.0038. Unsupported or ambiguous role/date
combinations remain no-charge, and listing history never becomes a closed
transaction. Explicit contiguous ordinals determine display order, preserving
the original XML property path and selected sale history path. MH1's reverse
property order is covered. This verifies sample mapping, not general schema
coverage or appraisal compliance. Independent vendor validation remains open.
Synthetic PDF regression includes a one-cent actual arithmetic difference,
OCR-needed page, incomplete grid, and contradictory source. The result
classifier remains disconnected from live charging; do not activate it
without route and worker integration, complete validation and user-facing
notices.

The local PDF result also exposes a versioned source-coverage summary:
six subject identity/value fields and five slots for each expected/observed
comparable (minimum three), with unavailable fields named separately. Additional
first-page fields are counted only among parser-returned evidence records;
missing, ambiguous and ungrounded values are not counted as source-supported.
These counts are not the percentage of a PDF read, nor do they establish
appraisal compliance or dictate a charge. Report-level extraction warnings can
block eligibility even when all measured core fields are source-supported.
The review panel shows these scoped counts and missing field names in English
on screen and in print; no actual billing status is inferred.

The disposable reservation schema now requires an intent HMAC. The development
entry point accepts actual validated bytes, the normalized user-selected
policy context, report filename, ingestion path, account/user IDs and a
version-4 request UUID; the server supplies a separate stable 32-byte-or-longer
secret. A changed intent yields an explicit conflict; the original request
replays its pending/error/done/deleted status without reserving again. Only a
request-scoped keyed digest is retained, not a standalone file hash or source
content; the digest is not returned to callers. Key rotation, retention and
old prototype schema migration are activation blockers. Use fresh disposable
databases for the revised development migration; never recreate live tables.
A corrected lazy cycle rollover stores the future reset date once, preventing
repeated usage resets. Single PDF/UAD route integration and file-stream
handling remain pending; bulk/team entitlements are unchanged.

The settlement prototype now takes only a trusted completed-result event or a
confirmed terminal-failure event. It does not accept a caller-provided
usable/unusable outcome or ingestion path. The locked reservation records
the ingestion path, and the server classifier derives and persists the
settlement outcome, reason and version atomically with the result and debit
(or release). A replay returns the original persisted decision. A completed
unusable result remains available for review without consuming capacity.
The disposable tests use public UAD examples and actual deterministic local
PDF parser output, including an unreadable scan and a genuine one-cent
reported arithmetic discrepancy. This still does not activate live routes,
workers, or a production migration.

#### Reserved private PDF worker (development only)

The private-reference worker adapter verifies the exact staged PDF bytes,
original report identity and normalized user-selected policy context against
the reservation's server-keyed HMAC before the actual local parser runs.
It requires a trusted source resolver, reference-only job and durable source
association; it does not accept inline PDF bytes or caller-supplied results.
The path-bound writer atomically commits the parser result and classifier
decision, then attempts source cleanup only for a confirmed completed report.
An unreadable scan or insufficient core evidence releases the reservation,
while a transient read/parser/SQL failure preserves the hold and source.
Retries observe the original terminal state without parsing or debiting again.

Run `node --test test/reservedPrivatePdfWorkerDev.test.js` with `NODE_ENV=test`
and the usual isolated test configuration. This uses actual generated PDF
fixtures, the private filesystem store and PGlite; the SQL source resolver is
substituted by trusted test adapters. For real PostgreSQL and the actual
source resolver, staging, submission claim, local parser and cleanup adapters,
run `node validation/realReservedPrivatePdfSmoke.mjs --disposable-local-services`
with the disposable PostgreSQL binary/share/library environment used by
`realUploadReservationSmoke.mjs`. The smoke test provisions its own database
and source directory, and exercises four concurrent completions, one debit,
OCR release, source removal, and byte/context/token mismatch protection.
The job references are synthetic, not a running BullMQ worker. No production
queue, schema, credits or Stripe configuration is changed.

Before mounting this path, reconcile terminal queue events and abandoned
private staging against the reservation ledger, validate reserve/stage/queue
handoff and client request-ID reuse, then run actual queue crash/restart and
concurrent legacy-writer isolation tests. All capacity writers and plan
changes must respect active holds; privacy and real vendor acceptance remain
release gates.

#### Reserved private PDF terminal failure (development only)

The isolated terminal reconciler selects only pending/processing reservations
that match a ready, owner-bound private source and its original submission
identity. It atomically verifies BullMQ's persisted failed membership,
finished timestamp, absence of lock and contradictory queue state, and exact
source reference/token/digest. Only then does it fence the job by replacing
the reference payload with a minimal terminal marker. Manual retry of that
payload cannot enter the local parser. The atomic settlement transaction
releases the hold and saves the error; a failed transaction can be retried
from the exact fenced job. The source is retained for the existing failed
source retention lifecycle, not unlinked as part of billing settlement.
A missing job, delayed job, mismatching token or Redis/SQL interruption
cannot by itself prove failure. A rotating 25-item scan recovers missed
events. No live failure hooks or queue configuration are changed.

The optional `APPRAISAL_TEST_REDIS_SERVER` absolute executable path enables
actual disposable Redis/BullMQ in `realReservedPrivatePdfSmoke.mjs`. It
exercises real failed membership, missing/delayed jobs, wrong token,
contradictory membership and live lock, SQL rollback after fencing, manual
retry, duplicate settlement and a recovery sweep. No release is inferred
from elapsed time or unknown state. Integrating the pre-enqueue reservation,
stage and queue handoff, including provable abandonment and restart tests,
remains an activation gate. An absent fence after Redis data loss deliberately
remains unresolved rather than assuming a failed upload.
