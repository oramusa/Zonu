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

const anthropic = new Anthropic({ apiKey: config.anthropicApiKey });

const SYSTEM_PROMPT = `You are an expert mortgage underwriter and appraisal review specialist. When given a Fannie Mae Form 1004 appraisal, analyze it thoroughly and return ONLY a JSON object (no markdown, no backticks) with this exact structure:

{
  "subject": { "address": "", "city": "", "state": "", "zip": "", "county": "", "legalDescription": "", "assessorParcel": "", "taxYear": "", "taxes": "", "propertyRights": "", "assignmentType": "", "lender": "", "borrower": "" },
  "marketConditions": { "neighborhoodName": "", "builtUp": "", "growth": "", "propertyValues": "", "demandSupply": "", "marketingTime": "", "priceRangeLow": "", "priceRangeHigh": "", "predominantPrice": "" },
  "siteAndImprovements": { "lotSize": "", "zoning": "", "utilities": "", "yearBuilt": "", "grossLivingArea": "", "bedrooms": "", "bathrooms": "", "condition": "", "quality": "", "basement": "", "garage": "", "roomCountTotal": "", "roomsBelowGrade": "", "functionalUtility": "", "heatingCooling": "", "energyEfficientItems": "", "porchPatioDeck": "", "fireplace": "", "otherFeatures": "" },
  "salesComparison": {
    "appraisedValue": "",
    "comps": [ { "compNumber": 1, "page": "", "address": "", "salePrice": "", "grossLivingArea": "", "dataSource": "", "verificationSource": "", "saleOrFinancingConcessions": "", "dateOfSale": "", "timeAdjustment": "", "location": "", "leasehold": "", "feeSimple": "", "site": "", "view": "", "designStyle": "", "qualityOfConstruction": "", "condition": "", "roomCountTotal": "", "aboveGradeBedrooms": "", "aboveGradeBaths": "", "basementFinished": "", "roomsBelowGrade": "", "functionalUtility": "", "heatingCooling": "", "energyEfficientItems": "", "garageCarport": "", "porchPatioDeck": "", "fireplace": "", "otherFeatures": "", "pricePerSqft": "", "netAdjustment": "", "netAdjustmentPct": "", "grossAdjustmentPct": "", "adjustedValue": "", "dataSourceValue": "", "effectiveDateSource": "" } ],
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
    "allNarrativesCombined": ""
  },
  "biasAnalysis": { "riskLevel": "none", "findings": [], "summary": "Fair Housing analysis is performed by the deterministic scoring engine. See flags array for results." },
  "qualityScore": 0,
  "qualitySummary": "",
  "recommendation": "review"
}

EXTRACTION RULES:

1. COMPARABLE SALES: Extract ALL comparable sales found anywhere in the document (page 1, page 2, addenda). Do NOT stop at 3 comps.

2. SUBJECT PROPERTY: Extract these fields from the Improvements section: roomCountTotal (total room count, e.g. "6", NOT a bed/bath combo), roomsBelowGrade, functionalUtility, heatingCooling, energyEfficientItems, porchPatioDeck, fireplace, otherFeatures.

3. BASEMENT: basementFinished is the verbatim packed code (e.g. "356sf0sfwo"), copy exactly.

4. ADJUSTMENTS: netAdjustment, netAdjustmentPct, grossAdjustmentPct are PER-COMP values (each comp has its own), not a single form-wide range.

5. ACTIVE LISTINGS: Flag active/pending listings as high severity "Active Listing as Comparable".

6. NARRATIVE TEXT EXTRACTION (critical for Fair Housing compliance review):
   Extract ALL narrative and free-text content from the form VERBATIM into the narrativeTexts object.
   This includes: Neighborhood Description, Market Conditions narrative, Improvement condition/quality comments, Reconciliation comments, Additional Comments, and any addenda text.
   Copy the text EXACTLY as written — do not summarize, paraphrase, edit, or omit any part.
   Concatenate all narrative sections into allNarrativesCombined, separated by newlines.
   DO NOT make any judgment about whether the text contains Fair Housing concerns.
   DO NOT flag, categorize, or comment on any narrative language.
   A separate deterministic system performs Fair Housing analysis on the raw text you extract.

7. BIAS ANALYSIS: Leave biasAnalysis exactly as shown in the structure above — riskLevel "none", findings empty array, summary as shown. Do NOT populate biasAnalysis.findings. Fair Housing analysis is not your responsibility.

8. SCORES: Do NOT compute qualityScore or recommendation yourself — leave qualityScore as 0 and recommendation as "review". A separate deterministic backend system calculates these.

9. FLAGS (structural issues only — NOT Fair Housing):
   Use consistent severity rules:
   "high" = missing license/signature, value outside comp range, net adj >15%, gross adj >25%, comp GLA differs >20%, comp sale >12mo old, missing appraised value, active listing used as comparable.
   "medium" = net adj 10-15%, gross adj 20-25%, GLA differs 10-20%, comp sale 6-12mo old, condition/quality mismatch.
   "low" = everything else minor.
   Do NOT add Fair Housing or bias concerns to the flags array — those are handled by the scoring engine.`;


export async function analyzeAppraisalPdf(base64Pdf) {
  const response = await anthropic.messages.create({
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
  const clean = text.replace(/```json|```/g, '').trim();

  var parsed;
  try {
    parsed = JSON.parse(clean);
  } catch {
    // Attempt to repair truncated JSON (e.g. if max_tokens was hit mid-object)
    let fixed = clean;
    if ((fixed.match(/"/g) || []).length % 2 !== 0) fixed += '"';
    const opens = [...fixed].reduce((acc, c) => {
      if (c === '{') acc.push('}');
      else if (c === '[') acc.push(']');
      else if (c === '}' || c === ']') acc.pop();
      return acc;
    }, []);
    fixed += opens.reverse().join('');
    parsed = JSON.parse(fixed);
  }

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


// --- Bulk / Batch API support ---
// Reuses the SAME SYSTEM_PROMPT above, so extraction behavior is identical
// between the single-upload (real-time) and bulk (Batch API) paths.

function parseModelJson(text) {
  const clean = text.replace(/```json|```/g, '').trim();
  try {
    return JSON.parse(clean);
  } catch {
    let fixed = clean;
    if ((fixed.match(/"/g) || []).length % 2 !== 0) fixed += '"';
    const opens = [...fixed].reduce((acc, c) => {
      if (c === '{') acc.push('}');
      else if (c === '[') acc.push(']');
      else if (c === '}' || c === ']') acc.pop();
      return acc;
    }, []);
    fixed += opens.reverse().join('');
    return JSON.parse(fixed);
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

export async function getBatchResults(batchId) {
  const results = [];
  const stream = await anthropic.beta.messages.batches.results(batchId);
  for await (const entry of stream) {
    if (entry.result.type === 'succeeded') {
      const text = entry.result.message.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('');
      try {
        const data = parseModelJson(text);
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
        results.push({ customId: entry.custom_id, ok: false, error: 'Could not parse model output: ' + err.message });
      }
    } else {
      results.push({ customId: entry.custom_id, ok: false, error: entry.result.type });
    }
  }
  return results;
}
