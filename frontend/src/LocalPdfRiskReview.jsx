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
