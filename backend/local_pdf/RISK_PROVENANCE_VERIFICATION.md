# Preliminary local risk findings — provenance and review states

2026-12-31, independent cloud workspace. No production credentials, hosted AI calls, source PDF commits, or main-branch changes.

- Each deterministic comparable threshold finding now records the exact checked source cells (subject/comparable identity, physical PDF page, value, raw text when available, bounds). Net and gross adjustment indicators retain the sale/net/adjusted values they relied upon; gross also retains the printed percentage. Negative bounds are rejected. Existing threshold semantics and unscored result are preserved.
- Screen and print show the same preliminary findings and source evidence, with an explicit unavailable state for older saved findings without provenance.
- Local results no longer declare an appraisal clean when no flags were returned or Fair Housing free from concerns without reviewed narrative text. Fair Housing is explicitly not assessed; no compliance conclusion. The local PDF export identifies deterministic extraction.
- Regression: 108/108 Python, 323/323 backend Node, 7/7 frontend (438 total); frontend lint and production build passed.
- Actual Chrome PDF export using the production frontend build and local print-data stub: synthetic certification (131095 bytes), public REALVALS sample (445125 bytes), denied print-data rejected. PDF text verification confirmed source-review and not-assessed notices, absence of false clean/Fair Housing clearance language, and Comp 4 condition evidence on physical page 5. Public sample produced seven preliminary comparable findings, with five comparable identities and no overall score; zero hosted AI calls.
- This does not establish independent vendor coverage, complete field extraction, validated narrative review, production readiness, or appraisal compliance. The public sample is development evidence only, not a holdout. Continue with independent ACI/TOTAL benchmark preparation and cautious risk coverage verification.
