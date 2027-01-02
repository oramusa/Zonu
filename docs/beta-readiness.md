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

## Development checkpoint — 2027-01-01 (upload resource caps)

Local beta safety caps (not Fannie Mae/Freddie Mac/UCDP requirements): a single UAD delivery ZIP may be up to 100 MB compressed, 512 MB expanded, 100 MB per extracted entry and 25 MB for the parsed XML; at most 2,000 archive entries. An outer bulk bundle may be up to 256 MB compressed, 512 MB expanded with at most 1,000 entries, and each nested ZIP is capped at the same 100 MB compressed limit. The existing 100-UAD-package count cap also applies. Multipart accepts one supported file, and a single UAD submission allows one bounded text field for policy context. Legacy raw bulk PDF files are rejected before disk storage. Compressed or expansion resource violations return HTTP 413, or an item error for a nested package discovered after bundle intake; unsupported multipart inputs return 400. Synthetic small-limit tests exercise the exact production paths and cleanup without large memory allocations.

These are per-request/per-archive limits, not a measured host-wide concurrency budget. Before private beta, benchmark representative report sizes and simultaneous uploads on a staging worker; verify crash/timeout cleanup, actual disk and RAM headroom, queue pressure, and any aggregate request throttling. The existing Individual allowance check still precedes archive extraction; this change does not change entitlement, pricing, or refund behavior. Confirm the desired handling of invalid or oversized expanded packages with the owner before a paid launch.

## Development checkpoint — 2027-01-01 (local upload throughput)

The reproducible [local smoke benchmark](upload-throughput.md) completed
84 timed uploads plus four warm-ups, using two synthetic PDF sizes
(3 and 30 pages) and four public UAD samples, with no hosted AI calls.
The 30-page 6.67 MB fixture had median completion 5.6 seconds at one
simultaneous request and 8.3 seconds at four; max 12.5 seconds.
The harness uses an isolated in-process database and mocked Redis/BullMQ.
These results do not close real staging capacity, real vendor accuracy,
combined memory usage, or deployment acceptance gates.

## Development checkpoint — 2027-01-01 (PDF queue failure handling)

The HTTP/PGlite harness exercises three injected queue acknowledgement failures:
rejection before enqueue, acknowledgement lost after enqueue, and acknowledgement
lost after the worker already saved its result. Pending rows receive a clear,
non-scored error; a worker that later processes the job clears that error and
retains the result. An already completed or processing row is not overwritten.
Intermediate extraction failures remain pollable until the final configured
attempt; a recovered retry clears stale error metadata. The harness verifies
ownership, absence of fabricated results, and zero hosted AI calls. Upload
allowance and job retention settings are unchanged.

This tests application behavior with mocked transport, not Redis failover,
worker termination/stalled-job reconciliation, a permanently disconnected Redis
connection, or simultaneous database and queue outages. Those remain staging
release gates. An unconfirmed queue acknowledgement is not proof the job was
never accepted; users should check History before submitting it again.

The History view no longer constructs a fallback assessment for pending,
processing, or failed records. It shows a status without a score, report view,
or sharing action; a Refresh control and a fresh fetch when returning to History
allow the user to check for a recovered result. Browser checks use the built
frontend and isolated synthetic account and verify these states.

## Development checkpoint — 2027-01-01 (single PDF upload boundary)

The existing 15 MB legacy PDF limit is unchanged. The route now authenticates
and checks account membership before accepting multipart report bytes, then
revalidates the same account after parsing and before consuming allowance.
Multipart intake permits one file and at most one 64 KiB JSON `policyContext`
form field. Invalid MIME/signature, unsupported or repeated fields, malformed
multipart framing, and oversized files return actionable HTTP 400/413 responses;
missing or changed account membership returns 403. Inputs rejected at this
boundary do not create an analysis row, consume allowance, or enter the queue. This does not
change pricing, credit rules, or the worker's actual PDF parser limits.

The isolated HTTP/PGlite regression harness uses a scaled-down 64 KiB cap to
exercise oversize and near-limit cases, tests a membership revocation between
checks, verifies zero rejected-input row/allowance/queue mutation, and verifies
a valid PDF queue payload and existing allowance exhaustion behavior. Actual
Redis, concurrent host memory budgets, and production staging are separate
release gates; signature validation alone does not prove a PDF is well-formed.

Single Upload and Batch Mode display the existing PDF size limit; the server
continues to be the enforcement authority.

## Development checkpoint — 2027-01-01 (UAD ZIP and bulk access revalidation)

Single UAD uploads now recheck the same account after multipart intake and
again before creating an analysis, rejecting stale account or plan permissions.
The bulk route rechecks eligible membership after intake, before dispatch, and
before and after each nested ZIP is processed. A revoked member or a downgrade
to Individual cannot start or continue new nested analysis rows at these
checks. Previously completed reports remain intact. These are application-level
checks, not transactional cancellation of a job already being persisted.

Ambiguous XML packages are explicitly refused without claiming the first XML
was selected. ZIP and XML failure responses use fixed public messages rather
than raw database, filesystem or parser details. The bulk worker isolates item
failures and attempts cleanup even if an error-state database write fails;
remaining items can finish normally. No credit, pricing, refund, or retention
settings changed. In particular, the existing single-UAD Individual allowance
is still checked before decompression; later failures may consume that existing
allowance and require an owner decision before a paid launch.

Tests inject upload-time and extraction-time membership revocation, a bulk
plan downgrade, unsafe archive paths, malformed XML, and a nested save failure
while a sibling succeeds. They use public demo UAD packages and synthetic
accounts/SQL, not actual client reports. Real infrastructure failover,
transaction-level membership races, temporary-file cleanup after process death,
and independent vendor accuracy remain open staging and beta gates.

## Development checkpoint — 2027-01-01 (queue outage boundary)

The PDF producer now uses a separate Redis connection with a finite retry
budget, disabled offline command buffering, and a five-second command timeout.
A six-second acknowledgement deadline bounds the submission step; worker
connections retain their reconnect behavior. A producer already known to be
unavailable returns HTTP 503 before creating a report or consuming existing
allowance. A connection failure after the preflight check may still represent
an accepted job: the existing uncertain-submission History behavior applies.
No pricing, entitlement, refund, or retention configuration changed. Queue
and worker errors no longer print raw transport or processing messages.

The regression harness verifies the known-disconnected HTTP path, unmodified
account state, bounded acknowledgement and late completion/rejection. A new
opt-in [real-service smoke](../backend/validation/README.md) is provided for
fresh loopback PostgreSQL and Redis instances. Those service binaries and Docker
were initially unavailable in the cloud execution environment; see the later
real-service checkpoint below. Actual failover, worker process death, expired failed-job
retention and production-like concurrency remain separate release gates.

Local checkpoint: 368 Node backend, 159 Python parser, and 15 frontend tests
passed (542 total); frontend lint/build passed. The 42-report small-fixture
throughput rerun and two warm-ups completed with zero hosted AI calls using
mocked queue transport. The real-service smoke's opt-in guard was verified;
the isolated PostgreSQL connection was refused because no service was running.

## Development checkpoint — 2027-01-01 (real isolated infrastructure smoke)

Verified the opt-in smoke using actual PostgreSQL 17.12, Redis 8.0.2 and the
repository's BullMQ/Express code in an isolated cloud workspace. The server
and worker used exclusively synthetic PDF and repository public UAD demo
fixtures. Two concurrent PDF uploads completed and cross-account reads were
denied; successful-job Redis payloads were removed, a malformed PDF failed
after three attempts, and parser temporary files were removed.

The final run used a real ten-second Redis `CLIENT PAUSE ALL`. The API
returned HTTP 503 after **5,024 ms**, the pending acknowledgement was persisted
as an unscored error, and after Redis resumed both the earlier report and a
new upload completed. The earlier error was cleared. A single UAD and four
nested UAD packages completed with deterministic XML extraction; another
account could not access any of them, and temporary upload files were removed.
No hosted AI calls or production services were used.

This is actual local service integration, not production staging or a
durability/failover benchmark: Redis persistence was disabled and PostgreSQL
fsync was disabled for disposable test data. The test services were stopped
after the run. Worker/host termination and stalled-job recovery, persistent
Redis/database failover, age-based failed-job/source retention, deployment
capacity on production-equivalent hardware and independent ACI/TOTAL accuracy
remain open. No main merge or production deployment was performed.

## Development checkpoint — 2027-01-01 (hard worker termination and PDF input)

The original real-service hard-kill smoke recovered an active synthetic
PDF report in 62 seconds without a second allowance consumption, but the
worker's `finally` block could not run and its original PDF remained on
disk even after successful recovery. The disposable harness removed that
test artifact during teardown.

The application now streams its size-checked PDF directly to the local
Python CLI through standard input, using a bounded 15 MiB in-memory buffer.
The CLI's existing file-based and benchmark commands remain available
for authorized local testing. The worker retains its 60-second subprocess
deadline, 4 MiB output limit and no-hosted-AI behavior. No original PDF
temporary file is created by this parser path; no existing files, billing,
queue retention, or production services were modified. This does not
assert memory zeroization or eliminate Redis's active/failed job payloads.

After the change, the real disposable Redis/PostgreSQL smoke was repeated:
the same report recovered in 62 seconds after SIGKILL, with one allowance
consumption, unchanged credit balance, unscored deterministic extraction,
owner isolation and removal of the completed Redis payload. There were no
local parser source files before, immediately after, or following recovery
from termination. The Redis stall and single/bulk UAD checks also passed.
All 368 backend, 162 Python and 15 frontend tests passed (545 total);
frontend lint and production build passed. No existing source files were
purged. Persistent infrastructure failover, repeated-stall terminal
reconciliation, failed-job age-based retention, production capacity and
independent vendor accuracy still require evidence.

The post-change 30-page, 6,667,531-byte synthetic PDF throughput run
(42 timed PDF/UAD reports plus two warm-ups, mocked Redis transport and two
worker slots) completed with zero hosted AI calls and no residual parser
files. Median PDF completion was 6.93 s for one upload, 7.33 s for two
concurrent uploads and 8.73 s for four concurrent uploads; the maximum
observed completion was 13.18 s. Sampled Node process RSS peaked at
677.1 MiB versus 564.4 MiB after warm-up, including the in-memory test SQL
adapter and fixtures but excluding Python child RSS. These are synthetic
observations in the cloud test workspace, not a production capacity promise.

## Development checkpoint — 2027-01-01 (repeated worker termination)

A real two-SIGKILL test of the previous worker reproduced a discrepancy:
BullMQ recorded a terminal failed job after the second stall, bypassing
the normal PDF processor catch block, but PostgreSQL retained
`processing`. The user could therefore keep seeing Processing indefinitely.

New PDF jobs use the analysis UUID as the BullMQ job ID. On a failed event,
the worker checks the actual persisted queue state (rather than assuming
every unsuccessful attempt is terminal) and conditionally records an
unscored error. A bounded, rotating sweep checks at most 25 unfinished SQL
rows every 30 seconds, checking queue state by UUID without retrieving
original PDF payloads. It repairs missed terminal updates and does not
interpret an unknown job as failure, because UAD and unconfirmed submissions
also use the analysis table. Legacy numeric-ID jobs can be repaired from
their failure event, but not from the UUID sweep; absent Redis records and
already-expired legacy jobs still require an explicit reconciliation policy.

PDF replay no longer reopens an already committed result. Terminal error
updates cannot overwrite a completed analysis or an existing recorded error.
No billing, queue retry limits, failed-job retention age or production
configuration was changed.

The fixed real-service rerun recorded a terminal unscored PostgreSQL error
after two hard kills in 125 seconds (including both real lock/stall waits),
with one allowance consumption, unchanged credit balance, owner isolation
and no residual parser source file. Deliberately resetting that synthetic
terminal row to processing was repaired by the periodic sweep; another
completed report remained intact. Earlier concurrent PDF, Redis outage and
single/bulk UAD checks also passed. All 371 backend, 162 Python and 15
frontend tests passed (548 total); frontend lint/build and the browser
History, source evidence and authenticated PDF-export checks passed.
The browser confirms the terminal error is shown without a score or report
actions. The test services were stopped. Real persistent-storage failover,
failed-job age-based deletion and independent ACI/TOTAL accuracy are still
open beta gates.

## Development checkpoint — 2027-01-01 (failed-source retention audit)

The legacy maintenance command deleted every completed and failed Redis job
regardless of age or the associated PostgreSQL status. Its assertion that
the SQL terminal state was always committed first was disproved by the
repeated-worker-termination test. The command is now strictly read-only,
requires explicit service URLs, rejects destructive flags and reports
aggregate counts from at most 25 oldest entries per terminal state. It does
not retrieve queue payloads, file names, report JSON, or print identifiers.
An expired job with missing/nonterminal/inconsistent SQL evidence or a
legacy non-UUID ID is not classified as a terminal candidate. These counts
are advisory, not authorization to remove a job; no production purge is
implemented or executed. The queue's existing 24-hour failed-job threshold
and immediate successful-job removal are unchanged.

The real isolated Redis/PostgreSQL test artificially aged two synthetic
failed jobs beyond the 24-hour threshold. The audit distinguished the
terminal SQL record from an unresolved processing row, preserved all six
test jobs (including fresh, active, waiting and completed), and rejected
the destructive flag. With no subsequent failure, the aged job remained
present. When another job failed, BullMQ removed both expired job hashes
(including the intentionally unresolved job), preserved the fresh and
active jobs, and left PostgreSQL's saved result intact. This demonstrates
lazy eviction and a long-outage reconciliation gap, not a guaranteed
24-hour deletion deadline or a measurement of elapsed real time.

The remaining retention gate is to reliably reconcile terminal failures
when Redis expires them during a prolonged SQL outage, and to design and
test a bounded, race-safe expiration mechanism that does not rely on new
queue traffic. Until then, do not claim a guaranteed 24-hour deletion
deadline; persistent snapshots/backups and production privacy notices
also need review. All 375 backend, 162 Python and 15 frontend tests passed (552 total);
frontend lint and build passed. No customer data or live infrastructure
was touched.

## Development checkpoint — 2027-01-01 (independent failed PDF source expiry)

The native failed-job expiry path is replaced for **new jobs** with an
independent bounded source-expiry sweep. The original retention threshold
remains 24 hours after terminal failure; the successful-job policy remains
immediate removal. A worker timer examines at most 25 aged failed IDs per
pass without reading PDF data. A Redis atomic script rechecks terminal
membership, server-side time, matching completion timestamp, job type and
absence of an active lock, then replaces the entire request data with only
the analysis UUID and an expired-source marker. Terminal state is retained
so the existing SQL reconciliation can still record an unscored error
after a prolonged database outage. A manual retry of an expired source
fails immediately without reopening a saved report or parsing the source.
New failures no longer trigger native age deletion of those terminal
records. No billing, allowance, retry limit or retention threshold changed.

A dedicated real Redis/PostgreSQL fixture artificially aged terminal
synthetic jobs and disconnected its SQL client before expiry. The sweep
removed source bytes and request context from only the two eligible jobs,
preserved fresh, waiting, active, locked and unrelated jobs, and was
idempotent. A subsequent failure and a manual retry did not erase the
terminal evidence or execute the processor for the expired report. After
reconnecting SQL, actual conditional reconciliation repaired the expired
processing row without altering the saved result or classifying a missing
job as failed. These are artificial timestamps, not elapsed 24-hour tests.

This is a bounded best-effort worker sweep, not a hard wall-clock deadline
during worker/Redis outages or a very large backlog. Superseded metadata
tombstones are retained to preserve recovery evidence; their bounded,
race-safe compaction remains a separate operations task. Numeric legacy
IDs are skipped rather than risk destroying their unresolved mapping.
Old producer versions can still submit jobs with the old lazy policy;
coordinate the rollout and separately inventory historical jobs before
production activation. Redis snapshots, backups and production privacy
notices remain unverified; no live data was removed.

The real API/worker timer integration also passed: without new failure
traffic after the test's artificial aging, the normal timer stripped the
source, retained the failed state, repaired the History error and did not
consume another upload allowance. The concurrent PDF, Redis acknowledgement
stall, cross-account isolation and single/bulk UAD checks all passed.
All 378 backend, 162 Python and 15 frontend tests passed (555 total);
frontend lint and build passed.

## Development checkpoint — 2027-01-01 (bounded terminal metadata compaction)

A separate, bounded compaction pass now removes only aged standalone
PDF tombstones after a read-only SQL check confirms a complete saved
result or a consistent unscored terminal error. It never asks Redis
for an original PDF job payload, never updates/deletes a SQL analysis,
and keeps raw-source expiry independent of SQL availability. It uses a
single Redis atomic compare-and-delete with the original terminal
timestamp, source-expired marker, exact minimal tombstone, job name,
lock and standalone-job/index checks. It refuses legacy IDs, parent,
repeat, deduplication and dependency jobs and ambiguous queue membership.
List checks are capped at 1,000 members each; large backlogs defer
metadata compaction rather than perform unbounded list scans.

The narrow Redis adapter removes the verified standalone job hash,
its logs key and its failed sorted-set entry without emitting a new
queue event. AppraisalIQ History uses PostgreSQL, not that event. This
adapter assumes the installed BullMQ Redis key structure and must be
revalidated when BullMQ/Redis is upgraded. It does not attempt generic
BullMQ job removal or cleanup of historical queues.

Real isolated Redis/PostgreSQL tests showed that an SQL connection
failure left all tombstones intact; after reconnecting, only two
consistent standalone terminal records were removed. An actual BullMQ
retry placed a job in the waiting queue between SQL read and the
atomic Redis mutation; the compactor refused it. Unresolved,
dependent, unrelated, fresh, locked, waiting and active jobs survived;
the saved SQL result and terminal error remained intact. No customer
files, deployment, retention threshold, retry limits or billing changed.

Old numeric jobs and ambiguous/inconsistent metadata still require a
reviewed migration, not an indiscriminate purge. The bounded sweeps do
not guarantee a wall-clock deadline while services are down or during
large backlogs. Persistent backups, real infrastructure failover,
vendor accuracy and private staging are open release gates.

The actual API/worker timer run also passed: the aged failed synthetic
PDF was expired, the History error was restored, and Redis terminal
metadata disappeared without new failure traffic or another allowance
consumption. Concurrent PDF uploads, Redis acknowledgement interruption,
owner isolation, single/nested UAD processing and temporary file cleanup
also passed. All 381 backend, 162 Python and 15 frontend tests passed
(558 total); frontend lint and build passed.

## Development checkpoint — 2027-01-01 (durable storage restart and privacy boundary)

A new opt-in harness creates fresh PostgreSQL and Redis data directories,
uses dynamically allocated loopback ports, verifies the child service
identity, and does not accept an existing service URL. The actual API
and local Python worker operate on synthetic PDFs only, with no provider
credentials. PostgreSQL 17.12 ran with fsync, synchronous commit and full
page writes enabled; Redis 8.0.2 ran with append-only persistence and
appendfsync=always. The test uses a plain AOF (no RDB preamble) specifically
to inspect synthetic source retention.

An acknowledged pending upload and completed analysis survived an actual
Redis SIGKILL and PostgreSQL immediate shutdown while the API was stopped.
Both services restarted from their original disposable data directories;
the paused queue and pending SQL row persisted. After the API resumed,
the same report completed in about 2 seconds from storage restart to
completion, with no duplicate allowance use, zero hosted AI calls and
owner isolation. The saved analysis was unchanged.

A second run additionally interrupted an active local parser after it
consumed the PDF through stdin, killed the API/worker process group and
abruptly stopped both durable services. A fresh API recovered the same
active report in 62 seconds, with no second allowance consumption,
unchanged credit balance, owner isolation, zero hosted AI calls and no
residual parser source files. These are local process/storage restarts,
not managed Redis/PostgreSQL failover, a replica promotion, filesystem
loss or provider disaster recovery.

**Privacy release gate:** logical queue deletion does not remove source
bytes already written to persistence logs. The exact synthetic PDF
base64 remained in the disposable plain AOF after successful job hashes
were removed. A test-only AOF rewrite removed the exact bytes from the
current plain AOF files while saved SQL analyses persisted. This does
not prove secure erasure of old disk blocks, snapshots, backup copies,
compressed production AOFs or third-party infrastructure. No live
rewrite or setting change was performed.

The development landing page now distinguishes active-queue removal from
persistent/backup copies, and the draft privacy notice reflects the
24-hour failed-source threshold as eligibility rather than an absolute
deletion guarantee. The policy remains marked draft and subject to
attorney review. Other legacy provider disclosures in the draft require
review against the final enabled routes and configurations before launch.

Before accepting identifiable customer reports, verify actual Redis
persistence, snapshot and backup settings plus retention and restore
behavior, and settle a source-storage design that keeps raw PDF bytes
out of long-lived durable queue history (for example private temporary
object storage with an opaque queue reference and verified deletion).
Do not simply disable persistence: this test shows why durable pending
work matters. Do not assume that rewriting AOF alone satisfies deletion
or backup obligations. Managed staging, real ACI/TOTAL vendor accuracy
and a privacy-reviewed beta remain open.

All 381 backend, 162 Python and 16 frontend tests passed (559 total),
including the source-retention copy regression; frontend lint and build
passed.

## Development checkpoint — 2027-01-01 (reference-only source prototype)

The isolated development-only source store uses an opaque random UUID
token, a validated canonical owner-only directory (0700), owner-only
files (0600), exclusive staging and publication, file and directory
fsync, bounded 15 MiB input, PDF signature and SHA-256 integrity checks,
and explicit analysis/owner binding. It refuses the production runtime,
unexpected paths, symlinks, altered contents and widened permissions.
Explicit removal is restricted to matching binding and is idempotent
when the object is absent. A trusted service-owned directory and parent
are required; the store is not a sandbox for a hostile same-user process.

A separate disposable Redis/BullMQ fixture with plain AOF and
appendfsync=always successfully restored a reference-only waiting job
after SIGKILL. Reopened local storage supplied the identical synthetic
PDF during both a failed first attempt and a successful automatic retry;
the local parser returned the expected $305,000 and zero hosted AI
calls. The opaque token was found in AOF, while exact raw and base64 PDF
bytes were absent before and after restart/retry/completion. The fixture
confirmed the source directory was empty following explicit removal.
This is a demonstration of a safer queue payload, not a guarantee about
all transformed or compressed data, source storage backups, managed
failover or secure erasure.

The existing upload/API/worker and expiry paths are unchanged. Before
wiring in references, resolve these lifecycle requirements:

- Authoritative SQL ownership and source association before dispatch;
  never trust an owner identifier received from a client or a job alone.
- Durable source write before Redis acknowledgement; retain the source
  on uncertain enqueue acknowledgement, and reconcile orphaned staged
  objects without deleting legitimately pending or active jobs.
- Save the terminal report first and then remove the source; recovery
  must cover every crash window, including failed cleanup and completed
  SQL results whose queue state was lost.
- For failed jobs, coordinate a durable expiry claim with retries before
  unlinking data; do not erase reference metadata needed for cleanup.
  Keep the existing 24-hour eligibility threshold and ownership checks.
- Keep old inline jobs readable during transition, and verify that
  source bytes do not enter Redis for every supported new upload path.
- Choose and validate a private storage system accessible across API
  and worker nodes before enabling it in production. Local files on
  separate ephemeral containers do not provide this property. Document
  backup retention, access, deletion and capacity; do not enable or
  purchase storage without approval.

No production setting, source data, policy, billing or paid AI changed.

All 388 backend, 162 Python and 16 frontend tests passed (566 total),
including seven new private source-store tests; frontend lint and build
passed. The isolated real Redis source-reference smoke also passed.

## Development checkpoint — 2027-01-01 (reference API integration)

The single-PDF HTTP upload path and local worker now support explicit
development/test-only reference mode. The separate experimental SQL ledger
must be installed in a disposable development database and a private
canonical directory configured. Startup fails if the ledger is missing
or the source store is rejected. The default inline path is unchanged;
production mode refuses the experimental configuration.

The producer reserves an opaque token and authoritative owner association
in SQL before writing the source, marks the source ready only after
durable publication, and enqueues a distinct reference job name with no
raw PDF payload. It does not fall back to inline bytes when staging fails.
The worker verifies job/analysis identity, current SQL ownership, matching
reference and readiness before reading; a legacy inline job cannot
impersonate a reference job. SQL-backed source associations are separate
from user-visible History records. Successful processing commits the
result before unlinking the source. A bounded periodic SQL sweep repairs
missed post-commit cleanup even if the queue hash disappears, and a
completed replay does not reprocess the report.

The real isolated HTTP/API/BullMQ/PostgreSQL/Redis test with durable WAL
and plain AOF passed: waiting work recovered in about 2 seconds and an
interrupted active parser recovered in about 63 seconds after abrupt
storage and worker restart. Existing saved results and ownership stayed
intact, no additional allowance was consumed, and the exact synthetic
PDF raw/base64 bytes were absent from plain AOF while the reference was
present. All successfully completed sources were removed from the
disposable private directory. No hosted AI was called.

The SQL ledger test also confirms wrong owners/references and inline
substitution are refused, an uncertain acknowledgement retains its
source, successful SQL state permits idempotent cleanup even after a
simulated crash, and incomplete staging/deleted-report evidence remains
available. These are tests of synthetic sources, not managed staging
or identifiable appraisal data.

**Still open:** failed reference jobs are deliberately named separately
so the legacy inline-source expiry sweep cannot discard their pointer.
A dedicated retry-safe failure expiry claim and durable cleanup ledger
are required; uncertain submissions, orphaned stage files, History
deletion and disk-capacity limits also require lifecycle integration.
Do not enable this mode outside isolated development or claim the
24-hour failed-source threshold is enforced for references until verified.
Other upload paths and historic AOF/backups remain separate release
gates. No production schema, deployment, billing or paid AI changed.

All 391 backend, 162 Python and 16 frontend tests passed (569 total);
frontend lint and build passed. The original inline durable restart
fixture also passed, preserving its documented AOF retention boundary.

## Development checkpoint — 2027-01-01 (failed reference source expiry)

The experimental reference path now has a dedicated failure-expiry
lifecycle without modifying the legacy inline-source sweep. A candidate
must be an aged (24-hour eligibility threshold), completed failure in
the queue with a matching authoritative SQL owner/source association and
terminal error. Redis atomically verifies its terminal timestamp, job
name and exact source identity, absence of a lock and conflicting active
or waiting membership. It replaces the payload with an expired marker
and **retains the opaque reference** in both the job and a durable claim
index. A retry that races before the claim preserves the source; a retry
after the claim cannot reach the parser. SQL records expiry authorization
before file removal and refuses the old payload even if it is replayed.
Only after confirmed unlink and durable SQL removal evidence does Redis
replace the reference with the minimal expired tombstone and remove the
claim index. The SQL sweep can also resume previously authorized cleanup
independently of Redis. Missing-file retries sync the private directory
before recording removal.

An actual isolated PostgreSQL/Redis/BullMQ fixture passed. Fresh, active,
waiting, locked, mismatched-reference and actually retried jobs retained
their sources. A filesystem permission failure retained its claim and
pointer; an interrupted claim before SQL authorization retained the
source; a simulated lost acknowledgement after SQL+unlink retained
cleanup evidence. Restored permissions and a newly constructed sweeper
completed all pending claims, and an actual expired-source retry failed
before any parser input access. Legacy inline expiry remained unchanged.
These are controlled synthetic interruption simulations in real local
services, not proof of managed Redis disaster recovery or backup erasure.

Remaining gates: durable recovery from provider snapshot/volume loss,
incomplete upload staging, deleted History rows without a prior durable
expiry claim, unconfirmed submissions that never reach terminal queue
evidence, bounded source-store capacity and age-safe orphan reconciliation,
reference tombstone compaction, other upload paths, and production storage
selection/approval. A 24-hour eligibility threshold is not an absolute
deletion guarantee during service outages or backlogs. No production
schema, billing, deployment, paid AI or real appraisal files changed.

The actual API/worker timer also passed using the durable restart
harness: an artificially aged failed local-parser reference was removed
by the ordinary timer (not the fixture), its error remained pollable,
and a subsequent BullMQ retry was refused before source access with no
additional allowance consumption. Pending work recovered after the
disposable durable service restart; exact synthetic PDF bytes remained
absent from plain AOF. All 392 backend, 162 Python and 16 frontend tests
passed (570 total); frontend lint and build passed.

## Development checkpoint — 2027-01-01 (abandoned private staging)

The development-only reference producer now locks its SQL reservation
through filesystem publication and the ready transition. A bounded
periodic sweep claims never-ready reservations after a 24-hour
eligibility threshold, skips active row locks, persists the abandonment
authorization before changing files and marks only a matching pending
History record as interrupted. Fresh reservations and ready references
with uncertain queue acknowledgement remain protected. Sources whose
History record was deleted before readiness can still be fenced using
the retained authoritative reservation.

Both exact reserved filesystem names are atomically replaced with
empty private barriers in staging-then-publication order. Even a
producer whose SQL connection was lost with an open descriptor cannot
publish original bytes under either address after fencing. A claimed
source cannot become ready again. A widened-permission file is
preserved for retry; unknown files and mismatched published bindings
are not deleted by inference. The barriers are empty metadata, not a
secure-erasure or physical-storage reclamation guarantee.

The isolated real PostgreSQL fixture passed: an aged producer row
locked by another actual transaction was skipped; fresh and ready
sources remained readable; incomplete partial, published and absent
objects were fenced; a previously authorized claim and a permission
failure recovered; a simulated late open writer could not publish
bytes; normal producer operation succeeded. The real durable
HTTP/API/worker restart fixture also passed, including ordinary
worker-timer abandonment of an artificially aged reservation, a
pollable terminal History error, unchanged allowance, no queue job,
zero hosted AI calls and no exact synthetic raw/base64 PDF in plain
AOF. Waiting work recovered in about 3 seconds.

All 394 backend, 162 Python and 16 frontend tests passed (572 total);
frontend lint and build passed. Remaining: ready references with
uncertain submission, deleted History associations after readiness,
unassociated files and empty-barrier/ledger capacity, reference
tombstone compaction, managed storage/backup lifecycle, other upload
paths, real ACI/TOTAL benchmark and production approval. No production
schema, deployment, billing or real appraisal data changed.

## Development checkpoint — 2027-01-01 (reference tombstone compaction)

The development reference expiry finalizer now records its exact opaque
source token and Redis finalization timestamp as small metadata fields.
After a further 24-hour eligibility interval, a bounded compactor may
remove a standalone failed queue tombstone only when the exact
reference and terminal report owner match independently durable SQL
readiness, expiry authorization and confirmed source removal evidence.
The timestamps must be ordered; the report must have consistent
terminal metadata. Atomic Redis checks compare the exact finalization
markers, failed timestamp, minimal payload, absent outstanding claim,
lock, dependencies and conflicting active/waiting membership. The
legacy compactor refuses reference-specific markers. Historic reference
tombstones without the new marker and time deliberately remain; no
binding is inferred from their minimal payload.

A real disposable PostgreSQL/Redis/BullMQ fixture finalized actual
failed reference jobs and compacted only an eligible, aged matching
record. Fresh markers, historic markerless records, wrong references
or owners, missing reports/removal evidence, dependencies, a pending
expiry claim, mixed queue membership, a SQL outage, an actual
concurrent retry, and a changed marker were all preserved. The SQL
ledger and terminal History row remained. Both original inline
compaction and reference failure-expiry fixtures passed. The actual
worker timer in the durable restart harness expired a synthetic failed
reference, rejected a retry before parser access, then compacted its
artificially aged finalization while preserving History, SQL removal
evidence and allowance. A waiting report recovered in about 2 seconds;
no paid AI calls or exact source PDF bytes appeared in plain AOF.

All 395 backend, 162 Python and 16 frontend tests passed (573 total);
frontend lint and build passed. Still open: ready-but-unconfirmed queue
submissions, deletion of History after readiness, historic markerless
tombstones, ledger and empty-barrier capacity, unassociated files,
managed storage/backup lifecycle, other upload paths, real independent
ACI/TOTAL benchmark and production approval. No production schema,
deployment, billing or real appraisal data changed.

## Development checkpoint — 2027-01-01 (reference submission recovery)

A new development reference upload persists the original validated
policy/risk settings and opaque submission token alongside its source
reservation before readiness. The normalized-settings SHA-256 digest
binds the input across later acknowledgement and cleanup. A durable
compare-and-set attempt marker is recorded before any application queue
add. The API and bounded worker recovery sweep use the same marker:
after a 30-second eligibility threshold, a ready reservation with
matching report owner and eligible History state can receive its
first submission only if no attempt has been recorded. The original
stable job ID and retry options remain; no second allowance is charged.
The worker verifies source, submission token and normalized settings
digest before parsing. A temporary SQL copy of the policy/risk
context is cleared upon exact queue/worker acknowledgement or
authorized source cleanup; no original PDF bytes enter queue data.

A lost acknowledgement can be resolved by an exact matching reference
job, token, settings digest marker and actual queue membership, or
by worker verification. The Redis check reads bounded reference-job
metadata and list prefixes, never inline PDF payloads; a hash with
no queue membership is not treated as admission. The worker verifies
the actual normalized context digest, not only its marker.
Previously attempted jobs with missing/ambiguous evidence are **not**
automatically resubmitted (including the crash gap after recording
the attempt but before issuing the queue command). Historic rows
without an intent, deleted/mismatched ownership, arbitrary terminal
errors, and fresh reservations are also retained, not guessed.
This is a conservative application-level submission fence, not an
exactly-once distributed-processing guarantee.

The disposable real PostgreSQL/Redis/BullMQ fixture passed concurrent
first-attempt claims, lost acknowledgements, missing/mismatched and
orphan-hash evidence, original policy/risk settings, and conservative
retention. A worker rejected changed effective settings before
source access. The ordinary real API/worker timer recovered an aged
ready-but-never-attempted synthetic reservation and produced a local
report, left an already attempted missing job alone, and consumed
no additional allowance. The durable restart harness recovered a
waiting upload in about 3 seconds with exact source bytes absent
from plain AOF and zero hosted AI calls. The existing private stage,
failure expiry and reference compaction fixtures passed.

The transient submission metadata contains potentially sensitive
policy identifiers; clearing its live SQL column is not erasure from
WAL, backups or historical queue persistence. Remaining: bounded
operational handling of genuinely uncertain attempted submissions,
History deletion after readiness, old markerless records, ledger and
empty-barrier capacity, unassociated files, managed storage/backup
lifecycle, other upload paths, independent real ACI/TOTAL benchmark
and explicit production approval. No production schema, deployment,
billing or real appraisal data changed.

All 396 backend, 162 Python and 16 frontend regressions passed
(574 total); frontend lint/build passed. The final owner-bound
uncertain-History update was additionally verified by focused unit
and real submission fixtures.

## Development checkpoint — 2027-01-01 (read-only lifecycle audit)

A development-only command reports bounded, aggregate lifecycle evidence
without opening PDF files, returning identifiers or reading report
contents. It samples 25 ledger rows plus one lookahead, with an
owner-bound History join, and separately counts source lifecycle,
submission intent, retained context and retained references without
matching History. For eligible attempted but unconfirmed references,
the read-only bounded Redis observation distinguishes matching queue
metadata, unproven admission and unavailable observations. It does not
confirm the intent, replay jobs, remove sources or spend allowances.
This is a count-only sample, not a complete inventory or proof of actual
file presence, secure deletion, or absence of historical copies.

The real disposable PostgreSQL/Redis fixture and standalone command
both returned the same classifications: 14 synthetic references,
one legacy intent-less reservation, seven never attempted, six attempted
and unconfirmed (two matching queue metadata, four not proven, including
missing, mismatched and orphan-hash evidence), and one retained reference
without matching History. Durable SQL and queue key counts were unchanged.
Unit tests cover count-only output, bounded sampling, removal categories
and unavailable evidence. Production storage/backup policy, unresolved
references and independent real ACI/TOTAL benchmarks remain release
gates. The audit does not establish a retention period for uncertain
ready sources. No production changes or paid AI.

All 398 backend, 162 Python and 16 frontend regression tests passed
(576 total); frontend lint and build passed.

## Development checkpoint — 2027-01-01 (filesystem residue audit)

The isolated-development private lifecycle command now supports a
filesystem-only observation. It samples 25 directory entries plus a
lookahead from the canonical private directory, rejects unsafe
permissions/types, and correlates recognized names to bounded ledger
metadata without opening files, returning paths/identifiers, contacting
Redis or changing source/History records. It distinguishes empty
abandonment markers, associated and unassociated names, partial or
temporary files and nonempty residue for a removed ledger record.
Unknown names are counted without inspecting their contents. Counts
are a non-atomic sample, not a full disk census or proof of erasure.

The actual PostgreSQL and filesystem abandonment fixture and standalone
command both reported 19 synthetic names: fourteen empty abandonment
barriers, three retained ready files, one unassociated file and one
nonempty temporary residue on a removed record. Ledger rows, directory
names and both synthetic residue files were unchanged. The previous
real submission acknowledgement fixture also passed. Production
storage and backup lifecycles, uncertain-source retention, capacity,
and independent ACI/TOTAL benchmark remain open. No production changes
or paid AI.

All 400 backend, 162 Python and 16 frontend regression tests passed
(578 total); frontend lint and build passed.

## Development checkpoint — 2027-01-01 (private UAD ZIP workspaces)

Authenticated and authorized single-UAD and bulk uploads now create
one opaque, mode-0700 temporary workspace per admitted multipart
request. Multer retains its existing bounded disk-stream behavior,
but its archive is precreated exclusively with mode 0600 under that
workspace; client file names never determine disk locations. Outer
and nested extraction directories remain inside the same request
boundary, and archive extraction creates directories with mode 0700
and files with mode 0600. Nested item cleanup does not affect other
items or simultaneous uploads. The multipart failure path and all
route handler outcomes (including no file) remove only their own
workspace; no directory-wide age-based deletion was added.

Real HTTP tests on isolated local services exercise simultaneous
uploads with different bytes, explicit permissions and opaque names,
malformed, missing, unexpected and oversized input, and a deliberate
client disconnect during streaming. The actual single UAD route and
bulk PGlite harness verify archive/extraction permissions, isolated
nested files/results, and cleanup. Existing account, size limits,
policy review, allowance and no-hosted-AI behavior are unchanged.
This does not claim secure erasure or cleanup after process/host
termination. Staging disk capacity, durable crash residue handling,
privacy/backup policies, and real independent report benchmarks
remain beta release gates. No production deployment or billing change.

All 403 backend, 162 Python and 16 frontend regression tests passed
(581 total); frontend lint and build passed.

## Development checkpoint — 2027-01-01 (reserved Individual PDF admission)

The isolated development coordinator reserves capacity only after PDF
signature/size, request identity and account membership checks. It
reuses the original reservation and private source association on
same-ID retries, verifies the staged bytes and policy context, and
uses the existing durable submission claim to allow at most one
queue-add attempt. The queued payload contains a reference, not PDF
bytes. The original server risk profile survives a retry. A lost
acknowledgement may be recovered from exact queue or worker evidence;
missing or uncertain evidence cannot release a hold or cause a second
queue submission. This is not a live route.

Disposable PostgreSQL, Redis and BullMQ proved six concurrent
same-ID admissions with one enqueue, differing-content conflict,
lost acknowledgement recovery, retry after interruption before source
association, no resubmission after an attempted but missing queue job,
and refusal to enqueue mismatched source bytes. The actual local PDF
worker captured one usable result once and released image-only reports
without charging. No paid AI. An uncertain attempted admission or
incomplete stage remains held for reconciliation, rather than being
automatically charged or released.

Before activation, isolate reserved workers/recovery from legacy queue
and billing writers, verify pre-enqueue abandonment and associated
credit settlement, configure and test durable production storage and
backup/retention controls, and complete independent authorized ACI/TOTAL
benchmarks. No production routes, Stripe or deployment were changed.

## Development checkpoint — 2027-01-01 (independent ACI layout)

One user-supplied original ACI Form 1004 was examined privately against
the rendered source before comparing the local parser output. The first
pass correctly extracted the three closed-sale columns, but rejected the
additional-comparable grid: the unused final slot contained the vendor's
default checked-plus and zero totals. It also omitted the subject street
line above the Address label, resulting in a false cross-page mismatch.

The coordinate parser now recognizes only the complete anchored zero
template after confirming missing price and living area, refuses other
content in that slot, reads the separate street baseline within the
physical column, and preserves the explicit Listing transaction label.
Synthetic regressions include nonzero and otherwise populated slots,
address overlays and listings. No original report, source text, personal
information or report-specific values are included in the repository.

Re-extraction of the supplied report matched all 33 independently read
values across the subject and five comparables, including five sale/list
prices, five living areas, five signed net adjustments, five adjusted
values, five price-per-square-foot values and five transaction labels.
All 30 comparable field values retained their expected page and bounded
coordinate evidence; the subject address matched both grids. The unused
sixth slot was not emitted. This is one independent ACI case, not a broad
vendor accuracy estimate, independent holdout, or policy compliance
determination. The parser remains unscored and used zero hosted AI calls.
The development branch is not deployed and the production/beta gates
remain open.

### Private legacy WinTOTAL verification (2027-01-01)

A user-provided 22-page pre-UAD WinTOTAL Form 1004 was manually checked
against the original page images and parsed again using only local PDF
extraction. All six comparable identities and 45 selected numerical/date
values matched; both reported time adjustments and four blank time cells
were distinguished. The parser previously retained legacy descriptions
as ambiguous raw text but the comparison table displayed them as empty.
The fix preserves 36 comparable and ten repeated subject description
cells with physical page and bounding-box evidence. Acres, approximate
ages, construction materials, condition words, basement descriptions and
financing labels are display-only where normalization is unsupported.
No inferred UAD quality/condition ratings, acreage conversions, or
approximate age values enter risk scoring. Screen and print show the
same signed time adjustments; the overall score remains null. No hosted
AI calls occurred. The current Fannie Mae/UAD status rules do not certify
historical transaction status or retrospective compliance.

Verification: 166 Python, 446 backend and 19 frontend tests passed (631
total); frontend lint and build passed. The actual extracted data also
passed the adapter display and abstention checks. Private source,
screenshots, values and extracted artifacts are excluded from Git.
This single report is not a representative accuracy estimate. Remaining
gates include more independent vendor examples, remaining supplemental
description coverage (such as fireplace and prior-sale history),
historical form-specific handling, and measured staging performance,
security and retention. No production deployment or billing change.
