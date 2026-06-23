/* ============================================================================
 * Handles the call to the AI provider (currently Anthropic's Claude) that reads
 * the appraisal PDF and extracts structured data. Named generically rather than
 * after the vendor, so swapping providers later doesn't require renaming
 * imports throughout the codebase, just the contents of this one file.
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
  "biasAnalysis": { "riskLevel": "none|low|medium|high", "findings": [{ "quote": "", "category": "", "explanation": "" }], "summary": "" },
  "qualityScore": 0,
  "qualitySummary": "",
  "recommendation": "approve|review|reject"
}

IMPORTANT: Extract ALL comparable sales found anywhere in the document (page 1, page 2, addenda). Do NOT stop at 3 comps.

Also extract these fields for the SUBJECT property from the Improvements section of the form: roomCountTotal (total room count, e.g. "6", NOT a bed/bath combo), roomsBelowGrade, functionalUtility, heatingCooling, energyEfficientItems, porchPatioDeck, fireplace, and otherFeatures.

basementFinished is the verbatim packed code (e.g. "356sf0sfwo"), copy exactly. netAdjustment, netAdjustmentPct, grossAdjustmentPct are PER-COMP values (each comp has its own), not a single form-wide range. Flag active/pending listings as high severity "Active Listing as Comparable".

FAIR HOUSING / BIAS REVIEW: Carefully read every narrative comment, neighborhood description, and free-text section (Neighborhood Description, Market Conditions narrative, Condition comments, addenda, reconciliation comments) for language that could violate the Fair Housing Act or reflect prohibited bias: references to race, ethnicity, national origin, religion, familial status, disability, or neighborhood racial/ethnic composition; coded/proxy language (e.g. "desirable area," "pride of ownership," "transitional neighborhood," "up and coming," demographic-implying "good schools," "crime-ridden," religious-institution references); subjective character judgments not tied to objective market data; comments about occupants/owners rather than the property. For each instance, quote the exact phrase (under 15 words), name the category, and briefly explain the concern. riskLevel: "high" for explicit protected-class references, "medium" for coded/proxy language, "low" for borderline subjective language, "none" if no narrative text or no concerning language. This analysis is informational only and must NOT affect qualityScore or recommendation.

Do NOT compute qualityScore or recommendation yourself — leave qualityScore as 0 and recommendation as "review". A separate deterministic backend system calculates these from the data you extract.

Use consistent flag severity rules: "high" = missing license/signature, value outside comp range, net adj >15%, gross adj >25%, comp GLA differs >20%, comp sale >12mo old, missing appraised value. "medium" = net adj 10-15%, gross adj 20-25%, GLA differs 10-20%, comp sale 6-12mo old, condition/quality mismatch. "low" = everything else minor.`;

export async function analyzeAppraisalPdf(base64Pdf) {
  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 4000,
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

  try {
    return JSON.parse(clean);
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
    return JSON.parse(fixed);
  }
}
