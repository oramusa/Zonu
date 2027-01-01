import { LOCAL_CHECKS, localComparableCoverage } from "./localPdfCoverage";

function ComparableCoverage({result}) {
  const scores = result._scoreDetail?.compScores;
  const comps = result.salesComparison?.comps;
  if (!Array.isArray(scores) || !Array.isArray(comps) || !comps.length) {
    return <p style={{color: "#64748b", fontSize: 12}}>Comparable check coverage unavailable for this saved report.</p>;
  }
  return <div style={{marginBottom: 12}}>
    <h4 style={{margin: "8px 0"}}>Comparable check coverage</h4>
    <p style={{color: "#64748b", fontSize: 12}}>Only seven preliminary comparable checks are supported. Other fields and Fair Housing narratives remain outside this coverage. Checked does not mean compliant.</p>
    {comps.map((comp, index) => {
      const coverage = localComparableCoverage(result,comp);
      if (!coverage) return <p key={index} style={{fontSize: 12}}>Comp #{comp.compNumber ?? "Unknown"}: Coverage unavailable.</p>;
      const checked = coverage.checked;
      const notChecked = LOCAL_CHECKS.filter(check => !checked.includes(check));
      return <div key={index} style={{border: "1px solid #D8DEE7", borderRadius: 6, padding: 8, marginBottom: 6, breakInside: "avoid", fontSize: 12}}>
        <strong>Comp #{comp.compNumber}: {checked.length} of {LOCAL_CHECKS.length} preliminary checks evaluated</strong>
        <div>Checked: {checked.map(check => check.label).join(", ") || "None"}</div>
        <div>Not checked: {notChecked.map(check => check.label).join(", ") || "None within the seven supported checks"}</div>
      </div>;
    })}
  </div>;
}

/** Shared local-only risk and Fair Housing states for screen and print.
 * Older saved local results may lack evidence: never invent source locations.
 */
export function LocalPdfRiskFindings({ result }) {
  const flags = Array.isArray(result.flags) ? result.flags : [];
  return (
    <div>
      <p style={{ color: "#92400e", fontSize: 12 }}>
        Preliminary internal risk indicators, not agency compliance findings or a risk score. Unchecked fields may still contain issues.
      </p>
      <ComparableCoverage result={result} />
      {!flags.length ? <p style={{ color: "#64748b" }}>No preliminary findings were returned. Source review remains required.</p> : flags.map((flag, i) => (
        <div key={i} style={{ border: "1px solid #D8DEE7", borderRadius: 8, padding: 12, marginBottom: 8, breakInside: "avoid" }}>
          <strong style={{ color: flag.severity === "red" ? "#991b1b" : "#92400e" }}>
            {flag.severity === "red" ? "Major" : flag.severity === "yellow" ? "Minor" : "Review"} · Comp #{flag.comp ?? "Unknown"} · {flag.field}
          </strong>
          <p style={{ margin: "5px 0", fontSize: 13 }}>{flag.explanation}</p>
          {Array.isArray(flag.fieldEvidence) && flag.fieldEvidence.length ? flag.fieldEvidence.map((cell, j) => (
            <div key={j} style={{ color: "#475569", fontSize: 12 }}>
              {cell.role === "subject" ? "Subject" : "Comp #" + (cell.compNumber ?? "Unknown")} · {cell.field}: {String(cell.value ?? "Unavailable")} · Page {cell.page}
              {Array.isArray(cell.bbox) && cell.bbox.length === 4 && cell.bbox.every(Number.isFinite) ? " · Bounds: " + cell.bbox.map(n=>n.toFixed(2)).join(", ") : ""}
            </div>
          )) : <p style={{ color: "#64748b", fontSize: 12 }}>Field-level source evidence unavailable for this saved finding.</p>}
        </div>
      ))}
    </div>
  );
}

export function LocalPdfFairHousingPending() {
  return <div>
    <h3 style={{ color: "#0F1B2E" }}>Fair Housing Language Review</h3>
    <strong style={{ color: "#92400e" }}>Not assessed</strong>
    <p>Narrative extraction has not been validated for the local PDF reader. No Fair Housing conclusion or compliance determination was made. Independent review is required.</p>
  </div>;
}
