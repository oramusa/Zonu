# PR #1 focused validation — October 18, 2026

Reviewed base: 482da9d8b731aa4fde40a3c089bbbaa159a5d03b.

## Corrections

- aiAnalysis.js uses auditRecordedAt for the local audit-recording time. It no longer labels retrieval time as the provider response creation time. Batch configuration remains explicitly retrieval-time, not an independently recorded request snapshot.
- policyReview.js defaults to deterministic XML provenance only for UAD ZIP paths. PDF paths without extractionAudit have unknown provenance and a source-verification notice. Existing recorded extraction metadata is preserved.

## Executed validation

- Backend: 290 tests passed, zero failed or skipped. Includes the prior 285 tests, two provenance regression tests, and three new HTTP/PGlite integration tests.
- Frontend: 3 tests passed; lint and production build passed. Dependencies came from the committed lockfiles; manifests and lockfiles were not changed.
- policyRoute.test.js exercises the actual UAD, history and print-data routers with real SQL in an isolated in-memory PGlite database and an Appendix D-1 sample XML wrapped in a synthetic ZIP. It verifies FHA context persistence, detected XML format precedence, initial case snapshot, package/schema warnings, other-user history isolation, signed print-data retrieval, wrong/missing print-token rejection, malformed-context rejection before analysis-row creation, unauthenticated upload rejection, and undetermined results for absent context.
- Commands: backend `JWT_SECRET=local-policy-audit-test-secret npm test`; frontend `npm test`, `npm run lint`, `npm run build`.

## Still unverified

The XML integration tests cover upload and print-data transport. The subsequent PDF queue harness described below covers PDF/AI enqueue-to-worker processing with mocked transports. Bulk context propagation, interactive browser behavior and rendered PDF layout remain unverified. A Chromium smoke attempt could not launch: the execution environment rejected Chrome's process-singleton socket operation with Operation not permitted. No successful browser or visual PDF verification is claimed; the attempted optional browser harness was not added to the repository.

Before merging, perform a browser check of GSE/FHA switching, single ZIP upload, history reopening and actual PDF export, including case evidence, human-review notice and score consistency. Full schema certification, a global case registry, reviewer acceptance history and per-report bulk manifests remain separately scoped work.

No production database, billing, permission, deployment configuration, merge, or live AI-provider call was used. The PR remains draft pending the outstanding checks and independent review.

## PDF queue follow-up

Added backend/test/pdfQueue.test.js and backend/validation/pdfQueueHarness.mjs. The test runs a child process with Node's experimental module-mock support. Queue/Worker transport and the provider SDK are mocked; the actual analyze route, JSON extraction/parser, worker callback, scoring, policy attachment, database SQL and authenticated poll endpoint run unchanged. PGlite stores results in memory. This validates application wiring, not live Redis scheduling, retries, provider extraction accuracy or PDF file conformance.

Verified: pending-to-done transition; FHA context and initial-case snapshot; probabilistic extraction method/model/audit timestamp; saved score/recommendation consistency; owner-only polling; rejection of malformed context before enqueue/provider work; provider failure stored as error without a completed result. Backend total after this addition: 291 passed, zero failed/skipped. Frontend source is unchanged from the previous successful tests/lint/build.
