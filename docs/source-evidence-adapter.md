# Controlled native PDF/XML source adapter

Base: PR #8 commit 8874652f029fd5fd95f7dbb1fe302eb520e1c0b4.
This follow-up fixes two concrete comparison issues and adds a deliberately
restricted real-document extraction path. It is not generic OCR or UAD certification.

## Corrected behavior

The actual PDF extraction/UAD mapping contract stores effective date in
appraiser.effectiveDate. PR #8 mistakenly bound it to salesComparison.effectiveDate;
its synthetic fixture repeated that wrong shape. v1.1 corrects the binding and
regresses a shadow-field case. Numeric binding now compares normalized quantities
instead of rejecting equivalent formatting such as 1850 vs 1,850 or $250,000.
Binding can explicitly use the PDF side for PDF finalization or XML side for
XML-driven scoring. It still never changes either source to make values agree.

## Source adapter and restricted integration

Python reads actual native-text PDF crops with pdfplumber and actual XML elements
with lxml. The reviewed profile supplies the correct PDF page/bbox, XML path,
canonical meaning and units (optional pdfUnit/xmlUnit overrides). The resulting
records retain minimal raw excerpts, normalized comparison values, SHA-256 document
IDs, supplied crop coordinates, actual XML path, parser version and profile version.
A source location is evidence of where text was read, not proof of the appraisal's
factual correctness. No OCR confidence is synthesized.

A profile has version, reviewedPair=true, pdfSha256, xmlSha256, optional namespaces,
and exactly grossLivingArea/effectiveDate/finalValue entries in fields. Each entry
has page (one-based), bbox=[x0,top,x1,bottom] in PDF points, basis matching
FIELD_MAPPING, unit and xmlPath. See validation/sourceEvidenceFixture.py for a
synthetic profile generator. That generator can also use the repository's permitted
single-unit SF1 XML fixture; those actual XML paths are derived from that fixture,
not guessed or generalized to other report types. Synthetic EVIDENCE_SAMPLE paths
in other tests are NOT UAD paths.

The pair hash binds the exact bytes to the reviewed profile. reviewedPair is a
reviewer's declaration, not an independently established case/file identity or an
application-managed human-approval history. A hash alone cannot establish that two
documents concern the same property. Never accept profiles from model JSON or an
HTTP request, and never manufacture a profile automatically from unreviewed data.

Default intake is unchanged. For controlled testing only, an operator can set
UAD_SOURCE_EVIDENCE_PROFILE to a trusted local reviewed profile. Shared UAD ingestion
then extracts both sources, binds XML evidence to the mapped scoring fields and
returns reconciliation issues. Single UAD and bulk UAD handlers pass those issues
to the existing null-score/review logic. The existing screen/print evidence panel
and CSV null-score handling are reused; no new UI design or CSV columns.
A configured profile with missing sources, altered hashes or unavailable extraction
fails closed to review. The flag is unset by default and was NOT enabled in any
production environment. A profile is byte-specific: enabling one globally for
arbitrary customer reports would put other documents into review. Do not do that.
Generic template recognition, OCR scans and production profile selection remain open.
Legacy PDF analysis requires no profile and is not changed by the new flag.

## Resource and privacy controls

Local child process only, no network/provider requests, shell interpolation or
remote schema fetching. XML DTDs/entities are not loaded; any DOCTYPE is rejected.
Only simple absolute element paths are accepted, not XPath functions or broad scans.
Native PDF extraction uses supplied in-page bounds; ambiguous/empty/multi-value
regions do not borrow a value from XML. 20 MiB PDF, 16 MiB XML, 20-page limit,
256-character excerpts, 64 KiB profile, 64 KiB subprocess output and ten-second
timeout apply. Errors exposed by the wrapper are sanitized. These are conservative
controlled-evaluation limits, NOT GSE package limits or hardened OS memory isolation.
Untrusted arbitrary PDFs still require dedicated resource isolation and a reviewed
parser/runtime posture before production activation. No document is sent off-host.

## Reproducible setup and benchmark

In an isolated test Python environment install:
`python3 -m pip install -r backend/validation/requirements-source-evidence.txt`
The pinned test tools are pdfplumber 0.11.9, lxml 6.1.1 and reportlab 4.4.9.
No npm dependency or production runtime installation was changed. Node tests for
the adapter require those local tools; absence is a setup failure, not a silent pass.

From backend run `node --test test/sourceEvidenceAdapter.test.js test/uadSourceEvidence.test.js test/fieldReconciliation.test.js`.
Run `node validation/sourceEvidenceBenchmark.mjs` for the machine-readable baseline.
The benchmark creates temporary native-text PDF/XML pairs, extracts them, compares
labeled outcomes and removes the documents. The saved receipt is
[synthetic baseline](evidence/source-evidence-synthetic-v1.json).

Measured here: six synthetic pairs, eighteen field comparisons, six passing cases.
Per-case extraction latency is recorded in the JSON. This is plumbing coverage for
equality, mismatch, missing/ambiguous text, signs and invalid dates, not representative
critical-field exact-match accuracy or table-cell/OCR accuracy. Provider calls/cost
were zero; local compute cost was not measured. No training/model fitting occurs.
The PDF fixture was rasterized with Poppler and visually inspected for row/region
alignment. No confidential or real customer PDF was used. No 99.5%/100% target is
claimed achieved; real authorized labeled reports and benchmark expansion remain.

## Rollout and remaining gates

Stack after #8; upstream order remains #4 → #5 → #6 → #7 → #8 → this PR.
No merge, deploy, live migration, subscription/price/permission or customer-data
changes were made. Preserve the existing source-review, credit, sharing and policy
controls. The PostgreSQL evidence previously supplied by the user remains scoped
to that billing commit, not a new run here. Dependency findings reported in #8
remain separate remediation work. Default Chrome/real worker, actual authorized PDF
accuracy, legacy payment reconciliation and final integration review remain launch
gates. No broad production extraction rollout is authorized or performed by this PR.

## Validation executed on this branch

- Full backend: 406 tests, 404 passed, zero failed, two skipped (real PostgreSQL
  and optional official XSD archive unavailable here). The actual-source tests
  ran; these are not substitutes for real PostgreSQL or official XSD validation.
- Focused actual-PDF adapter and UAD ZIP integration tests passed, along with
  effective-date/shadow-field and normalized binding regressions.
- Frontend: eight passed, zero failed/skipped with concurrency=1; ESLint and build
  passed. No frontend source was changed in this follow-up.
- Existing real headless-shell synthetic PDF/ZIP intake, HTTP/PGlite history,
  verified sharing/revocation, real PDF/CSV exports, null-score preservation and
  Team quota-bypass/bulk-rollback checks passed. AI/mail/worker transport mocked.
  That browser flow ran with the new flag off; opt-in source reconciliation is
  covered by the actual-document ingestion/score integration tests, not a claimed
  new browser automation of profile review or production setup.
- Fresh npm audit: backend two findings (fast-xml-parser low, qs moderate),
  frontend three moderate package findings in the minimatch/ESLint chain.
  No dependency remediation or advisory suppression is included in this PR.
- No actual provider, customer PDF, live database, migration, payment or email used.
