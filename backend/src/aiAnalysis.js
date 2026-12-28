/* ============================================================================
 * backend/src/aiAnalysis.js
 *
 * ARCHITECTURE NOTE — Fair Housing detection:
 * The AI model's role is EXTRACTION ONLY. It extracts structured data and
 * raw narrative text verbatim from the form. All Fair Housing analysis
 * (term detection, categorization, risk scoring) is performed downstream
 * by the deterministic rule engine in scoring.js.
 *
 * This separation is intentional and critical for auditability:
 *   - AI models are probabilistic — the same document can produce different
 *     Fair Housing findings on different runs, which is unacceptable for a
 *     compliance-critical use case.
 *   - The scoring.js rule engine uses a fixed, versioned term list with
 *     named regulatory sources (HUD, CFPB, Fannie Mae), so results are
 *     reproducible and defensible.
 *   - DO NOT add Fair Housing judgment back to this prompt. If the term
 *     list needs expanding, update FAIR_HOUSING_TERMS in scoring.js.
 * ============================================================================ */

import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { reviewPdfExtraction } from './pdfExtractionValidation.js';
import { createHash } from 'node:crypto';

// Explicit timeout + retry count — without these, the SDK's defaults (up to
// ~10min timeout, with its own internal retry/backoff) let a single flaky
// request silently tie up a queue worker slot for a long time. A 3min
// timeout with 2 retries fails fast enough that the OUTER queue-level retry
// (see queue.js's analysisQueue attempts/backoff) can take over instead.
const anthropic = new Anthropic({ apiKey: config.anthropicApiKey, timeout: 3 * 60 * 1000, maxRetries: 2 });

export const SYSTEM_PROMPT = `You are an expert mortgage underwriter and appraisal review specialist. When given a Fannie Mae Form 1004 appraisal, analyze it thoroughly and return ONLY a JSON object (no markdown, no backticks) with this exact structure:

{
  "subject": { "address": "", "city": "", "state": "", "zip": "", "county": "", "legalDescription": "", "assessorParcel": "", "taxYear": "", "taxes": "", "propertyRights": "", "assignmentType": "", "lender": "", "borrower": "" },
  "marketConditions": { "neighborhoodName": "", "builtUp": "", "growth": "", "propertyValues": "", "demandSupply": "", "marketingTime": "", "priceRangeLow": "", "priceRangeHigh": "", "predominantPrice": "" },
  "siteAndImprovements": { "lotSize": "", "zoning": "", "utilities": "", "yearBuilt": "", "actualAge": "", "effectiveAge": "", "grossLivingArea": "", "bedrooms": "", "bathrooms": "", "condition": "", "quality": "", "basement": "", "garage": "", "roomCountTotal": "", "roomsBelowGrade": "", "functionalUtility": "", "heatingCooling": "", "energyEfficientItems": "", "porchPatioDeck": "", "fireplace": "", "otherFeatures": "" },
  "salesComparison": {
    "appraisedValue": "",
    "subjectSalePrice": "", "subjectPricePerSqft": "", "subjectHeatingCooling": "", "subjectGarageCarport": "", "subjectOtherFeatures": "",
    "subjectLocation": "", "subjectView": "", "subjectDesignStyle": "", "subjectDataSourceValue": "", "subjectBasementFinished": "", "subjectEffectiveDateSource": "", "subjectEnergyEfficientItems": "",
    "comps": [ { "compNumber": 1, "page": "", "address": "", "proximity": "", "salePrice": "", "grossLivingArea": "", "actualAge": "", "dataSource": "", "verificationSource": "", "saleOrFinancingConcessions": "", "dateOfSale": "", "timeAdjustment": "", "location": "", "leasehold": "", "feeSimple": "", "site": "", "view": "", "designStyle": "", "qualityOfConstruction": "", "condition": "", "roomCountTotal": "", "aboveGradeBedrooms": "", "aboveGradeBaths": "", "basementFinished": "", "roomsBelowGrade": "", "functionalUtility": "", "heatingCooling": "", "energyEfficientItems": "", "garageCarport": "", "porchPatioDeck": "", "fireplace": "", "otherFeatures": "", "pricePerSqft": "", "netAdjustment": "", "netAdjustmentPct": "", "grossAdjustmentPct": "", "adjustedValue": "", "dataSourceValue": "", "effectiveDateSource": "" } ],
    "netAdjustmentRange": "", "grossAdjustmentRange": ""
  },
  "appraiser": { "name": "", "license": "", "company": "", "effectiveDate": "", "supervisoryAppraiser": "" },
  "flags": [{ "severity": "high|medium|low", "category": "", "message": "" }],
  "narrativeTexts": {
    "neighborhoodDescription": "",
    "marketConditionsCommentary": "",
    "improvementsComments": "",
    "reconciliationComments": "",
    "additionalComments": "",
    "otherNarrativeSections": [{ "sectionTitle": "", "text": "" }]
  },
  "biasAnalysis": { "riskLevel": "none", "findings": [], "summary": "Fair Housing analysis is performed by the deterministic scoring engine. See flags array for results." },
  "qualityScore": 0,
  "qualitySummary": "",
  "recommendation": "review"
}

EXTRACTION RULES:

0. DESCRIPTION / ADJUSTMENT COLUMN BOUNDARIES — CRITICAL: Each comparable has a DESCRIPTION column and a separate (+/-) dollar ADJUSTMENT column. Property characteristics (especially roomsBelowGrade, basementFinished, actualAge, room counts, condition and features) come ONLY from DESCRIPTION cells, never from the adjacent adjustment amount. A printed 0 adjustment does NOT mean zero rooms, no basement, age zero or an absent feature. If a description cell is blank, return an empty string even when its adjustment cell contains 0. For Rooms Below Grade, copy the description verbatim (such as a packed room code or an explicit None); do not synthesize a zero or infer room counts from basement area/finish. Preserve a genuinely printed numeric description verbatim; bare numeric room descriptions require source review and will not receive a score automatically. Recheck these column boundaries on additional-comparable pages as well as the main grid. Never move an adjustment into a description to fill a blank.

0a. SUBJECT GRID AND IMPROVEMENTS ARE INDEPENDENT SOURCES: Copy salesComparison.subjectSalePrice and subjectPricePerSqft independently from the SUBJECT Sale Price and Sale Price/Gross Liv. Area cells. These are not the appraisedValue from Reconciliation. Never replace a contract/grid price with the appraised value or compute the printed rate. Blank subject price/rate cells stay empty, including refinance forms. Copy subjectHeatingCooling, subjectGarageCarport and subjectOtherFeatures verbatim from the SUBJECT Heating/Cooling, Garage/Carport and Other grid rows, preserving packed codes. Keep siteAndImprovements.heatingCooling, garage and otherFeatures independently extracted from Improvements. Never overwrite either source to make them agree. In particular, an appliance checkbox such as Fan Hood is not the grid Other row. If the grid and Improvements disagree (including central air versus No Air), preserve both readings for source review; never silently resolve the conflict or borrow a comp's value.

1. COMPARABLE SALES: Extract ALL populated comparable sales/listings found anywhere in the document (page 1, page 2, addenda). Do NOT stop at 3 comps. Omit unused blank form columns: a printed comparable number, page number, zero price/sq ft or zero adjustment total alone does not identify a property. Preserve original comp numbers. Keep partially populated property columns even when required values are unreadable; never drop a real comparable to pass validation.

2. SUBJECT PROPERTY: Extract these fields from the Improvements section: roomCountTotal (total room count, e.g. "6", NOT a bed/bath combo), roomsBelowGrade, functionalUtility, heatingCooling, energyEfficientItems, porchPatioDeck, fireplace, otherFeatures.
   - actualAge and effectiveAge: read from the Improvements section (e.g. "Actual Age" and "Effective Age" fields). These are almost always present on a 1004 — if you cannot find them, double-check before leaving them blank.

2c. SUBJECT GRID REFERENCES: Copy subjectLocation, subjectBasementFinished and subjectEffectiveDateSource verbatim from the Sales Comparison SUBJECT column Location, Basement & Finished and Effective Date of Data Source(s) rows. Never substitute the neighborhood name for the Location code or the appraisal effective date for a data-source date. Preserve the subject basement packed code separately from the Improvements narrative. Leave absent reference fields empty.
   - Also copy subjectView and subjectDesignStyle from the SUBJECT View and Design (Style) cells. Copy subjectDataSourceValue from the lower prior-sale/transfer history table Data Source(s) row, and subjectEffectiveDateSource from the date row immediately beneath it. Read these on all comparison/additional-comparable pages. Keep each comp's lower-table source in dataSourceValue; do not confuse it with the upper sales/listing dataSource. Never fill missing subject cells from a comparable.
   - Bathrooms use full.half count notation: "1.1" means 1 full and 1 half bathroom, not 1.1 decimal bathrooms. Preserve the source notation for subject bathrooms and comp aboveGradeBaths.
   - pricePerSqft is a currency rate. Return its printed numeric value without an area-only suffix; never recompute it to make validation pass.

2a. SITE / GROSS LIVING AREA — CRITICAL ROW SEPARATION:
   - site is ONLY the Site (land/lot area) row. grossLivingArea is ONLY the Gross Living Area row beneath Above Grade room counts. Never copy Site into GLA. Follow the same comparable column vertically; do not shift columns.
   - Subject GLA comes from the Improvements above-grade finished-area line; cross-check its Sales Comparison subject column.
   - pricePerSqft MUST be copied independently from the printed Sale Price/Gross Liv. Area row, not computed from your extracted GLA. Preserve printed sale price and rate for arithmetic validation in code.
   - Re-read each comparable's Sale Price, Site, Gross Living Area and Sale Price/Gross Liv. Area rows before returning. Leave unreadable values empty; do not guess, infer GLA from the land area, or invent a price/sq ft that makes the numbers agree.

2b. ENERGY EFFICIENT ITEMS — READ CAREFULLY: Copy salesComparison.subjectEnergyEfficientItems independently and verbatim from the Sales Comparison SUBJECT column Energy Efficient Items row. This grid reference must not be replaced by an Improvements-section checkbox or assumed "None". Keep siteAndImprovements.energyEfficientItems as the independently read Improvements value; do not force the two values to agree. If the grid cell is unreadable leave the grid reference empty; never copy a comparable value into it.  this field is a common source of extraction errors. It appears in the subject's Improvements section AND again as the subject's column in the Sales Comparison Approach grid on page 2 — the two should describe the same thing. Read the ACTUAL VALUE shown (e.g. "Standard", "None") rather than defaulting to "None" — check both locations if one is ambiguous, and use whichever explicitly states a value rather than assuming an absence means "None". Apply the same care to each comp's energyEfficientItems column in the grid.

3. BASEMENT: basementFinished is the verbatim packed code (e.g. "356sf0sfwo"), copy exactly.

4. ADJUSTMENTS: netAdjustment, netAdjustmentPct, grossAdjustmentPct are PER-COMP values (each comp has its own), not a single form-wide range.
   - SIGN/POLARITY: the Sales Comparison grid marks each comp's net adjustment as either "+" or "-" (a checkbox, or a leading minus sign before the dollar amount). You MUST preserve this sign in the extracted value — e.g. if the grid shows "-" checked and "$6,900", extract netAdjustment as "-6900" and netAdjustmentPct as the matching negative percentage, NOT "6900"/positive. A dropped negative sign reverses the meaning of the adjustment and is a serious extraction error.
   - Also extract each comp's actualAge (from the comp's grid row) and proximity (the "Proximity to Subject" distance shown at the top of each comp's column, e.g. "0.14 miles NW").

5. ACTIVE LISTINGS: Copy active/pending/listing status verbatim into dateOfSale. Do not invent a closed sale date.

6. NARRATIVE TEXT EXTRACTION (critical for Fair Housing compliance review):
   Extract ALL narrative and free-text content from the form VERBATIM into the narrativeTexts object.
   Copy the text EXACTLY as written — do not summarize, paraphrase, edit, or omit any part.

   The five named fields (neighborhoodDescription, marketConditionsCommentary, improvementsComments,
   reconciliationComments, additionalComments) each map to ONE SPECIFIC form field only:
     - neighborhoodDescription: ONLY the "Neighborhood Description" box in the Neighborhood section.
     - marketConditionsCommentary: ONLY the "Market Conditions (including support...)" box on page 1,
       directly below the neighborhood grid. NOT the separate Market Conditions Addendum (1004MC) form.
     - improvementsComments: ONLY the "Describe the condition of the property..." box in the Improvements section.
     - reconciliationComments: ONLY the Reconciliation section's summary/comments box.
     - additionalComments: ONLY a form field literally labeled "Additional Comments", if one exists.
   Do NOT merge, blend, or append text from any other section into these five fields, even if it seems
   related. If a named field has no corresponding text on the form, leave it as an empty string.

   EVERY OTHER labeled narrative section — Site Comments, Physical Deficiencies, Comments on Sales
   Comparison, the Market Conditions Addendum (1004MC) narrative, UAD Compliance statement, Intended
   Use/User clarification, "complete visual inspection" clarification, Additional Certifications, and
   any other addenda text — goes into otherNarrativeSections as ITS OWN array entry: one entry per
   distinct form section, with sectionTitle set to that section's actual heading/label on the form
   (e.g. "Site Comments", "UAD Compliance") and text set to that section's verbatim content only.
   Do NOT combine multiple sections into one otherNarrativeSections entry.

   DO NOT make any judgment about whether the text contains Fair Housing concerns.
   DO NOT flag, categorize, or comment on any narrative language.
   A separate deterministic system performs Fair Housing analysis on the raw text you extract, and builds the combined narrative view itself — you do not need to produce a combined/concatenated field.

7. BIAS ANALYSIS: Leave biasAnalysis exactly as shown in the structure above — riskLevel "none", findings empty array, summary as shown. Do NOT populate biasAnalysis.findings. Fair Housing analysis is not your responsibility.

8. SCORES: Do NOT compute qualityScore or recommendation yourself — leave qualityScore as 0, qualitySummary as an empty string, and recommendation as "review". A separate deterministic backend system calculates these.

9. FLAGS: Leave flags as an empty array. Extract source data only. Do not calculate GLA differences, adjustment thresholds, sale ages, missing-signature conclusions or other review findings. Deterministic code generates the displayed numeric flags from the validated data.`;


export async function analyzeAppraisalPdf(base64Pdf, client = anthropic) {
  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 8000,
    temperature: 0, // minimize run-to-run variance in extraction
    system: SYSTEM_PROMPT,
    messages: [{
      role: 'user',
      content: [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64Pdf } },
        { type: 'text', text: 'Analyze this 1004 appraisal form and return the JSON analysis.' },
      ],
    }],
  });

  const text = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  const parsed = parseModelJson(text);
  parsed._modelOutputTruncated = response.stop_reason === 'max_tokens';
  parsed._pdfValidation = reviewPdfExtraction(parsed);
  parsed.extractionAudit = extractionAudit(response, 'request-time configuration');

  // Attach real usage data for cost tracking
  if (response.usage) {
    parsed._usage = {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      costCents: (response.usage.input_tokens / 1000000 * 3 + response.usage.output_tokens / 1000000 * 15) * 100,
    };
  }

  return parsed;
}

export function extractionAudit(response, configurationBasis) {
  return { method: 'probabilistic-ai-extraction', model: response.model || null,
    responseId: response.id || null, auditRecordedAt: new Date().toISOString(),
    promptVersion: 'legacy1004-extraction-v2', promptSha256: createHash('sha256').update(SYSTEM_PROMPT).digest('hex'),
    configurationBasis, temperature: 0, maxTokens: 8000, stopReason: response.stop_reason || null,
    evidenceQuality: 'AI-extracted text and fields require comparison with the original PDF; not verified quotations or measured confidence.' };
}


// --- Bulk / Batch API support ---
// Reuses the SAME SYSTEM_PROMPT above, so extraction behavior is identical
// between the single-upload (real-time) and bulk (Batch API) paths.

// Builds allNarrativesCombined in code instead of asking the model to also
// generate it — the model used to be asked for the same narrative text
// twice (once per-field, once concatenated), which roughly doubled narrative
// output tokens and was the leading cause of max_tokens truncation on
// narrative-heavy forms. scoring.js's Fair Housing scanner reads this field,
// so it must still be populated, just computed here instead of by the model.
export function attachCombinedNarrative(parsed) {
  const nt = parsed.narrativeTexts;
  if (!nt) return parsed;
  const otherSections = Array.isArray(nt.otherNarrativeSections)
    ? nt.otherNarrativeSections.map((s) => s && s.text).filter(Boolean)
    : [];
  nt.allNarrativesCombined = [
    nt.neighborhoodDescription,
    nt.marketConditionsCommentary,
    nt.improvementsComments,
    nt.reconciliationComments,
    nt.additionalComments,
    ...otherSections,
  ].filter(Boolean).join('\n\n');
  return parsed;
}

export function parseModelJson(text) {
  const clean = text.replace(/```json|```/g, '').trim();
  const asReport = value => value && typeof value === 'object' && !Array.isArray(value)
    ? attachCombinedNarrative(value) : { _invalidModelShape: true };
  try {
    const parsed = asReport(JSON.parse(clean));
    parsed._modelOutputRepaired = false;
    return parsed;
  } catch {
    // Attempt to repair truncated JSON (e.g. if max_tokens was hit mid-object).
    // This heuristic (balance quotes, then close open braces/brackets) can't
    // fix every truncation — e.g. a cut mid-way through a nested value. If it
    // can't, fail with a clear, diagnosable error rather than letting a raw
    // "Unterminated string" SyntaxError bubble up from deep in a repaired string.
    let fixed = clean;
    if ((fixed.match(/"/g) || []).length % 2 !== 0) fixed += '"';
    const opens = [...fixed].reduce((acc, c) => {
      if (c === '{') acc.push('}');
      else if (c === '[') acc.push(']');
      else if (c === '}' || c === ']') acc.pop();
      return acc;
    }, []);
    fixed += opens.reverse().join('');
    try {
      const parsed = asReport(JSON.parse(fixed));
      parsed._modelOutputRepaired = true;
      return parsed;
    } catch (repairErr) {
      throw new Error(
        `Model output could not be parsed as JSON, even after truncation repair ` +
        `(likely hit the max_tokens cap on a narrative-heavy form). ` +
        `Repair error: ${repairErr.message}. Raw output length: ${text.length} chars.`
      );
    }
  }
}

export async function submitBatch(items) {
  const requests = items.map((item) => ({
    custom_id: item.customId,
    params: {
      model: 'claude-sonnet-4-6',
      max_tokens: 8000,
      temperature: 0,
      system: SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: item.base64Pdf } },
          { type: 'text', text: 'Analyze this 1004 appraisal form and return the JSON analysis.' },
        ],
      }],
    },
  }));

  const batch = await anthropic.beta.messages.batches.create({ requests });
  return batch.id;
}

export function chunkIntoBatches(items, maxBytesPerChunk = 180 * 1024 * 1024, maxItemsPerChunk = 20000) {
  const chunks = [];
  let current = [];
  let currentBytes = 0;

  for (const item of items) {
    const itemBytes = item.base64Pdf.length;
    const wouldExceedSize = currentBytes + itemBytes > maxBytesPerChunk;
    const wouldExceedCount = current.length >= maxItemsPerChunk;

    if (current.length > 0 && (wouldExceedSize || wouldExceedCount)) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }

    current.push(item);
    currentBytes += itemBytes;
  }
  if (current.length > 0) chunks.push(current);

  return chunks;
}

export async function getBatchStatus(batchId) {
  return anthropic.beta.messages.batches.retrieve(batchId);
}

export async function getBatchResults(batchId, client = anthropic) {
  const results = [];
  const stream = await client.beta.messages.batches.results(batchId);
  for await (const entry of stream) {
    if (entry.result.type === 'succeeded') {
      const text = entry.result.message.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('');
      try {
        const data = parseModelJson(text);
        data._modelOutputTruncated = entry.result.message.stop_reason === 'max_tokens';
        data._pdfValidation = reviewPdfExtraction(data);
        data.extractionAudit = extractionAudit(entry.result.message, 'retrieval-time configuration; original batch request prompt/configuration not independently recorded');
        // Attach usage for cost tracking (Batch API billed at 50% of real-time)
        const usage = entry.result.message.usage;
        if (usage) {
          data._usage = {
            inputTokens: usage.input_tokens,
            outputTokens: usage.output_tokens,
            costCents: (usage.input_tokens / 1000000 * 1.5 + usage.output_tokens / 1000000 * 7.5) * 100,
          };
        }
        results.push({ customId: entry.custom_id, ok: true, data });
      } catch (err) {
        results.push({ customId: entry.custom_id, ok: false, error: err.code === 'PDF_EXTRACTION_UNVERIFIED' ? err.message : 'Could not parse model output: ' + err.message });
      }
    } else {
      results.push({ customId: entry.custom_id, ok: false, error: entry.result.type });
    }
  }
  return results;
}
