# Local upload throughput smoke benchmark — 2027-01-01

## Method and scope

Run from `backend` with existing Node/Python dependencies:

```sh
node --experimental-test-module-mocks validation/uploadThroughput.mjs
node --experimental-test-module-mocks validation/uploadThroughput.mjs --large
```

Node 24.24.0, cloud development computer. Real authenticated Express
multipart upload, local PDF Python subprocess, worker processor, scoring,
policy review, deterministic UAD mapping, SQL persistence and owner-checked
result retrieval are exercised. PGlite is in-process; its transaction
connections are serialized. Redis/BullMQ transports are mocked, with the
production PDF worker's concurrency setting (2) enforced by the harness.
This does not test actual Redis scheduling, durable queue behavior, network
latency, production PostgreSQL, OCR, vendor extraction accuracy or hosting
capacity. No real client reports, production endpoints or hosted AI calls.

Each run uses one warm-up per path, then three batches at each concurrency
(1, 2, 4), yielding 21 timed PDF and 21 timed UAD uploads. Four synthetic
accounts get different request identities; each saved result is verified
against its owner, and cross-account retrieval is denied. Every PDF remains
unscored with three comparable rows and zero provider calls. The harness
verifies completion, unique result IDs, the two-worker limit, and temporary
source cleanup. No remote billing is involved.

- Small PDF: 3-page synthetic Form 1004, 4,034 bytes.
- Large PDF: same fixture with 27 synthetic supporting-document pages,
  text and deterministic noise images (30 pages, 6,667,531 bytes). This
  models size/page traversal only, not real vendor layouts or OCR.
- UAD ZIPs: four committed public sample packages, 15,062–19,590 bytes.
  These are not representative photo-heavy 60 MB delivery packages.

## Measured results

All latency figures are milliseconds. Completion includes upload, mock
queue wait and parsing/persistence; batch-wall includes ownership checks.
UAD processing is synchronous, so acceptance and completion coincide.
Median and maximum are descriptive, not a reliable production percentile.

| PDF input | Simultaneous uploads | Timed reports | Median acceptance | Median completion | Max completion | Median batch wall | Median queue wait |
|---|---:|---:|---:|---:|---:|---:|---:|
| 3 pages | 1 | 3 | 27 | 443 | 600 | 469 | 1 |
| 3 pages | 2 | 6 | 67 | 438 | 691 | 465 | 6 |
| 3 pages | 4 | 12 | 40 | 672 | 941 | 877 | 192 |
| 30 pages | 1 | 3 | 149 | 5,602 | 5,794 | 5,624 | 1 |
| 30 pages | 2 | 6 | 150 | 5,309 | 5,482 | 5,423 | 4 |
| 30 pages | 4 | 12 | 296 | 8,255 | 12,483 | 10,259 | 2,359 |

| UAD sample run | Simultaneous uploads | Timed reports | Median completion | Max completion | Median batch wall |
|---|---:|---:|---:|---:|---:|
| Small PDF session | 1 | 3 | 135 | 142 | 155 |
| Small PDF session | 2 | 6 | 76 | 203 | 96 |
| Small PDF session | 4 | 12 | 257 | 452 | 354 |
| Large PDF session | 1 | 3 | 88 | 109 | 105 |
| Large PDF session | 2 | 6 | 132 | 259 | 178 |
| Large PDF session | 4 | 12 | 323 | 540 | 562 |

84 timed reports and four warm-ups completed across the two isolated runs.
Zero hosted AI calls. Sampled Node process RSS after warm-up: 582.8 to
583.8 MiB (small run), 531.1 to 650.7 MiB (large run). RSS includes the
in-process test database and API/worker; it excludes Python child processes
and any actual Redis or PostgreSQL. It must not be used as a Railway memory
sizing estimate. Memory samples are periodic, not guaranteed peaks.

## Staging acceptance remains open

Keep PDF worker concurrency at two for now. The measured large-fixture
queue delay increases at four simultaneous requests, as expected. Before
inviting beta participants: independently verify de-identified ACI/TOTAL
holdouts; use the actual isolated staging backend, PostgreSQL and Redis;
test realistic large UAD ZIPs with images, representative multi-page
legacy PDFs, failure/retry and abandoned-job retention. Measure combined
API/worker/child-process RSS, Redis payload bytes, disk/temporary file
headroom, CPU and latency at the configured host limits. Set an explicit
host budget and rollback criterion; do not infer capacity, accuracy,
or operating costs from these smoke measurements.
