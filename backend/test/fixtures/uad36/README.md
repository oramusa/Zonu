# UAD 3.6 reference fixtures

- `SF1_Appraisal_v1.4.xml` — Fannie Mae/Freddie Mac's official public sample
  UAD 3.6 appraisal XML (from Appendix D-1: URAR Sample Use Cases and XML
  Files). Synthetic/example data for implementers, not real customer data —
  safe to commit, unlike `backend/validation/fixtures/` (which holds real
  customer PDFs and is gitignored for that reason).
- `Condo1_Appraisal_v1.4.xml`, `Coop1_Appraisal_v1.4.xml`,
  `MH1_Appraisal_v1.4.xml` — the same Appendix D-1 sample set's condo,
  co-op, and manufactured-home scenarios. Added 2026-07-13 while
  investigating property-type-specific gaps (Condo1 has a real mapping bug —
  see `uadMapping.js`'s `getService` comment; Coop1/MH1 map correctly).
- `MH2_Appraisal_v1.4.xml` — a second manufactured-home scenario, added
  2026-07-14 investigating Manufactured Home/Cost Approach/Site Influence
  capture (see `extractManufacturedHome`/`extractCostApproach`/
  `extractSiteInfluences` in `uadMapping.js`).
- `2to4unit_Appraisal_v1.4.xml` — the 2- to 4-unit (multi-dwelling-unit)
  scenario, added 2026-07-14. A real duplex — surfaced a genuine
  IMPROVEMENTS.IMPROVEMENT-as-array structural difference (one entry per
  dwelling unit, not the singular object every other sample has) — see
  `dwellingImprovements`'s block comment in `uadMapping.js` for the full
  decision (Option A: property-level PROPERTY_DETAIL aggregates for GLA/
  condition/quality, summed bedroom/bathroom counts across units).
- `bulk_uad_subzips.zip` — a "ZIP of UAD 3.6 ZIPs" built from the four XML
  files above (each re-zipped alone, matching a real UAD delivery ZIP's
  shape minus the PDF/images, which aren't needed for mapping). Used by
  `backend/test/bulkUadSubZips.test.js` and for manual Bulk Upload UI
  verification of the "ZIP containing multiple UAD 3.6 ZIPs" feature.
- `cross_reference_guide.csv` — the "Cross Ref Guide (Clean) 1.4" sheet from
  Appendix G-1 (Redesign to Legacy UAD Cross Reference Guide), converted from
  the original `.xlsx` for easier grep/parsing. Ground truth for MISMO
  xPaths, parent containers, data point names, and legacy 1004 field mapping.

Used by `backend/src/uadMapping.js` and its tests
(`backend/test/uadMapping.test.js`) to verify XML→internal-schema field
mapping against real xPaths rather than guessed ones.

Source: https://singlefamily.fanniemae.com/delivering/uniform-mortgage-data-program/uniform-appraisal-dataset

## Condo1 reported comparable status review
Appendix D-1 Condo1 explicitly reports ordinals 1–4: three SettledSale
entries ($778,000, $794,000, $765,000 transaction amounts) and one Active
listing ($769,000 final list price, $20,000 net adjustment, $789,000 adjusted
amount). The active listing has no current sale price. The additional
analyzed-but-not-used properties are not comparison-grid entries.
The official [combined scenario PDF](https://sf.freddiemac.com/docs/pdf/uad-sample-scenarios-combined.pdf#page=75)
shows the same listing distinction. The review uses explicit XML fields
and reports only the observed count, not independent settlement, appraisal
eligibility, PDF/XML agreement, or full compliance.
Policy reference: [December 9, 2026 UAD 3.6 Supplement, SB4-1.3-08](https://singlefamily.fanniemae.com/media/42571/display#page=109).
