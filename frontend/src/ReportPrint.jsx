import LocalPdfReviewPanel from "./LocalPdfReviewPanel";
import { LocalPdfRiskFindings, LocalPdfFairHousingPending } from "./LocalPdfRiskReview";
// frontend/src/ReportPrint.jsx
//
// Print-only rendering of one analysis, at /report/:id/print?token=...
// This is the page Puppeteer navigates to (see backend/src/reportExport.js)
// to generate the exported PDF — NOT meant for normal users to visit. It has
// no login UI, no navigation chrome, and authenticates via a short-lived
// print token in the URL instead of a normal session (see signPrintToken /
// verifyPrintToken in backend/src/auth.js for why).
//
// Reuses the same presentational pieces as the live ResultView in App.jsx
// (CompareTable, kv, kvTip, scoreColor, sevColor, recBadge,
// plainLanguageSummary, plainLanguageIcon) so the exported PDF stays
// visually in sync with the live app instead of drifting as a hand-built
// duplicate. Unlike ResultView, this renders every section stacked in one
// linear document — a PDF is a scroll of paper, not a tab-switcher, so
// there's no click-to-switch UI here.

import React, { useState, useEffect } from "react";
import { PolicyReviewPanel } from "./PolicyReview";
import { API_BASE, CompareTable } from "./App";
import { kv, kvTip } from "./reportCells";
import { isLocalPdf, scoreColor, sevColor, normalizeFlagSeverity, flagDisplayTitle, flagDisplayMessage, recBadge, computeScore, plainLanguageSummary, plainLanguageIcon } from "./reportHelpers";

function parsePrintRoute() {
  var m = window.location.pathname.match(/^\/report\/([^/]+)\/print\/?$/);
  var id = m ? m[1] : null;
  var token = new URLSearchParams(window.location.search).get("token");
  return { id: id, token: token };
}

// Real bug found 2026-07-27: a render crash inside ReportPrintContent below
// (manufacturedHome/siteInfluences passed as raw objects to kv(), which
// throws "Objects are not valid as a React child") unmounted the whole page
// to a near-empty <div id="root"> with ZERO visible error anywhere in the
// pipeline — Puppeteer's page.goto/page.pdf both reported success against
// that empty page, producing a ~1114-byte "successful" export that was
// actually blank. No error boundary existed anywhere in this app (checked
// before writing this one). This one exists specifically to turn a future
// render crash into a visibly broken page instead of a silently blank one —
// deliberately does NOT try to recover/retry: a crash here means the
// underlying data has a real problem, and papering over it with a retry
// would just hide that again.
class ReportErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(error, info) {
    // Puppeteer has no visible console during a real export — this at least
    // makes the failure discoverable via the frontend dev server's own
    // terminal, or a real browser's devtools if this page is ever opened
    // directly (which is exactly how the original bug was diagnosed).
    console.error('ReportPrint failed to render:', error, info);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div data-report-state="error" style={{ padding: 40, fontFamily: "sans-serif", color: "#991b1b", textAlign: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 10 }}>This report could not be rendered.</div>
          <div style={{ fontSize: 14 }}>Please contact support.</div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function ReportPrint() {
  return (
    <ReportErrorBoundary>
      <ReportPrintContent />
    </ReportErrorBoundary>
  );
}

function ReportPrintContent() {
  var routeState = useState(parsePrintRoute);
  var route = routeState[0];

  var [result, setResult] = useState(null);
  var [error, setError] = useState(function () { return (!route.id || !route.token) ? "Missing report id or token." : null; });

  useEffect(function () {
    if (!route.id || !route.token) {
      return;
    }
    (async function () {
      try {
        var resp = await fetch(API_BASE + "/report/" + route.id + "/print-data?token=" + encodeURIComponent(route.token));
        var data = await resp.json();
        if (!resp.ok) { setError(data.error || "Could not load this report."); return; }
        if (data.status !== "done" || !data.result_json) { setError("This analysis has not finished processing."); return; }
        var parsed = data.result_json;
        parsed.qualityScore = data.quality_score;
        parsed.recommendation = data.recommendation;
        // result_json already has the backend's real _scoreDetail attached
        // (see App.jsx's "FALLBACK-ONLY SCORING LOGIC" comment) — only
        // compute locally if it's genuinely missing, same as every other
        // ingestion path now does. This used to unconditionally overwrite
        // it here, which meant PDF exports could show a different
        // recommendation than the live app / the actual saved record.
        parsed._scoreDetail = parsed._scoreDetail || computeScore(parsed);
        setResult(parsed);
      } catch {
        setError("Could not reach the server.");
      }
    })();
  }, [route.id, route.token]);

  if (error) {
    return <div data-report-state="error" style={{ padding: 40, fontFamily: "sans-serif", color: "#991b1b" }}>{error}</div>;
  }
  if (!result) {
    return <div data-report-state="loading" style={{ padding: 40, fontFamily: "sans-serif", color: "#5b6b80" }}>Loading report…</div>;
  }

  var recParts = recBadge(result.recommendation);
  var recBg = recParts[0], recFg = recParts[1], recLabel = recParts[2];
  var sortedFlags = (result.flags || []).slice().sort(function (a, b) {
    var order = ["high", "medium", "low"];
    return order.indexOf(normalizeFlagSeverity(a.severity)) - order.indexOf(normalizeFlagSeverity(b.severity));
  });

  var headlineBg = "#fef2f2", headlineBorder = "#fecaca", headlineColor = "#991b1b";
  if (result.recommendation === "approve") { headlineBg = "#f0fdf4"; headlineBorder = "#bbf7d0"; headlineColor = "#166534"; }
  else if (result.recommendation === "review") { headlineBg = "#fffbeb"; headlineBorder = "#fde68a"; headlineColor = "#92400e"; }

  var section = { marginBottom: 28 };
  var sectionTitle = { margin: "0 0 14px", color: "#0F1B2E", fontSize: 16 };

  return (
    <div data-report-state="ready" style={{ fontFamily: "'IBM Plex Sans', sans-serif", padding: "10px 6px", color: "#0F1B2E", maxWidth: 980, margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 22, borderBottom: "2px solid #0F1B2E", paddingBottom: 14 }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 16 }}>CompCheck — Risk Report</div>
          <div style={{ fontSize: 11.5, color: "#5b6b80" }}>Generated {new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}</div>
        </div>
      </div>

      <PolicyReviewPanel result={result} print />
      <LocalPdfReviewPanel result={result} printMode />
      <div style={{ background: headlineBg, border: "1px solid " + headlineBorder, borderRadius: 10, padding: "18px 22px", marginBottom: 22, display: "flex", alignItems: "flex-start", gap: 14 }}>
        <div style={{ fontSize: 26, lineHeight: 1 }}>{plainLanguageIcon(result.recommendation)}</div>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: headlineColor, marginBottom: 4 }}>{plainLanguageSummary(result)}</div>
          <div style={{ fontSize: 13, color: "#5b6b80" }}>
            {(result.subject && result.subject.address) || ""}{(result.subject && result.subject.city) ? (", " + result.subject.city) : ""}
            {(result.salesComparison && result.salesComparison.appraisedValue) ? (" · Appraised at " + result.salesComparison.appraisedValue) : ""}
          </div>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 14, marginBottom: 22 }}>
        <div style={{ background: "#fff", borderRadius: 8, padding: 22, textAlign: "center", border: "1px solid #D8DEE7" }}>
          <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 8, fontWeight: 600, letterSpacing: "0.04em" }}>RISK SCORE</div>
          <div style={{ fontSize: 38, fontWeight: 700, color: scoreColor(result.qualityScore) }}>{result.qualityScore == null ? "Not Scored" : result.qualityScore}</div>
          <div style={{ fontSize: 12, color: "#94a3b8" }}>{result.qualityScore == null ? "Risk assessment pending" : "average across comps · 0 = lowest risk"}</div>
        </div>
        <div style={{ background: "#fff", borderRadius: 8, padding: 22, textAlign: "center", border: "1px solid #D8DEE7" }}>
          <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 8, fontWeight: 600, letterSpacing: "0.04em" }}>RECOMMENDATION</div>
          <div style={{ background: recBg, color: recFg, display: "inline-block", padding: "7px 16px", borderRadius: 6, fontWeight: 700, fontSize: 14 }}>{result.qualityScore == null ? "Review Required" : recLabel}</div>
        </div>
        <div style={{ background: "#fff", borderRadius: 8, padding: 22, textAlign: "center", border: "1px solid #D8DEE7" }}>
          <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 8, fontWeight: 600, letterSpacing: "0.04em" }}>FLAGS</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 8, flexWrap: "wrap" }}>
            {["high", "medium", "low"].map(function (s) {
              var n = (result.flags || []).filter(function (f) { return normalizeFlagSeverity(f.severity) === s; }).length;
              if (n === 0) return null;
              return <div key={s} style={{ background: sevColor(s), color: "#fff", borderRadius: 6, padding: "4px 11px", fontWeight: 700, fontSize: 13 }}>{n} {s}</div>;
            })}
            {(result.flags || []).length === 0 ? <div style={{ color: result.qualityScore == null ? "#64748b" : "#16a34a", fontWeight: 600 }}>{result.qualityScore == null ? "Risk assessment pending" : "None"}</div> : null}
          </div>
        </div>
      </div>

      {result.salesComparison && result.salesComparison.appraisedValue ? (
        <div style={{ background: "#0F1B2E", borderRadius: 8, padding: "18px 26px", marginBottom: 28, color: "#fff", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, borderLeft: "4px solid #0D9488" }}>
          <div>
            <div style={{ fontSize: 11.5, color: "#94a8c2", fontWeight: 600, letterSpacing: "0.04em" }}>APPRAISED VALUE</div>
            <div style={{ fontSize: 30, fontWeight: 700 }}>{result.salesComparison.appraisedValue}</div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 11.5, color: "#94a8c2", fontWeight: 600, letterSpacing: "0.04em" }}>SUBJECT PROPERTY</div>
            <div style={{ fontWeight: 600 }}>{result.subject ? result.subject.address : ""}</div>
            <div style={{ color: "#94a8c2", fontSize: 13 }}>{result.subject ? result.subject.city : ""}, {result.subject ? result.subject.state : ""} {result.subject ? result.subject.zip : ""}</div>
          </div>
        </div>
      ) : null}

      <div style={section}>
        <h3 style={sectionTitle}>Quality Summary</h3>
        <p style={{ color: "#5b6b80", lineHeight: 1.7, margin: "0 0 20px" }}>{result.qualitySummary}</p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          {kv("Borrower", result.subject ? result.subject.borrower : null)}
          {kv("Lender", result.subject ? result.subject.lender : null)}
          {kv("Effective Date", result.appraiser ? result.appraiser.effectiveDate : null)}
          {kv("Year Built", result.siteAndImprovements ? result.siteAndImprovements.yearBuilt : null)}
          {kvTip("GLA", result.siteAndImprovements ? result.siteAndImprovements.grossLivingArea : null, "Gross Living Area — total finished square footage, not counting the basement.")}
          {kvTip("Condition", result.siteAndImprovements ? result.siteAndImprovements.condition : null, "The home's physical condition (e.g. updated, needs repair).")}
          {kv("Bedrooms", result.siteAndImprovements ? result.siteAndImprovements.bedrooms : null)}
          {kv("Bathrooms", result.siteAndImprovements ? result.siteAndImprovements.bathrooms : null)}
        </div>
      </div>

      <div style={{ ...section, pageBreakBefore: "always" }}>
        <h3 style={sectionTitle}>Compare Homes</h3>
        <CompareTable result={result} printMode={true} />
      </div>

      <div style={{ ...section, pageBreakBefore: "always" }}>
        <h3 style={sectionTitle}>Subject Property</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 20 }}>
          {Object.entries(result.subject || {}).map(function (entry) { return kv(entry[0], entry[1]); })}
        </div>
        <h3 style={sectionTitle}>Site & Improvements</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          {Object.entries(result.siteAndImprovements || {})
            // Real bug found 2026-07-27, verified live via a real UAD MH2
            // export: manufacturedHome/siteInfluences are nested object/
            // array values (added in the Category A MH2 feature work), not
            // flat scalars — kv() renders {v} directly with no type check,
            // so passing either straight through threw a real, uncaught
            // React error ("Objects are not valid as a React child") with
            // no error boundary anywhere in this tree. React unmounted the
            // whole page to a near-empty <div id="root">, and Puppeteer
            // dutifully PDF'd that empty page — a genuinely blank ~1KB PDF
            // for every UAD-path export with either field present, not a
            // Puppeteer/navigation bug (confirmed: page.goto/page.pdf both
            // "succeeded" against the broken empty page). App.jsx's live
            // Property tab already had this exact filter + dedicated
            // subsections below (ported from there, not reinvented) —
            // ReportPrint.jsx just never got updated to match when that
            // feature shipped, despite this file's whole design goal being
            // to stay in sync with the live app.
            .filter(function (entry) { return entry[0] !== "manufacturedHome" && entry[0] !== "siteInfluences"; })
            .map(function (entry) { return kv(entry[0], entry[1]); })}
        </div>
        {result.siteAndImprovements && result.siteAndImprovements.manufacturedHome ? (function () {
          var mh = result.siteAndImprovements.manufacturedHome;
          return (
            <div>
              <h3 style={{ ...sectionTitle, marginTop: 20 }}>Manufactured Home</h3>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                {kv("Manufacturer", mh.manufacturer)}
                {kv("Width Type", mh.widthType)}
                {kv("HUD Certified", mh.hudCertified)}
                {kv("HUD Data Plate Attached", mh.hudDataPlateAttached)}
                {kv("HUD Certification Label ID(s)", mh.hudCertificationLabelIds.join(", "))}
                {kv("Serial Number", mh.serialNumber)}
                {kv("Installed Date", mh.installedDate)}
                {kv("Skirting", mh.skirting)}
                {kv("Financing Programs", mh.financingPrograms.join(", "))}
              </div>
            </div>
          );
        })() : null}
        {result.siteAndImprovements && result.siteAndImprovements.siteInfluences && result.siteAndImprovements.siteInfluences.length > 0 ? (
          <div>
            <h3 style={{ ...sectionTitle, marginTop: 20 }}>Site Influences</h3>
            {result.siteAndImprovements.siteInfluences.map(function (si, i) {
              var impactColor = si.impact === "Beneficial" ? "#166534" : si.impact === "Adverse" ? "#991b1b" : "#5b6b80";
              var impactBg = si.impact === "Beneficial" ? "#f0fdf4" : si.impact === "Adverse" ? "#fef2f2" : "#EEF2F7";
              return (
                <div key={i} style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "10px 14px", background: "#EEF2F7", borderRadius: 6, marginBottom: 8 }}>
                  <div style={{ flexShrink: 0, fontWeight: 700, fontSize: 12, minWidth: 100 }}>{si.type}</div>
                  <div style={{ flexShrink: 0, fontSize: 12, color: "#5b6b80", minWidth: 80 }}>{si.proximity}</div>
                  <div style={{ flexShrink: 0, background: impactBg, color: impactColor, borderRadius: 4, padding: "2px 8px", fontSize: 11, fontWeight: 700 }}>{si.impact}</div>
                  {si.description ? <div style={{ fontSize: 12.5, color: "#5b6b80" }}>{si.description}</div> : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      <div style={section}>
        <h3 style={sectionTitle}>Market Conditions</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          {Object.entries(result.marketConditions || {}).map(function (entry) { return kv(entry[0], entry[1]); })}
        </div>
      </div>

      <div style={section}>
        <h3 style={sectionTitle}>Appraiser Information</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          {Object.entries(result.appraiser || {}).map(function (entry) { return kv(entry[0], entry[1]); })}
        </div>
      </div>

      <div style={{ ...section, pageBreakBefore: "always" }}>
        <h3 style={{ ...sectionTitle, marginBottom: 4 }}>Review Flags</h3>
        {isLocalPdf(result) ? <LocalPdfRiskFindings result={result} /> : <>
        <p style={{ color: "#94a3b8", fontSize: 12, margin: "0 0 16px" }}>Contextual notes. The Risk Score is calculated separately from the red/yellow field differences in Compare Homes.</p>
        {sortedFlags.length === 0 ? (
          <div style={{ textAlign: "center", padding: 32, color: "#16a34a", fontWeight: 600 }}>No flags found, appraisal looks clean!</div>
        ) : (
          sortedFlags.map(function (f, i) {
            var sev = normalizeFlagSeverity(f.severity);
            var bg = "rgba(13,148,136,0.08)";
            if (sev === "high") bg = "#fef2f2";
            else if (sev === "medium") bg = "#fffbeb";
            return (
              <div key={i} style={{ display: "flex", gap: 12, padding: 14, borderRadius: 8, marginBottom: 8, background: bg, borderLeft: "4px solid " + sevColor(sev) }}>
                <div style={{ fontWeight: 700, color: sevColor(sev), minWidth: 60, fontSize: 12, textTransform: "uppercase", paddingTop: 2 }}>{sev}</div>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 2 }}>{flagDisplayTitle(f)}</div>
                  <div style={{ color: "#5b6b80", fontSize: 13 }}>{flagDisplayMessage(f)}</div>
                </div>
              </div>
            );
          })
        )}</>}
      </div>

      {(function () {
        if (isLocalPdf(result)) return <div style={section}><LocalPdfFairHousingPending /></div>;
        var ba = result.biasAnalysis;
        if (!ba) return null;
        var levelBg = "#f0fdf4", levelColor = "#166534", levelLabel = "No Concerns Found";
        if (ba.riskLevel === "low") { levelBg = "#fefce8"; levelColor = "#854d0e"; levelLabel = "Low Concern"; }
        else if (ba.riskLevel === "medium") { levelBg = "#fffbeb"; levelColor = "#92400e"; levelLabel = "Medium Concern"; }
        else if (ba.riskLevel === "high") { levelBg = "#fef2f2"; levelColor = "#991b1b"; levelLabel = "High Concern"; }
        return (
          <div style={section}>
            <h3 style={{ ...sectionTitle, marginBottom: 4 }}>Fair Housing Language Review</h3>
            <p style={{ color: "#94a3b8", fontSize: 12, margin: "0 0 16px" }}>
              Identifies potential Fair Housing review issues in narrative text. Existing deterministic Fair Housing weights contribute to the Risk Score; a flag is not a finding of discrimination. Verify the source text and context using independent professional judgment.
            </p>
            <div style={{ display: "inline-block", background: levelBg, color: levelColor, padding: "6px 14px", borderRadius: 6, fontWeight: 700, fontSize: 13, marginBottom: 16 }}>
              {levelLabel}
            </div>
            {ba.summary ? <p style={{ color: "#5b6b80", lineHeight: 1.7, margin: "0 0 18px" }}>{ba.summary}</p> : null}
            <div className="fh-disclosure" style={{ background: "rgba(13,148,136,0.1)", border: "1px solid rgba(13,148,136,0.3)", borderRadius: 6, padding: "10px 14px", fontSize: 11.5, color: "#7a5c1e", lineHeight: 1.6, marginBottom: 18 }}>
              This result reflects only that CompCheck's defined term and pattern list did not match the narrative text provided — it is not a certification or legal determination of Fair Housing Act compliance and does not substitute for review by qualified legal counsel or a compliance professional. See the AI & Fair Housing Disclaimer for the full disclosure.
            </div>
            {ba.findings && ba.findings.length > 0 ? (
              <div>
                <h4 style={{ margin: "0 0 10px", color: "#0F1B2E", fontSize: 13.5 }}>Flagged Language</h4>
                {ba.findings.map(function (f, i) {
                  return (
                    <div key={i} style={{ background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 8, padding: 14, marginBottom: 10 }}>
                      <div style={{ fontStyle: "italic", color: "#78350f", fontSize: 13.5, marginBottom: 6 }}>"{f.quote}"</div>
                      {f.source && <div style={{ fontSize: 12, marginBottom: 6 }}>Source: {f.source}{f.evidence?.sourcePath ? " · " + f.evidence.sourcePath : ""}</div>}
                      <div style={{ fontWeight: 700, fontSize: 11.5, color: "#92400e", textTransform: "uppercase", marginBottom: 4 }}>{f.category}</div>
                      <div style={{ color: "#5b6b80", fontSize: 13 }}>{f.explanation}</div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ textAlign: "center", padding: 24, color: "#16a34a", fontWeight: 600 }}>No concerning language found in the narrative sections.</div>
            )}
          </div>
        );
      })()}

      <div style={{ marginTop: 30, paddingTop: 14, borderTop: "1px solid #D8DEE7", fontSize: 10.5, color: "#94a3b8", textAlign: "center" }}>
        {isLocalPdf(result) ? "Local deterministic extraction and preliminary checks may contain errors. Always independently verify the original report before relying on them." : "AI-generated analysis is a decision-support aid only and may contain errors. Always independently verify results before relying on them."}
      </div>
    </div>
  );
}

