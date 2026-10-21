/* ============================================================================
 * backend/test/aiAnalysis.test.js
 *
 * Regression tests for the pure JSON-handling logic in aiAnalysis.js —
 * parseModelJson (truncation repair) and attachCombinedNarrative (narrative
 * combining). These are tested directly, without calling the Anthropic API,
 * since both are pure string/object transforms once the model's raw text
 * response is in hand.
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseModelJson, attachCombinedNarrative, SYSTEM_PROMPT, extractionAudit } from '../src/aiAnalysis.js';

test('delayed batch audit records retrieval time without inventing response creation time', () => {
  const before = Date.now();
  const audit = extractionAudit({ id: 'synthetic-delayed-response', model: 'synthetic-model', stop_reason: 'end_turn' },
    'retrieval-time configuration; original batch request prompt/configuration not independently recorded');
  assert.ok(Date.parse(audit.auditRecordedAt) >= before);
  assert.ok(Date.parse(audit.auditRecordedAt) <= Date.now());
  assert.equal(Object.hasOwn(audit, 'responseCreatedAt'), false);
  assert.equal(audit.responseId, 'synthetic-delayed-response');
  assert.ok(audit.configurationBasis.includes('not independently recorded'));
});

describe('parseModelJson — happy path', () => {
  test('parses clean JSON as-is', () => {
    const result = parseModelJson('{"foo": "bar"}');
    assert.equal(result.foo, 'bar');
  });

  test('strips markdown code fences before parsing', () => {
    const result = parseModelJson('```json\n{"foo": "bar"}\n```');
    assert.equal(result.foo, 'bar');
  });

  test('attaches allNarrativesCombined via attachCombinedNarrative during parsing', () => {
    const text = JSON.stringify({ narrativeTexts: { neighborhoodDescription: 'Quiet street.' } });
    const result = parseModelJson(text);
    assert.equal(result.narrativeTexts.allNarrativesCombined, 'Quiet street.');
  });
});

describe('parseModelJson — truncation repair', () => {
  // Regression test for: model output truncated mid-object (e.g. hit
  // max_tokens) used to either fail outright or, after the repair heuristic
  // was added, could itself throw an unguarded error deep in a repaired
  // string. Both cases are covered here.

  test('repairs JSON truncated mid-string (unbalanced quote)', () => {
    // Truncated inside a string value — repair should close the quote and braces.
    const truncated = '{"subject": {"address": "123 Main St", "city": "Camden';
    const result = parseModelJson(truncated);
    assert.equal(result.subject.address, '123 Main St');
    assert.equal(result.subject.city, 'Camden');
  });

  test('repairs JSON truncated mid-object (missing closing braces)', () => {
    const truncated = '{"a": {"b": {"c": "value"';
    const result = parseModelJson(truncated);
    assert.equal(result.a.b.c, 'value');
  });

  test('repairs JSON truncated inside an array', () => {
    const truncated = '{"comps": [{"compNumber": 1, "salePrice": "100000"}, {"compNumber": 2, "salePrice": "95000"';
    const result = parseModelJson(truncated);
    assert.equal(result.comps.length, 2);
    assert.equal(result.comps[1].salePrice, '95000');
  });

  test('throws a clear, diagnosable error when repair genuinely cannot recover the structure', () => {
    // Not valid JSON and not a simple truncation — the repair heuristic
    // can't fix arbitrary garbage, and this must fail loudly and clearly
    // rather than crash with a raw, confusing SyntaxError.
    const garbage = 'this is not json at all { [ } ] "unbalanced';
    assert.throws(
      () => parseModelJson(garbage),
      (err) => err.message.includes('could not be parsed as JSON') && err.message.includes('Raw output length'),
    );
  });
});

describe('parseModelJson — net adjustment sign/polarity preservation', () => {
  // Regression coverage for: the SYSTEM_PROMPT calls a dropped negative sign
  // on netAdjustment "a serious extraction error" (rule 4), implying it was
  // observed as a real failure historically. The model call itself can't be
  // unit tested, but the JSON parsing/repair layer around it can — these
  // tests lock in that JSON.parse and the truncation-repair heuristic never
  // touch string content (only structural braces/quotes), so neither could
  // be the source of a dropped sign, now or after future changes to either.

  test('a negative netAdjustment string survives clean JSON parsing intact', () => {
    const text = JSON.stringify({
      salesComparison: { comps: [{ compNumber: 1, netAdjustment: '-6900', netAdjustmentPct: '-6.9%' }] },
    });
    const result = parseModelJson(text);
    assert.equal(result.salesComparison.comps[0].netAdjustment, '-6900');
    assert.equal(result.salesComparison.comps[0].netAdjustmentPct, '-6.9%');
  });

  test('a negative netAdjustment on an earlier, complete comp survives truncation-repair of a later comp', () => {
    // Comp 1 is fully written out (including its sign); comp 2 is cut off
    // mid-field, forcing the repair heuristic to close quotes/braces. Comp
    // 1's already-complete sign must not be touched by that repair.
    const truncated = '{"salesComparison": {"comps": [' +
      '{"compNumber": 1, "netAdjustment": "-6900", "netAdjustmentPct": "-6.9%"}, ' +
      '{"compNumber": 2, "netAdjustment": "-320';
    const result = parseModelJson(truncated);
    assert.equal(result.salesComparison.comps[0].netAdjustment, '-6900');
    assert.equal(result.salesComparison.comps[0].netAdjustmentPct, '-6.9%');
    // Comp 2's own (also negative) value, cut mid-string, should still at
    // least retain the sign character it had already emitted before the cut.
    assert.equal(result.salesComparison.comps[1].netAdjustment, '-320');
  });
});

describe('SYSTEM_PROMPT — sign-preservation instruction tripwire', () => {
  // Not a behavioral test — a cheap guard against someone editing the prompt
  // and accidentally dropping the explicit sign-preservation instruction,
  // which is load-bearing (the prompt itself calls a dropped sign "a serious
  // extraction error"). If this fails, the instruction was removed/reworded;
  // go verify SYSTEM_PROMPT in aiAnalysis.js still tells the model to
  // preserve the +/- polarity on net/gross adjustment values.
  test('prompt still instructs the model to preserve adjustment sign/polarity', () => {
    assert.match(SYSTEM_PROMPT, /SIGN\/POLARITY/i);
    assert.match(SYSTEM_PROMPT, /preserve this sign/i);
  });
});

describe('attachCombinedNarrative', () => {
  test('joins all five named fields plus otherNarrativeSections, in order', () => {
    const parsed = {
      narrativeTexts: {
        neighborhoodDescription: 'A.',
        marketConditionsCommentary: 'B.',
        improvementsComments: 'C.',
        reconciliationComments: 'D.',
        additionalComments: 'E.',
        otherNarrativeSections: [
          { sectionTitle: 'Site Comments', text: 'F.' },
          { sectionTitle: 'UAD Compliance', text: 'G.' },
        ],
      },
    };
    const result = attachCombinedNarrative(parsed);
    assert.equal(result.narrativeTexts.allNarrativesCombined, 'A.\n\nB.\n\nC.\n\nD.\n\nE.\n\nF.\n\nG.');
  });

  test('skips empty fields rather than inserting blank separators', () => {
    const parsed = {
      narrativeTexts: {
        neighborhoodDescription: 'Only this one.',
        marketConditionsCommentary: '',
        improvementsComments: '',
        reconciliationComments: '',
        additionalComments: '',
        otherNarrativeSections: [],
      },
    };
    const result = attachCombinedNarrative(parsed);
    assert.equal(result.narrativeTexts.allNarrativesCombined, 'Only this one.');
  });

  test('handles missing narrativeTexts object without throwing', () => {
    const parsed = { subject: { address: '123 Main St' } };
    const result = attachCombinedNarrative(parsed);
    assert.equal(result, parsed);
  });

  test('handles malformed otherNarrativeSections entries gracefully', () => {
    const parsed = {
      narrativeTexts: {
        neighborhoodDescription: 'Text.',
        otherNarrativeSections: [null, { text: 'Valid.' }, { sectionTitle: 'No text field' }],
      },
    };
    const result = attachCombinedNarrative(parsed);
    assert.equal(result.narrativeTexts.allNarrativesCombined, 'Text.\n\nValid.');
  });
});
