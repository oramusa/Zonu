# Certification and PDF export verification

Validated on 2026-12-31 in an isolated cloud workspace, without hosted AI, live accounts, or production services.

- Inspection type and associated dates are extracted only from a uniquely recognized selection; missing, unsupported, or multiple marks do not establish a type. Explicit no-inspection selections do not supply a date. Legacy unambiguous dates remain preliminary. The source label and checkbox coordinates remain available for review, not proof that an inspection occurred.
- Report export requires an explicit ready marker from the rendered frontend; error pages and readiness timeouts cannot be returned as successful PDFs. Deploy matching frontend and backend versions together.
- Python: 108/108; backend Node: 321/321; frontend: 6/6. Total 435/435. Frontend lint and production build passed.
- Actual Chrome headless shell export using the production frontend build and local print-data stub: synthetic certification PDF (135,990 bytes) and previously documented public REALVALS sample (424,680 bytes). Both contain the unscored/source-review notice and zero hosted AI calls. Certification export contains the selected subject and comparable inspection types/dates, not the unselected subject date. REALVALS export contains Comp 4 and 5 and adjusted values 516000 and 568900, not a fabricated Comp 6. Denied print-data is rejected before PDF generation.
- Actual exported text was checked with pdftotext. This is not a live authenticated route or full visual page-layout certification; production deployment, real ACI/TOTAL independent vendor coverage and full risk scoring remain unverified.

To reproduce after frontend build, from backend run `node validation/localPdfExportSmoke.mjs [path/to/public-total-sample.pdf]` with installed Python test dependencies, Puppeteer-compatible Chrome and pdftotext. The optional public sample must match the REALVALS sample described in CONTINUATION_BENCHMARK.md. No source report or output PDF is committed.
