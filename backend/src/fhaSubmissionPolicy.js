// Confirmed FHA INFO 2026-23, 2026-10-01. Separate from GSE/UCDP policy.
export const FHA_PROFILE = Object.freeze({
  version: 'fha-ead-2026-10-01-v1',
  broadProductionStart: '2026-10-01',
  mandatoryAdoptionDate: null,
  mandatoryAdoptionSource: null,
  source: 'https://www.hud.gov/hud-partners/single-family-fha-info',
});

// Configuration is server-owned, never read from uploaded policyContext.
// A future mandate requires BOTH a reviewed date and authoritative source.
export function evaluateFhaSubmissionPolicy(context, profile = FHA_PROFILE) {
  const { reportFormat, currentSubmissionDate: date, submissionType, fhaCaseNumber, originalFhaCaseNumber, originalReportFormat } = context;
  const finish = (status, code, message) => ({
    version: profile.version, category: 'fha-compliance', scope: 'FHA EAD format continuity only',
    status, phase: 'optional-broad-production', gse: null, portal: 'FHA EAD', context,
    mandatoryAdoptionDate: profile.mandatoryAdoptionDate,
    findings: [{ code, message, evidence: ['fhaCaseNumber', 'originalFhaCaseNumber', 'originalReportFormat', 'reportFormat'].map(field => ({ field, value: context[field] ?? null, source: 'User-supplied FHA workflow context; not independently verified in EAD' })) }],
    consequence: null, advisoryOnly: true, humanReviewRequired: true,
  });
  if (context.gse) return finish('undetermined', 'CONFLICTING_PROGRAM', 'FHA EAD and GSE UCDP are separate workflows. Confirm the selected program; GSE mandate dates are not applied to this FHA case.');
  if (!reportFormat || !date || !submissionType || !fhaCaseNumber || !['titleII', 'hecm'].includes(context.fhaLoanProgram)) {
    return finish('undetermined', 'FHA_CONTEXT_REQUIRED', 'Confirm the FHA case number, Title II forward or HECM program, report format, EAD submission date, and initial/subsequent submission type.');
  }
  if (context.initialSubmissionDate && context.initialSubmissionDate > date) return finish('undetermined', 'INVALID_CHRONOLOGY', 'Initial EAD submission date cannot follow the current submission date.');
  // The FHA case, not the GSE Document File Identifier, locks the standard.
  if (originalReportFormat && originalReportFormat !== reportFormat && fhaCaseNumber === originalFhaCaseNumber) {
    return finish('not-permitted', 'FHA_CASE_FORMAT_MIX', 'Every appraisal submission for this FHA case must use the same UAD version as the case’s initial submission. UAD 2.6 and UAD 3.6 cannot be mixed under one FHA case number.');
  }
  if (submissionType === 'resubmission') {
    if (!originalReportFormat || !originalFhaCaseNumber) return finish('undetermined', 'FHA_INITIAL_FORMAT_REQUIRED', 'Confirm this FHA case’s initial UAD format and original case number before evaluating a subsequent submission.');
    if (fhaCaseNumber !== originalFhaCaseNumber) return finish('undetermined', 'FHA_CASE_MISMATCH', 'Current and original FHA case numbers differ. The initial format for the current FHA case has not been established.');
  } else {
    if (originalReportFormat || originalFhaCaseNumber || (context.initialSubmissionDate && context.initialSubmissionDate !== date)) {
      return finish('undetermined', 'FHA_INITIAL_SUBMISSION_CONFLICT', 'Prior FHA case information was supplied for an initial submission. Confirm whether this is a subsequent submission.');
    }
    // Persist the declared first-submission snapshot alongside this result.
    context.originalReportFormat = reportFormat;
    context.originalFhaCaseNumber = fhaCaseNumber;
    context.initialSubmissionDate = date;
  }
  if (reportFormat === '3.6' && date < profile.broadProductionStart) return finish('undetermined', 'FHA_BETA_CONTEXT_REQUIRED', 'This date precedes FHA optional broad production. Beta participation and historical acceptance are not established by this review.');
  if (profile.mandatoryAdoptionDate !== null) {
    const mandate = profile.mandatoryAdoptionDate;
    const parsed = typeof mandate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(mandate) ? new Date(mandate + 'T00:00:00Z') : null;
    if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== mandate || !profile.mandatoryAdoptionSource) {
      return finish('undetermined', 'FHA_POLICY_CONFIG_UNVERIFIED', 'A future FHA mandate cannot be evaluated without a valid reviewed date and authoritative policy source.');
    }
    // Future revision treatment must be verified independently, not guessed.
    if (date >= mandate && reportFormat === '2.6') return finish('undetermined', 'FHA_FUTURE_POLICY_REVIEW', 'Review the finalized FHA mandate and its revision/pipeline rules. The current optional-period evaluator does not invent future exception handling.');
  }
  return finish('permitted', 'FHA_OPTIONAL_FORMAT', 'Under the verified FHA optional-period policy, UAD 2.6 and UAD 3.6 may be used by FHA-approved Title II forward and HECM mortgagees, with case-level format continuity. No FHA mandate date has been announced in this profile. This does not certify FHA property eligibility or EAD acceptance.');
}
