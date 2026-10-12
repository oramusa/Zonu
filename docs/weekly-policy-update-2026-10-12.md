# AppraisalIQ weekly policy implementation — October 12, 2026

Base: current GitHub main `27b3281685409157a3cb7108aee273237e851c04`. This updates existing draft PR #1 and preserves the intervening auth-cookie, sharing-security, export, lint, dependency, and ZIP-expansion safeguards. Other development branches, including PDF-extraction work, are not merged or overwritten.

## Verified developments and date corrections

- [HUD FHA INFO 2026-23](https://www.hud.gov/hud-partners/single-family-fha-info), October 1: FHA-approved Title II forward and HECM mortgagees can optionally submit UAD 3.6 through EAD while continuing UAD 2.6. Each FHA case must retain its initial UAD standard. A mandatory adoption date has not been announced in this profile. This is an active format policy, separate from proposed MPR modernization.
- [Fannie Mae Appraiser Update](https://singlefamily.fanniemae.com/originating-underwriting/appraisers/appraiser-update): four separate HBU tests; as-improved/as-proposed scope; subject/comparable HBU reporting; illegal-ADU comparable requirements; primarily residential/subordinate mixed-use limitations. The associated policy update dates to September 2, 2026; the weekly brief describes guidance/clarification, not a newly effective mandate this week.
- [Appraisal Foundation USPAP resources](https://appraisalfoundation.org/pages/uspap/): AO-41 was adopted April 23, 2026. Fannie Mae identifies its GenAI resources as informational, not new AI requirements. Existing confidentiality/professional responsibilities still matter; this change does not certify provider-contract compliance.

## Confirmed implementation

| Area | Previous draft | Current addition | Limits |
|---|---|---|---|
| FHA routing | Only GSE transition evaluator | Explicit FHA EAD profile; old `loanProgram=FHA/HECM` cannot silently fall into GSE dates | Conflicting FHA/GSE context is undetermined |
| FHA context | No FHA case fields | Current/original FHA case, Title II/HECM selection, original report format, initial/current EAD dates | User-supplied context; not verified against EAD |
| Case continuity | GSE document-ID continuity only | Same FHA case format changes flagged in either direction; initial declaration saved alongside result | Not a global database-enforced FHA-case registry |
| FHA mandate | No distinct profile | Server-owned `FHA_PROFILE.mandatoryAdoptionDate=null` and source field | Future date requires final authoritative policy and independently verified revision rules; never inferred from GSE dates |
| HBU four tests | Parsed, negative tests vs positive final conclusion checked | Also flag four positive answers vs negative final conclusion | No score changes; no Fannie-specific HBU profile applied to FHA |
| HBU comparable/illegal ADU | Missing mapped evidence | Document precise blockers; no guessed fields or forced numerical failure | Not implemented pending authoritative mapping evidence |
| UI and PDF | UCDP-only context/results panel | FHA EAD labels, case fields, Title II/HECM, no Seller-exception controls in FHA profile; PDF includes case review evidence | Case numbers stay inside existing authenticated results/sharing flows |
| AI governance | Model/prompt/rule provenance and human-review notice | Retained and distinguished from professional guidance | No new acceptance workflow, value opinion, retention promises, or training-use certification |

FHA metadata is stored through existing `result_json`. Optional single-upload `policyContext` now supports `programProfile`, `fhaLoanProgram`, `fhaCaseNumber`, and `originalFhaCaseNumber`, alongside the earlier format/date fields. For a declared first submission, the saved review context records original case, initial format, and date. Subsequent submissions require initial format and matching case evidence. Changing a GSE document identifier cannot bypass an FHA same-case mismatch.

Unknown initial format/case/program remains undetermined. Dates before FHA broad production require separately verified beta/historical context for UAD 3.6. For current optional-period evaluation, neither GSE retirement dates nor CU/LCA sentinel scores apply to FHA. The result is format decision support, not an EAD submission or certification of FHA property eligibility. No proposals are activated and no risk weights or thresholds change.

The profile date is configurable in server-owned versioned code, not through uploaded context. A hypothetical future mandate cannot automatically enforce invented pipeline/revision exceptions: the evaluator requests review until final policy is implemented. Batch and outer-bulk uploads still lack per-report context manifests; missing FHA/GSE context is not treated as compliance.

## HBU implementation blockers

Available Appendix D-1 sample XMLs establish `SITE/HIGHEST_AND_BEST_USE` booleans and HBU-category commentary, but do not establish a reliable subject/comparable HBU-use classification or illegal-ADU legality-and-use matching model. `AccessoryDwellingUnitIndicator`/counts alone do not prove illegality or matching illegal use.

Before implementing comparable-HBU or two-matching-illegal-ADU checks, add authoritative Appendix A-1 delivery specification, Appendix F-1 Chapter 16/HBU and ADU reporting definitions, relevant Appendix B-1 mappings, applicable GSE policy supplement, and populated subject/comparable examples. These rules must be scoped to the applicable investor and report standard. Do not substitute identical HBU yes/no indicators for identical HBU, or presume any two comps with an ADU satisfy illegal-ADU use requirements.

Fannie mixed-use eligibility is not universally one-to-four units: additional one-unit, principal-residence, owner/operator, and marketability criteria apply. Current code neither declares such eligibility nor interprets narrative text as a definitive commercial/agricultural classification. FHA technical delivery conformance additionally needs the [EAD implementation toolbox](https://www.hud.gov/hud-partners/electronic-appraisal-delivery) and genuine authorized test packages; generic GSE samples do not establish FHA delivery conformity.

## Validation

Verification: **285 backend tests passed, 0 failed/skipped; 3 frontend tests passed; full frontend lint and production build passed.** This includes the 234 main-branch tests, 35 earlier draft-policy tests, and 16 new FHA/HBU tests. Existing tests and October 5 regressions are retained. New tests cover optional-period start, Title II/HECM, legacy acceptance across GSE boundary dates, both same-case format-mixing directions, missing/mismatched case history, conflicting GSE/FHA context, pre-production dates, persisted first-submission snapshot, invalid/future mandate configuration, correct audit policy version, and unchanged proprietary scoring. A frontend regression verifies FHA-specific controls and EAD labeling; an HBU test covers the reverse consistency contradiction.

Commands: `JWT_SECRET=local-policy-audit-test-secret npm test` in backend; `npm test`, `npm run lint`, and `npm run build` in frontend. No live customer reports, chargeable AI requests, outgoing emails, or production services are used by this implementation verification.

## Changed files

This revision adds `backend/src/fhaSubmissionPolicy.js`, `backend/test/fhaSubmissionPolicy.test.js`, and this document; updates `submissionPolicy.js`, `policyReview.js`, their tests, `frontend/src/PolicyReview.jsx`, its tests, and the historical audit pointer. The combined draft also retains the earlier safe policy changes in ingestion, mapping, scoring-evidence metadata, AI provenance, processing paths, App.jsx, ReportPrint.jsx, and the frontend test script.

Main's newer `zipExtract.js`, auth, migrations, package dependencies, and security tests remain intact. The earlier draft's weaker ZIP replacement is superseded by main's stronger implementation.

## Database, approvals, and deployment

No new database migration, existing-row update, production security change, pricing/permissions change, merge to main, or deployment. New case metadata uses existing result storage and access controls. No documentation is made public; work remains in the private repository.

A persistent global FHA-case registry, audit/reviewer-acceptance workflow, retention commitments, provider training-use promises, or legal compliance certification need a separate design and appropriate business/legal review. The UI performs advisory case-continuity checks on supplied history rather than claiming independent or global enforcement.

## Next priorities

1. Review the updated draft and verify FHA single-upload/print flows in staging with synthetic or properly authorized packages; independently verify case history.
2. Obtain the authoritative HBU/ADU and FHA delivery specifications and representative examples, then implement investor-specific comparable matching with evidence.
3. Design per-report bulk context and durable appraiser review/correction history, with verified confidentiality/provider-retention terms before launch.
