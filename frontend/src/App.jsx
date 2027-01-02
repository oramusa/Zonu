import LocalPdfReviewPanel from "./LocalPdfReviewPanel";
import { LOCAL_CHECKS, localComparableCoverage } from "./localPdfCoverage";
import { comparableDiscrepancies, formatDiscrepancyValue } from "./localPdfDiscrepancies";
import { LocalPdfRiskFindings, LocalPdfFairHousingPending } from "./LocalPdfRiskReview";
import { isLocalPdf, FIELD_GROUPS, FIELD_TOOLTIPS, parseDollar, parseSqft, recFromScore, diffLevel, buildSubjectValues, getAllFields, computeCompScore, scoreColor, sevColor, normalizeFlagSeverity, flagDisplayTitle, flagDisplayMessage, recBadge, computeScore, plainLanguageSummary, plainLanguageIcon } from "./reportHelpers";
import FieldLabel from "./FieldLabel";
import { kv, kvTip } from "./reportCells";
import React, { useState, useCallback, useEffect } from "react";
import ConnectionsTab from "./ConnectionsTab";
import TeamsTab from "./TeamsTab";
import AccountTab from "./AccountTab";
import BulkUploadTab from "./BulkUploadTab";
import BatchResultsPanel from "./BatchResultsPanel";
import CapacityModal from "./CapacityModal";
import { PolicyContextForm, PolicyReviewPanel } from "./PolicyReview";
import { colors, fonts, radius, pageBg, btnPrimary, btnGhost, headingMono } from "./theme";

function fmtDollar(n) {
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (n >= 1000) return "$" + (n / 1000).toFixed(0) + "K";
  return n ? ("$" + n) : "—";
}

// Mirrors backend/src/passwordPolicy.js's rules, for live feedback as the
// user types. The backend remains the source of truth / final enforcement —
// this is purely a UI checklist so requirements aren't just static text the
// user has to re-read after a failed submit.
function getPasswordChecks(password, email) {
  var pw = password || "";
  var hasLower = /[a-z]/.test(pw);
  var hasUpper = /[A-Z]/.test(pw);
  var hasDigit = /[0-9]/.test(pw);
  var hasSymbol = /[^a-zA-Z0-9]/.test(pw);
  var classesPresent = [hasLower, hasUpper, hasDigit, hasSymbol].filter(function (b) { return b; }).length;

  var checks = [
    { label: "12-72 characters", met: pw.length >= 12 && pw.length <= 72 },
    { label: "At least 3 of: lowercase, uppercase, numbers, symbols", met: classesPresent >= 3 },
  ];

  var localPart = email ? email.split("@")[0].toLowerCase() : "";
  if (localPart.length >= 4) {
    checks.push({ label: "Doesn't contain your email address", met: pw.length > 0 && !pw.toLowerCase().includes(localPart) });
  }

  return checks;
}

function PasswordChecklist(props) {
  var checks = getPasswordChecks(props.password, props.email);
  return (
    <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 3 }}>
      {checks.map(function (c, i) {
        return (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600, color: c.met ? "#16A34A" : "#DC2626" }}>
            <span style={{ fontSize: 13 }}>{c.met ? "✓" : "✗"}</span>
            <span>{c.label}</span>
          </div>
        );
      })}
    </div>
  );
}

function EyeIcon(props) {
  var open = props.open;
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {open ? (
        <>
          <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" />
          <circle cx="12" cy="12" r="3" />
        </>
      ) : (
        <>
          <path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a20.3 20.3 0 0 1 4.22-5.06M9.9 4.24A10.94 10.94 0 0 1 12 5c7 0 11 7 11 7a20.27 20.27 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
          <line x1="1" y1="1" x2="23" y2="23" />
        </>
      )}
    </svg>
  );
}

function PasswordInput(props) {
  return (
    <div style={{ position: "relative" }}>
      <input
        type={props.visible ? "text" : "password"}
        value={props.value}
        onChange={props.onChange}
        placeholder={props.placeholder || ""}
        autoComplete={props.autoComplete}
        style={Object.assign({}, props.style, { paddingRight: 40 })}
      />
      <button
        type="button"
        onClick={props.onToggle}
        tabIndex={-1}
        aria-label={props.visible ? "Hide password" : "Show password"}
        style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", padding: 0, margin: 0, cursor: "pointer", color: "#5b6b80", display: "flex", alignItems: "center" }}
      >
        <EyeIcon open={props.visible} />
      </button>
    </div>
  );
}

// Turns a caught fetch-chain error into an accurate, user-facing message.
// `response` should be the Response object captured from the fetch's first
// .then() — if that never ran, fetch() itself rejected before any HTTP
// response came back, which is the ONLY case that actually means "the
// server is unreachable." If we have a response, the server responded fine;
// the failure happened parsing/handling that response instead, so telling
// the user "is the backend running?" would be actively wrong.
function describeFetchError(err, response) {
  if (!response) {
    return "Could not reach the server. Check your connection and that the backend is running, then try again.";
  }
  if (!response.ok) {
    return "The server returned an error (status " + response.status + "). Please try again in a moment.";
  }
  return "Received an unexpected response from the server. Please try again.";
}

var BR = radius;

export function CompareTable(props) {
  var result = props.result;
  var localPdf = isLocalPdf(result);
  var printMode = !!props.printMode; // static PDF: always-expanded, no fullscreen, no scroll-clipping
  var comps = (result.salesComparison && result.salesComparison.comps) || [];
  // Real backend scoreDetail (subjectValues/compScores/flags) — see the
  // "FALLBACK-ONLY SCORING LOGIC" comment above FIELD_GROUPS. Falls back to
  // a local recompute only if a result somehow lacks _scoreDetail entirely.
  var scoreDetail = result._scoreDetail || computeScore(result);
  var sv = scoreDetail.subjectValues || buildSubjectValues(result);
  var compScoresList = scoreDetail.compScores || [];
  var preliminary = localPdf && scoreDetail.preliminary === true;
  const coverages = localPdf ? comps.map(c => localComparableCoverage(result,c)) : [];
  const riskLabels = {major:"Major",minor:"Minor",checked:"Checked", "not-assessed":"Not assessed"};
  const riskKeys = new Set(LOCAL_CHECKS.map(check=>check.key));
  var av = (result.salesComparison && result.salesComparison.appraisedValue) || "";
  var gl = (result.siteAndImprovements && result.siteAndImprovements.grossLivingArea) || "";
  var groups = localPdf ? FIELD_GROUPS.map(function(g) {
    var fields = g.fields.slice();
    if (g.group === "Transaction Info") fields.unshift({key:"proximity",label:"Proximity to Subject"});
    if (g.group === "Location & Site") {
      fields = fields.filter(f => !["interiorQuality","exteriorQuality","interiorCondition","exteriorCondition","feeSimple"].includes(f.key));
      var idx = fields.findIndex(f => f.key === "actualAge");
      fields.splice(idx, 0, {key:"qualityOfConstruction",label:"Quality of Construction"}, {key:"condition",label:"Condition"});
      fields = fields.map(f => f.key === "leasehold" ? {...f,label:"Leasehold / Fee Simple"} : f);
    }
    return {...g, fields};
  }) : FIELD_GROUPS;
  var allFields = getAllFields();

  var priceValues = [localPdf ? 0 : parseDollar(av)];
  comps.forEach(function (c) { priceValues.push(parseDollar(c.salePrice)); });
  var maxP = Math.max.apply(null, priceValues);

  var glaValues = [parseSqft(gl)];
  comps.forEach(function (c) { glaValues.push(parseSqft(c.grossLivingArea)); });
  var maxG = Math.max.apply(null, glaValues);

  // Hooks must run unconditionally (rules of hooks) — printMode just
  // overrides the READ value below, always showing charts expanded and
  // never entering fullscreen, without skipping the useState calls.
  var chartsOpenState = useState(false);
  var chartsOpen = printMode ? true : chartsOpenState[0];
  var setChartsOpen = chartsOpenState[1];

  var fullscreenState = useState(false);
  var isFullscreen = printMode ? false : fullscreenState[0];
  var setIsFullscreen = fullscreenState[1];

  var priceRows = [{ label: "Subject", value: localPdf ? 0 : parseDollar(av), sub: true }];
  comps.forEach(function (c, i) {
    priceRows.push({ label: "Comp " + (c.compNumber || (i + 1)), value: parseDollar(c.salePrice), sub: false });
  });

  var glaRows = [{ label: "Subject", value: parseSqft(gl), sub: true }];
  comps.forEach(function (c, i) {
    glaRows.push({ label: "Comp " + (c.compNumber || (i + 1)), value: parseSqft(c.grossLivingArea), sub: false });
  });

  return (
    <div>
      {printMode ? null : (
      <button onClick={function () { setChartsOpen(!chartsOpen); }} style={{ display: "flex", alignItems: "center", gap: 8, background: "#EEF2F7", border: "1px solid #D8DEE7", borderRadius: 8, padding: "10px 14px", marginBottom: chartsOpen ? 14 : 18, cursor: "pointer", width: "100%", textAlign: "left", fontWeight: 600, fontSize: 13, color: "#5b6b80" }}>
        <span style={{ transform: chartsOpen ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 0.15s", display: "inline-block", fontSize: 11 }}>▶</span>
        Price & Size Charts {chartsOpen ? "" : "(tap to view)"}
      </button>
      )}

      {chartsOpen && maxP > 0 ? (
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 700, fontSize: 13, color: "#0F1B2E", marginBottom: 10 }}>Sale Price Comparison</div>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: 100, padding: "0 4px" }}>
            {priceRows.map(function (p, i) {
              var h = maxP > 0 ? (p.value / maxP) * 75 : 0;
              if (h < 4) h = 4;
              if (p.value <= 0) return null;
              return (
                <div key={i} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
                  <div style={{ fontSize: 9.5, fontWeight: 700, color: p.sub ? "#0D9488" : "#0F1B2E", textAlign: "center" }}>{fmtDollar(p.value)}</div>
                  <div style={{ width: "100%", height: h, background: p.sub ? "#0D9488" : "#64748b", borderRadius: "3px 3px 0 0" }}></div>
                  <div style={{ fontSize: 9.5, fontWeight: p.sub ? 700 : 500, color: p.sub ? "#0D9488" : "#5b6b80", textAlign: "center" }}>{p.label}</div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {chartsOpen && maxG > 0 ? (
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 700, fontSize: 13, color: "#0F1B2E", marginBottom: 8 }}>Gross Living Area</div>
          {glaRows.map(function (p, i) {
            var pct = maxG > 0 ? (p.value / maxG) * 100 : 0;
            if (p.value <= 0) return null;
            return (
              <div key={i} style={{ marginBottom: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 2 }}>
                  <span style={{ fontWeight: p.sub ? 700 : 500, color: p.sub ? "#0D9488" : "#5b6b80" }}>{p.label}</span>
                  <span style={{ fontWeight: 600 }}>{p.value.toLocaleString()} sq ft</span>
                </div>
                <div style={{ background: "#D8DEE7", borderRadius: 4, height: 8 }}>
                  <div style={{ width: pct + "%", height: "100%", background: p.sub ? "#0D9488" : "#64748b", borderRadius: 4 }}></div>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {renderCompareBox(false)}

      {!printMode && isFullscreen ? (
        <div
          onClick={function () { setIsFullscreen(false); }}
          style={{ position: "fixed", inset: 0, background: "rgba(15,27,46,0.75)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}
        >
          <div onClick={function (e) { e.stopPropagation(); }} style={{ background: "#fff", borderRadius: 10, width: "96vw", maxWidth: 1900, maxHeight: "94vh", display: "flex", flexDirection: "column", overflow: "hidden", boxShadow: "0 20px 60px rgba(0,0,0,0.35)" }}>
            {renderCompareBox(true)}
          </div>
        </div>
      ) : null}

      {localPdf ? <div style={{marginTop:8,fontSize:11.5,color:"#64748b"}}>{preliminary ? 'Preliminary checks: Major / Minor = internal thresholds exceeded; Checked = no threshold exceeded; Not assessed = no verified assessment. Other rows are source values only. Checked does not mean compliant. No overall risk score.' : 'Source values only — risk checks not assessed.'} Source mismatch labels indicate extraction arithmetic requiring review, not risk findings.</div> : <div style={{ marginTop: 8, display: "flex", gap: 16, flexWrap: "wrap", fontSize: 11.5, color: "#64748b" }}>
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: "#fecaca", display: "inline-block" }}></span> More than 10% difference</span>
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: "#fde68a", display: "inline-block" }}></span> Differs from subject</span>
      </div>}
    </div>
  );

  function displayValue(v, key) {
    if (!localPdf || v == null || v === "—" || !/^-?\d+(?:\.\d+)?$/.test(String(v))) return v;
    var n = Number(v);
    if (!Number.isFinite(n)) return v;
    if (["salePrice","adjustedValue","netAdjustment","pricePerSqft","timeAdjustment"].includes(key)) {
      return n.toLocaleString("en-US", {style:"currency",currency:"USD",minimumFractionDigits:key === "pricePerSqft" ? 2 : 0,maximumFractionDigits:2});
    }
    if (["netAdjustmentPct","grossAdjustmentPct"].includes(key)) return n.toFixed(1) + "%";
    if (["site","grossLivingArea"].includes(key)) return n.toLocaleString("en-US") + " sq ft";
    return v;
  }

  function renderCompareBox(big) {
    return (
      <div style={{ border: "1px solid #D8DEE7", borderRadius: 8, overflow: printMode ? "visible" : "hidden" }}>
        {printMode ? null : (
        <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", padding: "6px 8px", background: "#EEF2F7", borderBottom: "1px solid #D8DEE7" }}>
          <button
            onClick={function () { setIsFullscreen(!big); }}
            title={big ? "Exit full screen" : "Open full screen"}
            style={{ display: "flex", alignItems: "center", gap: 6, background: "#fff", border: "1px solid #D8DEE7", borderRadius: 6, padding: "5px 10px", fontWeight: 600, fontSize: 11.5, color: "#5b6b80", cursor: "pointer" }}
          >
            <span style={{ fontSize: 13 }}>{big ? "✕" : "⛶"}</span>
            {big ? "Close" : "Full Screen"}
          </button>
        </div>
        )}
        <div style={{ overflow: printMode ? "visible" : "auto", maxHeight: printMode ? "none" : (big ? "calc(94vh - 46px)" : "calc(100vh - 180px)"), minHeight: (printMode || big) ? undefined : "500px" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, tableLayout: "fixed", minWidth: printMode ? 600 : Math.max(600, 170 + (comps.length + 1) * 140) }}>
            <thead style={{ position: "sticky", top: 0, zIndex: 3 }}>
              <tr>
                <th style={{ background: "#0F1B2E", color: "#fff", padding: big ? "6px 14px" : "11px 14px", textAlign: "left", width: 170, position: "sticky", left: 0, fontWeight: 600, borderRight: "1px solid #2d4361" }}>Field</th>
                <th style={{ background: "#0D9488", color: "#fff", padding: big ? "6px 14px" : "11px 14px", textAlign: "center", minWidth: 110 }}>
                  <div style={{ fontWeight: 700 }}>Subject</div>
                  <div style={{ fontSize: 10.5, opacity: 0.9 }}>{localPdf ? (result.subject?.address || "") : ((result.subject && result.subject.address) || "").split(",")[0]}</div>
                </th>
                {comps.map(function (c, i) {
                  var coverage = coverages[i];
                  var compResult = localPdf ? null : (compScoresList[i] || computeCompScore(c, sv, allFields));
                  const majorCount = coverage ? Object.values(coverage.states).filter(s=>s==="major").length : 0;
                  const minorCount = coverage ? Object.values(coverage.states).filter(s=>s==="minor").length : 0;
                  return (
                    <th key={i} style={{ background: "#1e3a56", color: "#fff", padding: big ? "6px 14px" : "11px 14px", textAlign: "center", minWidth: 110, fontWeight: 600 }}>
                      <div style={{ display: big ? "flex" : "block", alignItems: "center", justifyContent: "center", gap: 8, flexWrap: "wrap" }}>
                        <div style={{ fontWeight: 700 }}>Comp #{c.compNumber || (i + 1)}</div>
                        <div style={{ fontSize: 10.5, opacity: 0.75 }}>{localPdf ? (c.address || "") : (c.address || "").split(",")[0]}</div>
                        {c.page && !big ? <div style={{ fontSize: 9.5, opacity: 0.55, marginTop: 2 }}>{localPdf ? "Page " + c.page : c.page}</div> : null}
                        {localPdf ? <div style={{fontSize:10,marginTop:4,color:"#e2e8f0"}} data-comp-coverage={c.compNumber ?? ""}>{coverage ? coverage.checked.length + " / " + LOCAL_CHECKS.length + " assessed" : "Coverage unavailable"}</div> : null}
                        {localPdf && (majorCount || minorCount) ? <div style={{display:"flex",justifyContent:"center",gap:4,marginTop:3,fontSize:10}}>
                          {majorCount > 0 ? <span style={{background:"#fecaca",color:"#7f1d1d",padding:"1px 5px",borderRadius:4}}>{majorCount} major</span> : null}
                          {minorCount > 0 ? <span style={{background:"#fde68a",color:"#78350f",padding:"1px 5px",borderRadius:4}}>{minorCount} minor</span> : null}
                        </div> : null}
                        {!localPdf && compResult.total > 0 ? (
                          <div style={{ marginTop: big ? 0 : 6, display: "flex", flexDirection: big ? "row" : "column", alignItems: "center", gap: big ? 6 : 3 }}>
                            <div style={{ fontSize: big ? 12 : 15, fontWeight: 800, color: scoreColor(compResult.score) }}>{compResult.score}</div>
                            {!big ? <div style={{ fontSize: 9, opacity: 0.65 }}>risk score</div> : null}
                            <div style={{ display: "flex", justifyContent: "center", gap: 6, fontSize: 10 }}>
                              {compResult.red > 0 ? <span style={{ background: "#fecaca", color: "#7f1d1d", padding: "1px 6px", borderRadius: 4, fontWeight: 700 }}>{compResult.red}</span> : null}
                              {compResult.yellow > 0 ? <span style={{ background: "#fde68a", color: "#78350f", padding: "1px 6px", borderRadius: 4, fontWeight: 700 }}>{compResult.yellow}</span> : null}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {groups.map(function (grp) {
                var group = grp.group;
                var fields = grp.fields;
                return (
                  <React.Fragment key={group}>
                    <tr>
                      <td colSpan={2 + comps.length} style={{ background: "#EEF2F7", padding: "6px 14px", fontWeight: 700, fontSize: 10.5, color: "#64748b", textTransform: "uppercase", letterSpacing: "0.06em" }}>{group}</td>
                    </tr>
                    {fields.map(function (f, ri) {
                      var s = sv[f.key] ?? "—";
                      return (
                        <tr key={f.key} style={{ background: ri % 2 === 0 ? "#fff" : "#fafbfc" }}>
                          <td style={{ padding: "9px 14px", fontWeight: 600, color: "#5b6b80", background: ri % 2 === 0 ? "#EEF2F7" : "#EEF2F7", position: "sticky", left: 0, borderRight: "1px solid #D8DEE7", fontSize: 12, overflow: "visible" }}>
                            <FieldLabel label={f.label} tooltip={FIELD_TOOLTIPS[f.key]} />
                          </td>
                          <td style={{ padding: "9px 14px", textAlign: "center", fontWeight: 700, color: "#0D9488", background: "rgba(13,148,136,0.08)", borderRight: "1px solid #D8DEE7" }}>{displayValue(s, f.key)}</td>
                          {comps.map(function (c, ci) {
                            var v = (localPdf && f.key === 'pricePerSqft' ? c.pricePerSqFt : c[f.key]) ?? "—";
                            // Local-only statuses come from saved, identified
                            // backend coverage, never client-side inference.
                            var compFlags = compScoresList[ci] && compScoresList[ci].flags;
                            var maj, minr;
                            var riskState = null;
                            if (localPdf) {
                              riskState = riskKeys.has(f.key) ? (coverages[ci]?.states[f.key] || "not-assessed") : null;
                              maj = riskState === "major";
                              minr = riskState === "minor";
                            } else if (compFlags) {
                              var matchedFlag = compFlags.find(function (fl) { return fl.fieldKey === f.key; });
                              maj = !!matchedFlag && matchedFlag.severity === "red";
                              minr = !!matchedFlag && matchedFlag.severity === "yellow";
                            } else {
                              var l = diffLevel(v, s, f.key);
                              maj = l === "major";
                              minr = l === "minor";
                            }
                            var bg = "transparent";
                            if (maj) bg = "#fef2f2";
                            else if (minr) bg = "#fffbeb";
                            var discrepancies = localPdf ? comparableDiscrepancies(result, c.compNumber, f.key) : [];
                            var color = "#0F1B2E";
                            if (maj) color = "#b91c1c";
                            else if (minr) color = "#92400e";
                            return (
                              <td key={ci} title={riskState ? String(v) + " — " + riskLabels[riskState] : v}
                                data-risk-state={riskState || undefined} data-risk-field={riskState ? f.key : undefined}
                                data-risk-comp={riskState ? c.compNumber : undefined} style={{
                                padding: "9px 14px",
                                textAlign: "center",
                                background: bg,
                                color: color,
                                fontWeight: (maj || minr) ? 600 : 400,
                                borderRight: ci < comps.length - 1 ? "1px solid #EEF2F7" : "none",
                                maxWidth: 160,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: discrepancies.length ? "normal" : "nowrap"
                              }}>{displayValue(v, f.key)}
                                {riskState ? <div style={{fontSize:10,lineHeight:1.2,marginTop:2,fontWeight:500,color:maj?"#b91c1c":minr?"#92400e":riskState==="checked"?"#334155":"#64748b"}}>{riskLabels[riskState]}</div> : null}
                                {discrepancies.map((issue,i) => {
                                  const percent = f.key === "grossAdjustmentPct";
                                  return <div key={i} data-source-mismatch={issue.code} data-comp-number={c.compNumber}
                                    style={{marginTop:4,padding:4,border:"1px solid #94a3b8",borderRadius:4,color:"#334155",background:"#f8fafc",fontSize:10,lineHeight:1.4,fontWeight:400,overflowWrap:"anywhere"}}>
                                    <strong>Source mismatch{issue.page != null ? " · Page " + issue.page : ""}</strong>
                                    <div>Expected: {formatDiscrepancyValue(issue.calculated,percent)}</div>
                                    <div>Reported: {formatDiscrepancyValue(issue.printed,percent)}</div>
                                    <div>Difference: {formatDiscrepancyValue(issue.difference,percent,true)}</div>
                                  </div>;
                                })}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }
}

function ResultView(props) {
  var result = props.result;
  var activeTab = props.activeTab;
  var setActiveTab = props.setActiveTab;
  var tabs = props.tabs;
  var onReset = props.onReset;
  var apiFetch = props.apiFetch;
  var analysisId = props.analysisId;
  var sd = result._scoreDetail;
  var recParts = recBadge(result.recommendation);
  var recBg = recParts[0], recFg = recParts[1], recLabel = recParts[2];
  var [showDetails, setShowDetails] = useState(false);

  var [downloading, setDownloading] = useState(false);
  var [downloadError, setDownloadError] = useState(null);

  function downloadReport() {
    if (!analysisId || !apiFetch || downloading) return;
    setDownloading(true);
    setDownloadError(null);
    apiFetch("/history/" + analysisId + "/export", { method: "POST" })
      .then(function (r) {
        if (!r.ok) {
          return r.json().then(function (data) { throw new Error(data.error || "Could not generate report."); });
        }
        return r.blob();
      })
      .then(function (blob) {
        var url = window.URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = "appraisal-report-" + analysisId + ".pdf";
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
      })
      .catch(function (e) { setDownloadError(e.message || "Could not generate report."); })
      .finally(function () { setDownloading(false); });
  }

  var sortedFlags = (result.flags || []).slice().sort(function (a, b) {
    var order = ["high", "medium", "low"];
    return order.indexOf(normalizeFlagSeverity(a.severity)) - order.indexOf(normalizeFlagSeverity(b.severity));
  });

  var headlineBg = "#fef2f2";
  var headlineBorder = "#fecaca";
  var headlineColor = "#991b1b";
  if (result.recommendation === "approve") {
    headlineBg = "#f0fdf4"; headlineBorder = "#bbf7d0"; headlineColor = "#166534";
  } else if (result.recommendation === "review") {
    headlineBg = "#fffbeb"; headlineBorder = "#fde68a"; headlineColor = "#92400e";
  }

  return (
    <div>
      <PolicyReviewPanel result={result} />
      <LocalPdfReviewPanel result={result} />
      <div style={{ background: headlineBg, border: "1px solid " + headlineBorder, borderRadius: 10, padding: "18px 22px", marginBottom: 18, display: "flex", alignItems: "flex-start", gap: 14 }}>
        <div style={{ fontSize: 26, lineHeight: 1 }}>{plainLanguageIcon(result.recommendation)}</div>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: headlineColor, marginBottom: 4 }}>{plainLanguageSummary(result)}</div>
          <div style={{ fontSize: 13, color: "#5b6b80" }}>
            {(result.subject && result.subject.address) || ""}{(result.subject && result.subject.city) ? (", " + result.subject.city) : ""}
            {(result.salesComparison && result.salesComparison.appraisedValue) ? (" · Appraised at " + result.salesComparison.appraisedValue) : ""}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
          {analysisId && apiFetch ? (
            <button onClick={downloadReport} disabled={downloading} style={{ background: "#0F1B2E", border: "1px solid #0F1B2E", borderRadius: 6, padding: "7px 14px", fontWeight: 600, fontSize: 12.5, color: "#fff", cursor: downloading ? "default" : "pointer", whiteSpace: "nowrap", opacity: downloading ? 0.7 : 1 }}>
              {downloading ? "Generating…" : "Download Report"}
            </button>
          ) : null}
          <button onClick={function () { setShowDetails(!showDetails); }} style={{ background: "#fff", border: "1px solid " + headlineBorder, borderRadius: 6, padding: "7px 14px", fontWeight: 600, fontSize: 12.5, color: headlineColor, cursor: "pointer", whiteSpace: "nowrap" }}>
            {showDetails ? "Hide details" : "Show details"}
          </button>
        </div>
      </div>
      {downloadError ? (
        <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 6, padding: "10px 14px", marginBottom: 18, color: "#991b1b", fontSize: 12.5 }}>{downloadError}</div>
      ) : null}

      {showDetails ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 14, marginBottom: 22 }}>
          <div style={{ background: "#fff", borderRadius: 8, padding: 22, textAlign: "center", border: "1px solid #D8DEE7" }}>
            <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 8, fontWeight: 600, letterSpacing: "0.04em" }}>RISK SCORE</div>
            <div style={{ fontSize: 38, fontWeight: 700, color: scoreColor(result.qualityScore) }}>{result.qualityScore == null ? "Not Scored" : result.qualityScore}</div>
            <div style={{ fontSize: 12, color: "#94a3b8" }}>{result.qualityScore == null ? "Risk assessment pending" : "average across comps · 0 = lowest risk"}</div>
            {sd && sd.compScores && sd.compScores.length > 0 ? (
              <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 8, lineHeight: 1.6, borderTop: "1px solid #EEF2F7", paddingTop: 8, textAlign: "left" }}>
                {sd.compScores.map(function (cs, i) {
                  return (
                    <div key={i} style={{ display: "flex", justifyContent: "space-between", marginBottom: 2 }}>
                      <span>Comp {cs.compNumber}</span>
                      <span style={{ fontWeight: 700, color: scoreColor(cs.score) }}>{cs.total > 0 ? cs.score : "—"}</span>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
          <div style={{ background: "#fff", borderRadius: 8, padding: 22, textAlign: "center", border: "1px solid #D8DEE7" }}>
            <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 8, fontWeight: 600, letterSpacing: "0.04em" }}>RECOMMENDATION</div>
            <div style={{ background: recBg, color: recFg, display: "inline-block", padding: "7px 16px", borderRadius: BR, fontWeight: 700, fontSize: 14 }}>{result.qualityScore == null ? "Review Required" : recLabel}</div>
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
      ) : null}

      {result.salesComparison && result.salesComparison.appraisedValue ? (
        <div style={{ background: "#0F1B2E", borderRadius: 8, padding: "18px 26px", marginBottom: 22, color: "#fff", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, borderLeft: "4px solid #0D9488" }}>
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

      <div style={{ display: "flex", gap: 4, marginBottom: 18, flexWrap: "wrap", borderBottom: "1px solid #D8DEE7" }}>
        {/* costApproach is appended here, not in the shared `tabs` prop
            (still a single static list threaded through every ResultView
            caller — Single Upload, Batch Mode, History, Bulk sub-zip
            results) — most results (any AI/PDF-originated one, and most
            UAD ones) have no Cost Approach section at all, so this tab
            only appears for the specific result currently being viewed,
            re-evaluated on every render since ResultView already re-runs
            per result when paging through Previous/Next. */}
        {tabs.concat(result.costApproach ? ["costApproach"] : []).map(function (t) {
          var label;
          if (t === "flags") label = "Flags (" + (result.flags || []).length + ")";
          else if (t === "comps") label = "Compare Homes";
          else if (t === "bias") label = "Fair Housing";
          else if (t === "costApproach") label = "Cost Approach";
          else label = t.charAt(0).toUpperCase() + t.slice(1);
          var biasLevel = result.biasAnalysis ? result.biasAnalysis.riskLevel : null;
          var showBiasDot = t === "bias" && ["low", "medium", "high"].includes(biasLevel);
          return (
            <button key={t} onClick={function () { setActiveTab(t); }} style={{ padding: "10px 16px", border: "none", borderBottom: activeTab === t ? "2px solid #0D9488" : "2px solid transparent", cursor: "pointer", fontWeight: 600, fontSize: 13, background: "transparent", color: activeTab === t ? "#0F1B2E" : "#64748b", marginBottom: "-1px", position: "relative" }}>
              {label}
              {showBiasDot ? (
                <span style={{ position: "absolute", top: 2, right: 2, width: 7, height: 7, borderRadius: "50%", background: biasLevel === "high" ? "#dc2626" : biasLevel === "medium" ? "#d97706" : "#ca8a04" }}></span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div style={{ background: "#fff", borderRadius: 8, padding: activeTab === "comps" ? "14px" : "22px", border: "1px solid #D8DEE7" }}>
        {activeTab === "summary" ? (
          <div>
            <h3 style={{ margin: "0 0 12px", color: "#0F1B2E" }}>Quality Summary</h3>
            <p style={{ color: "#5b6b80", lineHeight: 1.7, margin: "0 0 20px" }}>{result.qualitySummary}</p>
            <h3 style={{ margin: "0 0 12px", color: "#0F1B2E" }}>Key Details</h3>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              {kv("Borrower", result.subject ? result.subject.borrower : null)}
              {kv("Lender", result.subject ? result.subject.lender : null)}
              {kv("Effective Date", result.appraiser ? result.appraiser.effectiveDate : null)}
              {kv("Year Built", result.siteAndImprovements ? result.siteAndImprovements.yearBuilt : null)}
              {kvTip("GLA", result.siteAndImprovements ? result.siteAndImprovements.grossLivingArea : null, "GLA stands for Gross Living Area, the total finished square footage of the home, not counting the basement.")}
              {kvTip("Condition", result.siteAndImprovements ? result.siteAndImprovements.condition : null, "The home's physical condition (e.g. updated, needs repair).")}
              {kv("Bedrooms", result.siteAndImprovements ? result.siteAndImprovements.bedrooms : null)}
              {kv("Bathrooms", result.siteAndImprovements ? result.siteAndImprovements.bathrooms : null)}
            </div>
          </div>
        ) : null}
        {activeTab === "property" ? (
          <div>
            <h3 style={{ margin: "0 0 16px", color: "#0F1B2E" }}>Subject Property</h3>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 20 }}>
              {Object.entries(result.subject || {}).map(function (entry) { return kv(entry[0], entry[1]); })}
            </div>
            <h3 style={{ margin: "0 0 16px", color: "#0F1B2E" }}>Site & Improvements</h3>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              {Object.entries(result.siteAndImprovements || {})
                // manufacturedHome/siteInfluences are nested object/array
                // values, not flat scalars — this generic kv() loop can't
                // render them (would show "[object Object]"); they get
                // their own subsections below instead.
                .filter(function (entry) { return entry[0] !== "manufacturedHome" && entry[0] !== "siteInfluences"; })
                .map(function (entry) { return kv(entry[0], entry[1]); })}
            </div>
            {result.siteAndImprovements && result.siteAndImprovements.manufacturedHome ? (function () {
              var mh = result.siteAndImprovements.manufacturedHome;
              return (
                <div>
                  <h3 style={{ margin: "20px 0 16px", color: "#0F1B2E" }}>Manufactured Home</h3>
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
                <h3 style={{ margin: "20px 0 16px", color: "#0F1B2E" }}>Site Influences</h3>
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
        ) : null}
        {activeTab === "market" ? (
          <div>
            <h3 style={{ margin: "0 0 16px", color: "#0F1B2E" }}>Market Conditions</h3>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              {Object.entries(result.marketConditions || {}).map(function (entry) { return kv(entry[0], entry[1]); })}
            </div>
          </div>
        ) : null}
        {activeTab === "comps" ? <CompareTable result={result} /> : null}
        {activeTab === "appraiser" ? (
          <div>
            <h3 style={{ margin: "0 0 16px", color: "#0F1B2E" }}>Appraiser Information</h3>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              {Object.entries(result.appraiser || {}).map(function (entry) { return kv(entry[0], entry[1]); })}
            </div>
          </div>
        ) : null}
        {activeTab === "flags" ? (isLocalPdf(result) ? <div><h3 style={{ color: "#0F1B2E" }}>Review Flags</h3><LocalPdfRiskFindings result={result} /></div> : (
          <div>
            <h3 style={{ margin: "0 0 4px", color: "#0F1B2E" }}>Review Flags</h3>
            <p style={{ color: "#94a3b8", fontSize: 12, margin: "0 0 16px" }}>Contextual AI notes. The Risk Score is calculated separately from the red/yellow field differences in Compare Homes.</p>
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
            )}
          </div>
        )) : null}
        {activeTab === "bias" ? (function () {
          if (isLocalPdf(result)) return <LocalPdfFairHousingPending />;
          var ba = result.biasAnalysis;
          if (!ba) {
            return <div style={{ textAlign: "center", padding: 32, color: "#94a3b8" }}>No fair housing analysis available for this report.</div>;
          }
          var levelBg = "#f0fdf4", levelColor = "#166534", levelLabel = "No Concerns Found";
          if (ba.riskLevel === "low") { levelBg = "#fefce8"; levelColor = "#854d0e"; levelLabel = "Low Concern"; }
          else if (ba.riskLevel === "medium") { levelBg = "#fffbeb"; levelColor = "#92400e"; levelLabel = "Medium Concern"; }
          else if (ba.riskLevel === "high") { levelBg = "#fef2f2"; levelColor = "#991b1b"; levelLabel = "High Concern"; }
          return (
            <div>
              <h3 style={{ margin: "0 0 4px", color: "#0F1B2E" }}>Fair Housing Language Review</h3>
              <p style={{ color: "#94a3b8", fontSize: 12, margin: "0 0 16px" }}>
                Identifies potential Fair Housing review issues in narrative text. Existing deterministic Fair Housing weights contribute to the Risk Score; a flag is not a finding of discrimination. Verify the source text and context using independent professional judgment.
              </p>
              <div style={{ display: "inline-block", background: levelBg, color: levelColor, padding: "6px 14px", borderRadius: BR, fontWeight: 700, fontSize: 13, marginBottom: 16 }}>
                {levelLabel}
              </div>
              {ba.summary ? <p style={{ color: "#5b6b80", lineHeight: 1.7, margin: "0 0 18px" }}>{ba.summary}</p> : null}
              <div className="fh-disclosure" style={{ background: colors.brassSoft, border: "1px solid rgba(13,148,136,0.3)", borderRadius: BR, padding: "10px 14px", display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12, color: "#7a5c1e", fontFamily: fonts.mono, lineHeight: 1.6, marginBottom: 18 }}>
                <span>⚠️</span>
                <span>
                  This result reflects only that CompCheck's defined term and pattern list did not match the narrative text provided — it is not a certification or legal determination of Fair Housing Act compliance and does not substitute for review by qualified legal counsel or a compliance professional.{" "}
                  <a href="/disclaimer" target="_blank" rel="noopener noreferrer" style={{ color: "#7a5c1e", fontWeight: 700, textDecoration: "underline" }}>Read the full disclosure</a>
                </span>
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
        })() : null}
        {activeTab === "costApproach" && result.costApproach ? (
          <div>
            <h3 style={{ margin: "0 0 4px", color: "#0F1B2E" }}>Cost Approach</h3>
            <p style={{ color: "#94a3b8", fontSize: 12, margin: "0 0 16px" }}>
              An alternate valuation method (depreciated replacement cost + site value), reported alongside Sales Comparison. Informational only — does not affect the Risk Score.
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 18 }}>
              {kv("Cost Analysis Type", result.costApproach.costAnalysisType)}
              {kv("Cost Method", result.costApproach.costMethodType)}
              {kv("Site Valuation Method", result.costApproach.siteValuationMethodType)}
              {kv("Depreciation Method", result.costApproach.depreciationMethodType)}
              {kv("Depreciated Cost (Dwelling)", result.costApproach.depreciatedCostDwellingsTotal)}
              {kv("Site Estimated Value", result.costApproach.siteEstimatedValue)}
              {kv("Site Other Improvements (As-Is)", result.costApproach.siteOtherImprovementsAsIs)}
              {kv("Value Indicated by Cost Approach", result.costApproach.valueIndicatedByCostApproach)}
            </div>
          </div>
        ) : null}
      </div>

      {onReset ? (
        <button onClick={onReset} style={{ marginTop: 18, width: "100%", padding: 12, background: "#fff", border: "1px solid #D8DEE7", borderRadius: 6, cursor: "pointer", fontWeight: 600, color: "#5b6b80", fontSize: 13.5 }}>Analyze Another Appraisal</button>
      ) : null}
    </div>
  );
}

function PaginationBar(props) {
  var page = props.page;
  var totalPages = props.totalPages;
  var start = props.start;
  var pageSize = props.pageSize;
  var totalItems = props.totalItems;
  var onPage = props.onPage;
  var atFirst = page === 1;
  var atLast = page === totalPages;
  function btn(disabled) {
    return { padding: "6px 10px", borderRadius: 6, border: "1px solid #D8DEE7", background: "#fff", color: disabled ? "#D8DEE7" : "#5b6b80", fontWeight: 600, fontSize: 12, cursor: disabled ? "default" : "pointer" };
  }
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 14, flexWrap: "wrap", gap: 8 }}>
      <div style={{ fontSize: 12.5, color: "#64748b" }}>Showing {totalItems === 0 ? 0 : start + 1}–{Math.min(start + pageSize, totalItems)} of {totalItems}</div>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <button onClick={function () { onPage(1); }} disabled={atFirst} style={btn(atFirst)}>« First</button>
        <button onClick={function () { onPage(Math.max(1, page - 1)); }} disabled={atFirst} style={btn(atFirst)}>‹ Prev</button>
        <span style={{ fontSize: 12.5, color: "#5b6b80", padding: "0 6px" }}>Page {page} of {totalPages}</span>
        <button onClick={function () { onPage(Math.min(totalPages, page + 1)); }} disabled={atLast} style={btn(atLast)}>Next ›</button>
        <button onClick={function () { onPage(totalPages); }} disabled={atLast} style={btn(atLast)}>Last »</button>
      </div>
    </div>
  );
}

export var API_BASE = "/api";

function clearAuthQueryParams() {
  var url = new URL(window.location.href);
  ["signin", "signup", "plan"].forEach(function (name) { url.searchParams.delete(name); });
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

// Landing page pricing cards send an already-logged-in visitor straight to
// the Account tab (?mode=account) instead of the signup modal — see the
// "Start Free" buttons' logged-in-state handling in landing.html.
var VALID_MODES_FROM_URL = ["single", "batch", "history", "connections", "teams", "account", "bulk"];

export default function App() {
  const [policyContext, setPolicyContext] = useState({});
  var [mode, setMode] = useState(function () {
    try {
      var urlMode = new URLSearchParams(window.location.search).get("mode");
      if (VALID_MODES_FROM_URL.indexOf(urlMode) !== -1) return urlMode;
    } catch { /* Optional browser state or refresh may be unavailable. */ }
    return "single";
  });
  var resetTokenFromUrlState = useState(function () {
    try {
      return new URLSearchParams(window.location.hash.slice(1)).get("token")
        || new URLSearchParams(window.location.search).get("token") || null;
    } catch { return null; }
  });
  var resetTokenFromUrl = resetTokenFromUrlState[0];
  var [authView, setAuthView] = useState(function () {
    try {
      if (resetTokenFromUrl) return "reset";
      var params = new URLSearchParams(window.location.search);
      if (params.get("signup") === "true") return "signup";
      if (params.get("signin") === "true") return "signin";
      return null;
    } catch { return null; }
  });
  // Plan pre-selection from the landing page — Individual/Team pricing
  // cards' "Start Free" buttons link to /?signup=true&plan=<id> so the
  // signup modal opens with the SAME plan already selected, instead of
  // always defaulting to Individual regardless of which card was clicked.
  // Falls back to "individual" for anything else (no param at all — the
  // nav bar's plain "Sign Up" button and the generic hero/bottom-CTA
  // buttons intentionally don't pass a plan, same as before — or an
  // unrecognized value).
  var [authForm, setAuthForm] = useState(function () {
    var plan = "individual";
    try {
      var urlPlan = new URLSearchParams(window.location.search).get("plan");
      if (urlPlan === "individual" || urlPlan === "team" || urlPlan === "enterprise") plan = urlPlan;
    } catch { /* Optional browser state or refresh may be unavailable. */ }
    return { email: "", password: "", orgName: "", plan: plan, termsAccepted: false };
  });
  var [forgotEmail, setForgotEmail] = useState("");
  var [resetPasswordForm, setResetPasswordForm] = useState({ password: "", confirmPassword: "" });
  var [authMessage, setAuthMessage] = useState(null);
  var [fakeUser, setFakeUser] = useState(null);
  // Plan-gating only (e.g. hiding Bulk Upload for Individual accounts below)
  // — not a general account-data store. AccountTab.jsx still fetches its
  // own copy independently for the Account tab's full display.
  var [currentAccount, setCurrentAccount] = useState(null);
  var [authError, setAuthError] = useState(null);
  var [authSubmitting, setAuthSubmitting] = useState(false);
  var [showAuthPassword, setShowAuthPassword] = useState(false);
  var [showResetNewPassword, setShowResetNewPassword] = useState(false);
  var [showResetConfirmPassword, setShowResetConfirmPassword] = useState(false);
  var [enterpriseConfirmed, setEnterpriseConfirmed] = useState(false);
  var [file, setFile] = useState(null);
  var [loading, setLoading] = useState(false);
  var [result, setResult] = useState(null);
  var [error, setError] = useState(null);
  // Distinct from `error` above — carries the backend's 402
  // insufficient_upload_capacity response ({message, creditPackUrl}) so the
  // UI can render a message + "Buy Credit Pack" action instead of plain red
  // text. Kept separate rather than overloading `error` with a shape check
  // at render time.
  var [capacityError, setCapacityError] = useState(null);
  var [activeTab, setActiveTab] = useState("summary");
  var [dragOver, setDragOver] = useState(false);
  var [uadDragOver, setUadDragOver] = useState(false);

  var [batchFiles, setBatchFiles] = useState([]);
  var [batchDragOver, setBatchDragOver] = useState(false);
  var [selectedBatchId, setSelectedBatchId] = useState(null);

  // Multiple UAD 3.6 ZIPs selected/dropped at once on the Single Upload UAD
  // card — same {id,name,status,result,error} entry shape as batchFiles, so
  // it can reuse the same results-table/detail-nav rendering (see
  // renderBatchPanel below) instead of a third copy of that UI.
  var [uadBatchFiles, setUadBatchFiles] = useState([]);
  var [selectedUadBatchId, setSelectedUadBatchId] = useState(null);

  // Results from a Bulk Upload ZIP that turned out to contain UAD 3.6
  // sub-ZIPs (POST /bulk responding with { mode: 'uad-subzips', results }
  // instead of the usual { id } job-tracking shape) — same entry shape as
  // uadBatchFiles/batchFiles, rendered via the same BatchResultsPanel.
  var [uadSubZipEntries, setUadSubZipEntries] = useState([]);
  var [selectedUadSubZipId, setSelectedUadSubZipId] = useState(null);

  var [historyEntries, setHistoryEntries] = useState([]);
  var [sharedEntries, setSharedEntries] = useState([]);
  var [historyLoaded, setHistoryLoaded] = useState(false);
  var [historyError, setHistoryError] = useState(null);
  var [selectedHistoryId, setSelectedHistoryId] = useState(null);
  var [historyFilter, setHistoryFilter] = useState("mine");
  var [historySearch, setHistorySearch] = useState("");
  var [historyRecFilter, setHistoryRecFilter] = useState("all");
  var [historyPage, setHistoryPage] = useState(1);
  var [historyPageSize, setHistoryPageSize] = useState(25);
  var [favoritesOnly, setFavoritesOnly] = useState(false);
  var [exportingCsv, setExportingCsv] = useState(false);
  var [csvExportError, setCsvExportError] = useState(null);

  var [confirmDelete, setConfirmDelete] = useState(null);
  var [requestTarget, setRequestTarget] = useState(null);

  var [recipients, setRecipients] = useState([]);
  var [recipientsLoading, setRecipientsLoading] = useState(false);
  var [recipientEmailInput, setRecipientEmailInput] = useState("");
  var [recipientError, setRecipientError] = useState(null);

  // Connections (team + external contacts) used to power autosuggest in the Manage Access modal.
  var [networkContacts, setNetworkContacts] = useState([]);
  var [networkLoaded, setNetworkLoaded] = useState(false);

  var apiFetch = useCallback(function (path, options) {
    options = options || {};
    var headers = Object.assign({}, options.headers || {});
    if (options.body && !(options.body instanceof FormData) && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    return fetch(API_BASE + path, Object.assign({}, options, { headers: headers, credentials: "include" }));
  }, []);

  // Loads the current user's plan once they're signed in — used for
  // plan-gated UI (e.g. hiding Bulk Upload for Individual accounts below).
  // Failure is silent/non-fatal: gating just falls back to "show nothing
  // gated" rather than blocking the rest of the app on this fetch.
  useEffect(function () {
    if (!fakeUser) { setCurrentAccount(null); return; }
    (async function () {
      try {
        var resp = await apiFetch("/account");
        var data = await resp.json();
        if (resp.ok) setCurrentAccount(data);
      } catch { /* silent — plan-gating just won't apply if this fails */ }
    })();
  }, [fakeUser, apiFetch, setCurrentAccount]);

  // The server clears the HttpOnly cookie and revokes the session token.
  async function handleLogout() {
    try {
      var response = await apiFetch("/auth/logout", { method: "POST" });
      if (!response.ok && response.status !== 401) throw new Error("Sign out failed. Please try again.");
    } catch {
      setError("Unable to sign out. Check your connection and try again.");
      return;
    }
    setFakeUser(null);
    setMode("single");
    setResult(null);
    setFile(null);
    setError(null);
    setBatchFiles([]);
    setSelectedBatchId(null);
    setHistoryEntries([]);
    setSharedEntries([]);
    setHistoryLoaded(false);
    setSelectedHistoryId(null);
    setNetworkContacts([]);
    setNetworkLoaded(false);
  }

  useEffect(function () {
    var active = true;
    // Remove credentials left behind by the previous localStorage flow.
    try { localStorage.removeItem("appraisal_auth_token"); } catch { /* Optional browser state or refresh may be unavailable. */ }
    if (resetTokenFromUrl) {
      var cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("token");
      cleanUrl.hash = "";
      window.history.replaceState(null, "", cleanUrl.pathname + cleanUrl.search);
    }
    apiFetch("/auth/me").then(function (r) {
      return r.json().then(function (data) { return { ok: r.ok, data: data }; });
    }).then(function (result2) {
      if (!active) return;
      if (result2.ok) {
        setFakeUser(result2.data.user);
        if (!resetTokenFromUrl) {
          clearAuthQueryParams();
          setAuthView(null);
        }
      }
    }).catch(function () {});
    return function () { active = false; };
  }, [apiFetch, resetTokenFromUrl, setFakeUser, setAuthView]);

  function mapBackendRow(row) {
    // Never construct a scoreable result from an unfinished or failed row.
    var result2 = row.status === "done" && row.result_json ? row.result_json : null;
    if (result2) {
      result2.qualityScore = row.quality_score;
      result2.recommendation = row.recommendation;
      // Prefer the backend's real, saved _scoreDetail (present on every fresh
      // result) — only fall back to the local recompute if it's genuinely
      // absent. See the "FALLBACK-ONLY SCORING LOGIC" comment above FIELD_GROUPS.
      result2._scoreDetail = result2._scoreDetail || computeScore(result2);
    }
    return {
      id: row.id,
      status: row.status,
      name: row.file_name,
      savedAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
      shared: !!row.shared,
      favorite: !!row.favorite,
      result: result2
    };
  }

  var loadHistory = useCallback(function () {
    return (async function () {
      try {
        var resp = await apiFetch("/history");
        var rows = await resp.json();
        if (!resp.ok) throw new Error(rows.error || "Could not load history.");
        setHistoryEntries(rows.map(mapBackendRow));
      } catch (e) { setHistoryError(e.message || "Could not load history."); }
    })();
  }, [apiFetch]);

  var loadShared = useCallback(function () {
    return (async function () {
      try {
        var resp = await apiFetch("/history/shared-with-me");
        var rows = await resp.json();
        if (!resp.ok) throw new Error(rows.error || "Could not load shared history.");
        setSharedEntries(rows.map(mapBackendRow));
      } catch { /* Optional browser state or refresh may be unavailable. */ }
    })();
  }, [apiFetch]);

  var toggleFavorite = useCallback(function (entry) {
    return (async function () {
      var updated = Object.assign({}, entry, { favorite: !entry.favorite });
      setHistoryEntries(function (prev) { return prev.map(function (e) { return e.id === entry.id ? updated : e; }); });
      try {
        var resp = await apiFetch("/history/" + entry.id + "/favorite", {
          method: "POST",
          body: JSON.stringify({ favorite: updated.favorite })
        });
        if (!resp.ok) {
          setHistoryEntries(function (prev) { return prev.map(function (e) { return e.id === entry.id ? entry : e; }); });
          var d = await resp.json();
          setHistoryError(d.error || "Could not update favorite.");
        }
      } catch (e) {
        setHistoryEntries(function (prev) { return prev.map(function (e2) { return e2.id === entry.id ? entry : e2; }); });
        setHistoryError(describeFetchError(e, resp));
      }
    })();
  }, [apiFetch]);

  var deleteFromHistory = useCallback(function (entry) {
    return (async function () {
      try {
        var resp = await apiFetch("/history/" + entry.id, { method: "DELETE" });
        if (!resp.ok) { var d = await resp.json(); throw new Error(d.error || "Could not delete."); }
        setHistoryEntries(function (prev) { return prev.filter(function (e) { return e.id !== entry.id; }); });
        setSharedEntries(function (prev) { return prev.filter(function (e) { return e.id !== entry.id; }); });
        setSelectedHistoryId(null);
      } catch (e) { setHistoryError(e.message || "Could not delete."); }
    })();
  }, [apiFetch]);

  var loadRecipients = useCallback(function (analysisId) {
    return (async function () {
      setRecipientsLoading(true);
      setRecipientError(null);
      try {
        var resp = await apiFetch("/history/" + analysisId + "/recipients");
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not load recipients.");
        setRecipients(data);
      } catch (e) { setRecipientError(e.message || "Could not load recipients."); }
      finally { setRecipientsLoading(false); }
    })();
  }, [apiFetch]);

  // Loads team + external contacts once, the first time the Manage Access
  // modal is opened, so the email field can autosuggest from people the
  // user already knows rather than requiring an exact email every time.
  var loadNetworkContacts = useCallback(function () {
    return (async function () {
      try {
        var resp = await apiFetch("/connections");
        var data = await resp.json();
        if (!resp.ok) return;
        var team = (data.team || []).map(function (u) { return { email: u.email, label: u.org_name || "Teammate" }; });
        var contacts = (data.contacts || []).map(function (c) { return { email: c.contact_email, label: c.contact_org || "Contact" }; });
        setNetworkContacts(team.concat(contacts));
      } catch { /* silently ignore — autosuggest is a nice-to-have, not critical */ }
    })();
  }, [apiFetch]);

  useEffect(function () {
    if (requestTarget && !networkLoaded) {
      setNetworkLoaded(true);
      loadNetworkContacts();
    }
  }, [requestTarget, networkLoaded, loadNetworkContacts]);

  var addRecipient = useCallback(function (analysisId, email) {
    return (async function () {
      setRecipientError(null);
      try {
        var resp = await apiFetch("/history/" + analysisId + "/recipients", {
          method: "POST",
          body: JSON.stringify({ email: email })
        });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not add recipient.");
        setRecipientEmailInput("");
        loadRecipients(analysisId);
      } catch (e) { setRecipientError(e.message || "Could not add recipient."); }
    })();
  }, [apiFetch, loadRecipients]);

  var removeRecipient = useCallback(function (analysisId, email) {
    return (async function () {
      setRecipientError(null);
      try {
        var resp = await apiFetch("/history/" + analysisId + "/recipients/" + encodeURIComponent(email), { method: "DELETE" });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not remove recipient.");
        loadRecipients(analysisId);
      } catch (e) { setRecipientError(e.message || "Could not remove recipient."); }
    })();
  }, [apiFetch, loadRecipients]);

  var openHistory = useCallback(function () {
    setMode("history");
    // Refresh on every visit: an unconfirmed upload may have recovered.
    loadHistory();
    if (!historyLoaded) { loadShared(); setHistoryLoaded(true); }
  }, [historyLoaded, loadHistory, loadShared]);

  // Shared by both ingestion paths (PDF -> /analyze, UAD 3.6 ZIP -> /uad) —
  // both endpoints return the identical { id, status } shape and are
  // pollable through the same GET /analyze/:id endpoint, so the poll loop
  // itself doesn't need to know which path started it.
  var pollAnalysis = useCallback(function (analysisId) {
    return (async function () {
      // Poll every 3 seconds for up to 5 minutes (100 attempts).
      // Raised from 60×2s=120s because verbatim narrative extraction
      // takes longer than the old short-summary approach.
      var maxAttempts = 100;
      for (var attempt = 0; attempt < maxAttempts; attempt++) {
        await new Promise(function (res) { setTimeout(res, 3000); });
        var pollResp = await apiFetch("/analyze/" + analysisId);
        var pollData = await pollResp.json();
        if (!pollResp.ok) throw new Error(pollData.error || "Failed to check analysis status");

        if (pollData.status === "done") {
          var parsed = pollData.result_json;
          parsed.qualityScore = pollData.quality_score;
          parsed.recommendation = pollData.recommendation;
          // Prefer the backend's real, saved _scoreDetail — see the
          // "FALLBACK-ONLY SCORING LOGIC" comment above FIELD_GROUPS.
          parsed._scoreDetail = parsed._scoreDetail || computeScore(parsed);
          parsed._backendId = analysisId;
          return parsed;
        }
        if (pollData.status === "error") {
          throw new Error(pollData.error_message || "Analysis failed on the server.");
        }
      }
      // Timed out — result is still processing but taking unusually long.
      // Switch to History view so the user sees it appear automatically
      // when it completes, rather than sitting on a stuck loading screen.
      setMode("history");
      openHistory();
      throw new Error("Analysis is taking longer than expected — switching to History where your result will appear automatically when ready.");
    })();
  }, [apiFetch, openHistory]);

  // Shared by analyzeOne/analyzeUadZip below — the backend's 402 response
  // ({error: 'insufficient_upload_capacity', message, creditPackUrl}) needs
  // to surface as a distinct, actionable error (message + Buy Credit Pack
  // button, not just red text), not the generic `new Error(data.error)`
  // fallback every other non-2xx response goes through (data.error there is
  // a short code/reason string, not a human-facing message). Throws a
  // tagged Error either way so callers keep a single try/catch.
  function throwForFailedEnqueue(data, fallbackMessage) {
    if (data.error === "insufficient_upload_capacity") {
      var capErr = new Error(data.message || fallbackMessage);
      capErr.code = "insufficient_upload_capacity";
      capErr.creditPackUrl = data.creditPackUrl;
      throw capErr;
    }
    throw new Error(data.error || fallbackMessage);
  }

  var analyzeOne = useCallback(function (f) {
    return (async function () {
      var formData = new FormData();
      formData.append("file", f);
      formData.append("policyContext", JSON.stringify(mode === "single" ? policyContext : {}));

      var enqueueResp = await apiFetch("/analyze", { method: "POST", body: formData });
      var enqueueData = await enqueueResp.json();
      if (!enqueueResp.ok) throwForFailedEnqueue(enqueueData, "Failed to start analysis");

      return pollAnalysis(enqueueData.id);
    })();
  }, [pollAnalysis, apiFetch, policyContext, mode]);

  // UAD 3.6 ZIP path — mapping is fast/deterministic (no AI call), but the
  // backend still returns { id, status:'pending' } for a consistent contract,
  // so it polls the same way even though it'll typically resolve almost
  // immediately.
  var analyzeUadZip = useCallback(function (f) {
    return (async function () {
      var formData = new FormData();
      formData.append("file", f);
      formData.append("policyContext", JSON.stringify(mode === "single" ? policyContext : {}));

      var enqueueResp = await apiFetch("/uad", { method: "POST", body: formData });
      var enqueueData = await enqueueResp.json();
      if (!enqueueResp.ok) throwForFailedEnqueue(enqueueData, "Failed to start UAD analysis");

      return pollAnalysis(enqueueData.id);
    })();
  }, [pollAnalysis, apiFetch, policyContext, mode]);

  function isZipFile(f) {
    return /\.zip$/i.test(f.name) || f.type === "application/zip" || f.type === "application/x-zip-compressed" || f.type === "application/x-zip";
  }

  // Runs either ingestion path against a fixed analyzeFn — factored out so
  // the PDF zone and the UAD ZIP zone (two explicit, separately-labeled
  // upload controls, not one auto-detecting zone — see 2026-07-12 UX
  // revision below) share the same loading/error/history-refresh handling
  // without duplicating it.
  var runUpload = useCallback(function (f, analyzeFn) {
    return (async function () {
      setFile(f); setResult(null); setError(null); setCapacityError(null); setLoading(true);
      try {
        var parsed = await analyzeFn(f);
        setResult(parsed);
        // Refresh history so the new result appears immediately if user
        // switches to History tab, without needing a manual refresh.
        loadHistory();
      } catch (e) {
        // If it timed out, we already switched to History — don't show error
        if (e.message && e.message.includes("switching to History")) {
          // Start polling History every 5 seconds until the result appears
          var refreshCount = 0;
          var refreshInterval = setInterval(async function () {
            refreshCount++;
            await loadHistory();
            if (refreshCount >= 24) clearInterval(refreshInterval); // stop after 2 min
          }, 5000);
        } else if (e.code === "insufficient_upload_capacity") {
          setCapacityError({ message: e.message, creditPackUrl: e.creditPackUrl });
        } else {
          setError(e.message || "Analysis failed.");
        }
      } finally {
        setLoading(false);
      }
    })();
  }, [loadHistory]);

  // Explicit, separately-labeled entry points, not auto-detection. Real
  // usage showed auto-detecting PDF vs. ZIP wasn't enough — a UAD 3.6 ZIP
  // and a Bulk (many-PDFs) ZIP are both just .zip files with no reliable
  // way to tell them apart from the file alone, so a single drop zone that
  // "guessed" produced a confusing "no XML found" error for anyone who
  // dragged a Bulk-shaped zip in by mistake, with no pointer to the actual
  // Bulk Upload tab. Two distinct, clearly-labeled zones (PDF / UAD 3.6
  // ZIP) plus an inline link to Bulk Upload fixes this at the label level
  // instead of the error-message level.
  var processFile = useCallback(function (f) { return runUpload(f, analyzeOne); }, [analyzeOne, runUpload]);
  var processUadFile = useCallback(function (f) { return runUpload(f, analyzeUadZip); }, [analyzeUadZip, runUpload]);

  var processBatch = useCallback(function (files) {
    return (async function () {
      var entries = files.map(function (f, i) { return { id: Date.now() + "_" + i + "_" + Math.random().toString(36).slice(2, 6), name: f.name, status: "pending", result: null, error: null, file: f }; });
      setBatchFiles(function (prev) { return prev.concat(entries); });
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        setBatchFiles(function (prev) { return prev.map(function (e) { return e.id === entry.id ? Object.assign({}, e, { status: "analyzing" }) : e; }); });
        try {
          var parsed = await analyzeOne(entry.file);
          setBatchFiles(function (prev) { return prev.map(function (e) { return e.id === entry.id ? Object.assign({}, e, { status: "done", result: parsed }) : e; }); });
        } catch (err) {
          setBatchFiles(function (prev) { return prev.map(function (e) { return e.id === entry.id ? Object.assign({}, e, { status: "error", error: err.message || "Failed" }) : e; }); });
        }
      }
    })();
  }, [analyzeOne]);

  // Generic capped-concurrency runner — used for multiple UAD 3.6 ZIPs
  // dropped at once. Unlike processBatch's fully-sequential loop (fine for
  // the AI/PDF path, which is bottlenecked by the Anthropic call anyway),
  // each /uad call is fast local work (no AI, no queue — see routes/uad.js),
  // so running them one at a time would be needlessly slow. But firing all
  // N simultaneously risks a burst of concurrent disk extraction/multer temp
  // file churn on the backend if someone drops a large batch of ZIPs at
  // once — capped at `concurrency` in flight balances both concerns.
  function runConcurrentBatch(files, analyzeFn, setEntries, concurrency) {
    return (async function () {
      var entries = files.map(function (f, i) { return { id: Date.now() + "_" + i + "_" + Math.random().toString(36).slice(2, 6), name: f.name, status: "pending", result: null, error: null, file: f }; });
      setEntries(function (prev) { return prev.concat(entries); });

      var nextIndex = 0;
      function worker() {
        return (async function () {
          while (nextIndex < entries.length) {
            var entry = entries[nextIndex++];
            setEntries(function (prev) { return prev.map(function (e) { return e.id === entry.id ? Object.assign({}, e, { status: "analyzing" }) : e; }); });
            try {
              var parsed = await analyzeFn(entry.file);
              setEntries(function (prev) { return prev.map(function (e) { return e.id === entry.id ? Object.assign({}, e, { status: "done", result: parsed }) : e; }); });
            } catch (err) {
              setEntries(function (prev) { return prev.map(function (e) { return e.id === entry.id ? Object.assign({}, e, { status: "error", error: err.message || "Failed" }) : e; }); });
            }
          }
        })();
      }

      var workers = [];
      for (var w = 0; w < Math.min(concurrency, entries.length); w++) workers.push(worker());
      await Promise.all(workers);
    })();
  }

  var processUadBatch = useCallback(function (files) {
    return runConcurrentBatch(files, analyzeUadZip, setUadBatchFiles, 4);
  }, [analyzeUadZip]);

  // POST /bulk's uad-subzips response already ran computeScore server-side
  // and saved each result — each item is a { fileName, status, analysisId,
  // error } summary, not the full result. Fetch each done item's full
  // result_json (same GET /analyze/:id every other path uses) — it already
  // has the real backend _scoreDetail attached, same as every other path.
  var enrichAndStoreUadSubZipResults = useCallback(function (results) {
    return (async function () {
      var entries = await Promise.all(results.map(function (item, i) {
        return (async function () {
          var id = item.analysisId || ("subzip_" + Date.now() + "_" + i);
          if (item.status !== "done" || !item.analysisId) {
            return { id: id, name: item.fileName, status: "error", result: null, error: item.error || "Failed" };
          }
          try {
            var resp = await apiFetch("/analyze/" + item.analysisId);
            var data = await resp.json();
            if (!resp.ok || data.status !== "done") throw new Error(data.error || "Could not load result.");
            var parsed = data.result_json;
            parsed.qualityScore = data.quality_score;
            parsed.recommendation = data.recommendation;
            // Prefer the backend's real, saved _scoreDetail — see the
            // "FALLBACK-ONLY SCORING LOGIC" comment above FIELD_GROUPS.
            parsed._scoreDetail = parsed._scoreDetail || computeScore(parsed);
            parsed._backendId = item.analysisId;
            return { id: item.analysisId, name: item.fileName, status: "done", result: parsed, error: null };
          } catch (e) {
            return { id: id, name: item.fileName, status: "error", result: null, error: e.message || "Failed" };
          }
        })();
      }));
      setUadSubZipEntries(function (prev) { return prev.concat(entries); });
    })();
  }, [apiFetch]);

  // Shared results-table + detail-nav rendering (BatchResultsPanel.jsx) is
  // used for both PDF Batch Mode and multiple UAD 3.6 ZIPs below — see that
  // file's header comment for why this was lifted out of App.jsx.
  function renderBatchResultsPanel(opts) {
    return (
      <BatchResultsPanel
        entries={opts.entries} setEntries={opts.setEntries}
        selectedId={opts.selectedId} setSelectedId={opts.setSelectedId}
        deleteKind={opts.deleteKind} resultsLabel={opts.resultsLabel} backLabel={opts.backLabel}
        setConfirmDelete={setConfirmDelete}
        activeTab={activeTab} setActiveTab={setActiveTab} tabs={tabs} apiFetch={apiFetch}
        ResultView={ResultView}
        colors={colors} radius={radius}
        headingMono={headingMono} btnPrimary={btnPrimary} btnGhost={btnGhost}
        scoreColor={scoreColor} recBadge={recBadge}
      />
    );
  }

  var onDrop = useCallback(function (e) {
    e.preventDefault(); setDragOver(false);
    var f = e.dataTransfer.files[0];
    if (!f || f.type !== "application/pdf") { setError("Please upload a PDF file."); return; }
    processFile(f);
  }, [processFile]);

  // Multiple UAD 3.6 ZIPs may be dropped/selected at once — each is
  // processed independently (separate files, not one outer ZIP containing
  // several). A single ZIP keeps the existing full-page single-result flow;
  // 2+ route to the capped-concurrency batch runner, rendered via the same
  // renderBatchResultsPanel table used by PDF Batch Mode.
  var handleUadFiles = useCallback(function (fileList) {
    var files = Array.from(fileList || []).filter(isZipFile);
    if (files.length === 0) { setError("Please upload one or more UAD 3.6 ZIP exports."); return; }
    if (files.length === 1) { processUadFile(files[0]); return; }
    processUadBatch(files);
  }, [processUadFile, processUadBatch]);

  var onUadDrop = useCallback(function (e) {
    e.preventDefault(); setUadDragOver(false);
    handleUadFiles(e.dataTransfer.files);
  }, [handleUadFiles]);

  var onBatchDrop = useCallback(function (e) {
    e.preventDefault(); setBatchDragOver(false);
    var fs = Array.from(e.dataTransfer.files).filter(function (f) { return f.type === "application/pdf"; });
    if (fs.length) processBatch(fs);
  }, [processBatch]);

  function setHF(v) { setHistoryFilter(v); setHistoryPage(1); }
  function setHS(v) { setHistorySearch(v); setHistoryPage(1); }
  function setHR(v) { setHistoryRecFilter(v); setHistoryPage(1); }

  // Same fetch-blob-download pattern as ResultView's downloadReport() —
  // triggers a real file download rather than opening the raw CSV text in
  // a new tab. Respects the current search box (the one filter
  // GET /history/export-csv actually supports server-side), so what's
  // exported matches what's currently searched for; other on-screen
  // filters (recommendation, favorites-only) aren't sent, matching the
  // backend's intentionally-minimal v1 filter support.
  function downloadHistoryCsv() {
    if (exportingCsv) return;
    setExportingCsv(true);
    setCsvExportError(null);
    var qs = historySearch ? ("?search=" + encodeURIComponent(historySearch)) : "";
    apiFetch("/history/export-csv" + qs)
      .then(function (r) {
        if (!r.ok) {
          return r.json().then(function (data) { throw new Error(data.error || "Could not export CSV."); });
        }
        return r.blob();
      })
      .then(function (blob) {
        var url = window.URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = "appraisal-history-export.csv";
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
      })
      .catch(function (e) { setCsvExportError(e.message || "Could not export CSV."); })
      .finally(function () { setExportingCsv(false); });
  }

  var tabs = ["summary", "property", "market", "comps", "appraiser", "flags", "bias"];

  // Bulk Upload isn't available on the Individual plan — see the gating
  // comment above the nav bar for the full rationale/list of guarded spots.
  var isIndividualPlan = !!(currentAccount && currentAccount.plan === "individual");

  var selectedBatch = batchFiles.find(function (e) { return e.id === selectedBatchId; });
  var allHist = historyEntries.concat(sharedEntries);
  var selHistEntry = allHist.find(function (e) { return e.id === selectedHistoryId; });
  var selHistMine = historyEntries.some(function (e) { return e.id === selectedHistoryId; });

  function matchSearch(e, q) {
    if (!q) return true;
    var nd = q.toLowerCase();
    var parts = [e.name];
    if (e.result && e.result.subject) {
      parts.push(e.result.subject.address, e.result.subject.city, e.result.subject.state, e.result.subject.borrower, e.result.subject.lender);
    }
    return parts.filter(Boolean).join(" ").toLowerCase().indexOf(nd) !== -1;
  }

  function historyRecommendation(entry) {
    if (entry.status !== "done" || !entry.result) return null;
    if (isLocalPdf(entry.result) && entry.result.qualityScore == null) return "review";
    return entry.result ? recFromScore(entry.result.qualityScore) : null;
  }

  var visHist = (historyFilter === "mine" ? historyEntries : sharedEntries)
    .filter(function (e) { return matchSearch(e, historySearch); })
    .filter(function (e) { return historyRecFilter === "all" || (historyRecommendation(e) === historyRecFilter); })
    .filter(function (e) { return !favoritesOnly || e.favorite; });

  var hTP = Math.max(1, Math.ceil(visHist.length / historyPageSize));
  var hPC = Math.min(historyPage, hTP);
  var hPS = (hPC - 1) * historyPageSize;
  var hPI = visHist.slice(hPS, hPS + historyPageSize);
  var favCount = historyEntries.filter(function (e) { return e.favorite; }).length;

  var hdBtn = { background: "transparent", border: "1px solid rgba(244,239,226,0.35)", color: colors.paper, borderRadius: radius, padding: "7px 14px", fontWeight: 600, fontSize: 12, cursor: "pointer" };
  // Closes the sign-in/sign-up modal. If the person isn't actually logged in
  // (e.g. they came from the landing page's "Start Free" and backed out
  // without completing signup), send them back to the landing page instead
  // of leaving them on the bare dashboard shell with no working auth.
  function resetAuthForm() {
    setAuthForm({ email: "", password: "", orgName: "", plan: "individual", termsAccepted: false });
    setAuthError(null);
    setAuthMessage(null);
  }

  function closeAuthModal() {
    if (!fakeUser) {
      window.location.href = "/landing.html";
    } else {
      setAuthView(null);
      resetAuthForm();
    }
  }

  function tabBtn(active) {
    return { padding: "9px 20px", borderRadius: radius, border: "none", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: fonts.mono, background: active ? colors.ink : "transparent", color: active ? colors.paper : colors.inkMuted };
  }

        var authModalNode = authView ? (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,27,46,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60, padding: 16, fontFamily: "'IBM Plex Sans',sans-serif" }} onClick={function (e) { if (e.target === e.currentTarget) closeAuthModal(); }}>
          <style>{"@keyframes authSpin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}"}</style>
          <div style={{ background: "#F7F9FC", borderRadius: 3, padding: 30, maxWidth: 420, width: "100%", border: "1px solid #D8DEE7", boxShadow: "0 30px 70px -20px rgba(0,0,0,0.5)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 22 }}>
              <div>
                <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, letterSpacing: "0.1em", color: "#0D9488", textTransform: "uppercase", marginBottom: 6 }}>CompCheck</div>
                <h2 style={{ margin: 0, color: "#0F1B2E", fontSize: 22, fontWeight: 700, fontFamily: "'IBM Plex Mono',monospace", letterSpacing: "-0.01em" }}>
                  {authView === "signin" ? "Sign In" : authView === "signup" ? "Create Account" : authView === "forgot" ? "Reset Password" : "Choose New Password"}
                </h2>
              </div>
              <button onClick={closeAuthModal} style={{ background: "none", border: "none", fontSize: 22, color: "#5b6b80", cursor: "pointer", lineHeight: 1 }}>×</button>
            </div>
            {authError ? (
              <div style={{ background: "#FDF3F2", border: "1px solid #F2D4D0", borderRadius: 3, padding: "10px 13px", marginBottom: 16, display: "flex", alignItems: "flex-start", gap: 8, fontSize: 13, fontWeight: 600, color: "#B3271A" }}>
                <span style={{ fontSize: 13, lineHeight: "18px" }}>⚠</span>
                <span style={{ lineHeight: "18px" }}>{authError}</span>
              </div>
            ) : null}
            {authMessage ? <div style={{ background: "rgba(22,163,74,0.08)", border: "1px solid rgba(22,163,74,0.35)", borderRadius: 3, padding: "9px 12px", fontSize: 12.5, color: "#16A34A", marginBottom: 16 }}>{authMessage}</div> : null}

            {authView === "forgot" ? (
              <div>
                <div style={{ display: "flex", flexDirection: "column", gap: 14, marginBottom: 18 }}>
                  <div>
                    <label style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10.5, fontWeight: 600, color: "#5b6b80", textTransform: "uppercase", letterSpacing: "0.04em", display: "block", marginBottom: 6 }}>Email</label>
                    <input type="email" value={forgotEmail} onChange={function (e) { setForgotEmail(e.target.value); }} autoComplete="email" style={{ width: "100%", padding: "10px 12px", borderRadius: 3, border: "1px solid #D8DEE7", fontSize: 14, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }} />
                  </div>
                </div>
                <button onClick={function () {
                  if (!forgotEmail) return;
                  setAuthError(null); setAuthMessage(null);
                  var gotResponse = null;
                  fetch(API_BASE + "/auth/forgot-password", {
                    credentials: "include",
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ email: forgotEmail })
                  }).then(function (r) { gotResponse = r; return r.json().then(function (data) { return { ok: r.ok, data: data }; }); })
                    .then(function (resultForgot) {
                      if (!resultForgot.ok) { setAuthError(resultForgot.data.error || "Something went wrong."); return; }
                      setAuthMessage(resultForgot.data.message);
                    })
                    .catch(function (err) { setAuthError(describeFetchError(err, gotResponse)); });
                }} style={{ width: "100%", padding: "12px 16px", borderRadius: 3, border: "none", background: "#0F1B2E", color: "#F7F9FC", fontWeight: 700, fontSize: 14, fontFamily: "'IBM Plex Mono',monospace", letterSpacing: "0.01em", cursor: "pointer", marginBottom: 12 }}>
                  Send Reset Link
                </button>
                <div style={{ textAlign: "center", fontSize: 13, color: "#5b6b80" }}>
                  <button onClick={function () { setAuthView("signin"); setAuthError(null); setAuthMessage(null); }} style={{ background: "none", border: "none", color: "#0D9488", fontWeight: 600, cursor: "pointer", padding: 0 }}>Back to Sign In</button>
                </div>
              </div>
            ) : authView === "reset" ? (
              <div>
                <div style={{ display: "flex", flexDirection: "column", gap: 14, marginBottom: 18 }}>
                  <div>
                    <label style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10.5, fontWeight: 600, color: "#5b6b80", textTransform: "uppercase", letterSpacing: "0.04em", display: "block", marginBottom: 6 }}>New Password</label>
                    <PasswordInput visible={showResetNewPassword} onToggle={function () { setShowResetNewPassword(!showResetNewPassword); }} value={resetPasswordForm.password} onChange={function (e) { setResetPasswordForm(Object.assign({}, resetPasswordForm, { password: e.target.value })); }} autoComplete="new-password" style={{ width: "100%", padding: "10px 12px", borderRadius: 3, border: "1px solid #D8DEE7", fontSize: 14, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }} />
                    <PasswordChecklist password={resetPasswordForm.password} />
                  </div>
                  <div>
                    <label style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10.5, fontWeight: 600, color: "#5b6b80", textTransform: "uppercase", letterSpacing: "0.04em", display: "block", marginBottom: 6 }}>Confirm New Password</label>
                    <PasswordInput visible={showResetConfirmPassword} onToggle={function () { setShowResetConfirmPassword(!showResetConfirmPassword); }} value={resetPasswordForm.confirmPassword} onChange={function (e) { setResetPasswordForm(Object.assign({}, resetPasswordForm, { confirmPassword: e.target.value })); }} autoComplete="new-password" style={{ width: "100%", padding: "10px 12px", borderRadius: 3, border: "1px solid #D8DEE7", fontSize: 14, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }} />
                  </div>
                </div>
                <button onClick={function () {
                  if (!resetPasswordForm.password) return;
                  if (resetPasswordForm.password !== resetPasswordForm.confirmPassword) { setAuthError("Passwords do not match."); return; }
                  setAuthError(null); setAuthMessage(null);
                  var gotResponse = null;
                  fetch(API_BASE + "/auth/reset-password", {
                    credentials: "include",
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ token: resetTokenFromUrl, newPassword: resetPasswordForm.password })
                  }).then(function (r) { gotResponse = r; return r.json().then(function (data) { return { ok: r.ok, data: data }; }); })
                    .then(function (resultReset) {
                      if (!resultReset.ok) { setAuthError(resultReset.data.error || "Something went wrong."); return; }
                      setFakeUser(null);
                      setResetPasswordForm({ password: "", confirmPassword: "" });
                      setAuthView("signin");
                      setAuthMessage(resultReset.data.message);
                    })
                    .catch(function (err) { setAuthError(describeFetchError(err, gotResponse)); });
                }} style={{ width: "100%", padding: "12px 16px", borderRadius: 3, border: "none", background: "#0F1B2E", color: "#F7F9FC", fontWeight: 700, fontSize: 14, fontFamily: "'IBM Plex Mono',monospace", letterSpacing: "0.01em", cursor: "pointer", marginBottom: 12 }}>
                  Reset Password
                </button>
              </div>
            ) : (
            <div>
            <div style={{ display: "flex", flexDirection: "column", gap: 14, marginBottom: 18 }}>
              {authView === "signup" ? (
                <div>
                  <label style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10.5, fontWeight: 600, color: "#5b6b80", textTransform: "uppercase", letterSpacing: "0.04em", display: "block", marginBottom: 8 }}>Choose a plan</label>
                  <div style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                    {[
                      { id: "individual", label: "Individual", sub: "$19/mo" },
                      { id: "team", label: "Team", sub: "$49/mo" },
                      { id: "enterprise", label: "Enterprise", sub: "Contact us" },
                    ].map(function (p) {
                      var active = authForm.plan === p.id;
                      return (
                        <div key={p.id} onClick={function () { setAuthForm(Object.assign({}, authForm, { plan: p.id })); }}
                          style={{ flex: 1, border: "1.5px solid " + (active ? "#0D9488" : "#D8DEE7"), background: active ? "rgba(13,148,136,0.1)" : "#fff", borderRadius: 3, padding: "10px 8px", textAlign: "center", cursor: "pointer" }}>
                          <div style={{ fontWeight: 700, fontSize: 12.5, color: active ? "#0F1B2E" : "#5b6b80", fontFamily: "'IBM Plex Mono',monospace" }}>{p.label}</div>
                          <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 2 }}>{p.sub}</div>
                        </div>
                      );
                    })}
                  </div>
                  {authForm.plan === "team" ? <div style={{ fontSize: 11.5, color: "#7a8699", marginBottom: 10 }}>Starts with 5 seats — add or remove teammates anytime from the Account tab.</div> : null}
                  {authForm.plan === "enterprise" ? <div style={{ fontSize: 11.5, color: "#7a8699", marginBottom: 10 }}>Enterprise accounts are set up with our team. You'll get full access to explore while we follow up.</div> : null}
                </div>
              ) : null}
              {authView === "signup" ? (
                <div>
                  <label style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10.5, fontWeight: 600, color: "#5b6b80", textTransform: "uppercase", letterSpacing: "0.04em", display: "block", marginBottom: 6 }}>Organization</label>
                  <input value={authForm.orgName} onChange={function (e) { setAuthForm(Object.assign({}, authForm, { orgName: e.target.value })); }} style={{ width: "100%", padding: "10px 12px", borderRadius: 3, border: "1px solid #D8DEE7", fontSize: 14, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }} />
                </div>
              ) : null}
              <div>
                <label style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10.5, fontWeight: 600, color: "#5b6b80", textTransform: "uppercase", letterSpacing: "0.04em", display: "block", marginBottom: 6 }}>Email</label>
                <input type="email" value={authForm.email} onChange={function (e) { setAuthForm(Object.assign({}, authForm, { email: e.target.value })); setAuthError(null); }} autoComplete={authView === "signin" ? "username" : "off"} style={{ width: "100%", padding: "10px 12px", borderRadius: 3, border: "1px solid " + (authView === "signin" && authError ? "#E4A6A0" : "#D8DEE7"), boxShadow: authView === "signin" && authError ? "0 0 0 3px rgba(211,58,42,0.06)" : "none", fontSize: 14, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }} />
              </div>
              <div>
                <label style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10.5, fontWeight: 600, color: "#5b6b80", textTransform: "uppercase", letterSpacing: "0.04em", display: "block", marginBottom: 6 }}>Password</label>
                <PasswordInput visible={showAuthPassword} onToggle={function () { setShowAuthPassword(!showAuthPassword); }} value={authForm.password} onChange={function (e) { setAuthForm(Object.assign({}, authForm, { password: e.target.value })); setAuthError(null); }} autoComplete={authView === "signin" ? "current-password" : "new-password"} style={{ width: "100%", padding: "10px 12px", borderRadius: 3, border: "1px solid " + (authView === "signin" && authError ? "#E4A6A0" : "#D8DEE7"), boxShadow: authView === "signin" && authError ? "0 0 0 3px rgba(211,58,42,0.06)" : "none", fontSize: 14, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }} />
                {authView === "signup" ? <PasswordChecklist password={authForm.password} email={authForm.email} /> : null}
                {authView === "signin" ? (
                  <div style={{ textAlign: "center", marginTop: 10 }}>
                    <button onClick={function () { setAuthView("forgot"); setAuthError(null); setAuthMessage(null); }} style={{ background: "none", border: "none", color: "#0D9488", fontWeight: 600, fontSize: 14, cursor: "pointer", padding: 0 }}>Reset your password</button>
                  </div>
                ) : null}
              </div>
            </div>
            {authView === "signup" ? (
              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 14, cursor: "pointer", fontSize: 13, color: "#5b6b80", lineHeight: 1.4 }}>
                <input type="checkbox" checked={authForm.termsAccepted} onChange={function (e) { setAuthForm(Object.assign({}, authForm, { termsAccepted: e.target.checked })); }} style={{ marginTop: 2, cursor: "pointer" }} />
                <span>
                  I have read and agree to the{" "}
                  <a href="/terms" target="_blank" rel="noopener noreferrer" style={{ color: "#0D9488", fontWeight: 600, textDecoration: "underline" }}>Terms of Service</a>
                  {", "}
                  <a href="/privacy" target="_blank" rel="noopener noreferrer" style={{ color: "#0D9488", fontWeight: 600, textDecoration: "underline" }}>Privacy Policy</a>
                  {", and "}
                  <a href="/disclaimer" target="_blank" rel="noopener noreferrer" style={{ color: "#0D9488", fontWeight: 600, textDecoration: "underline" }}>AI & Fair Housing Disclaimer</a>
                </span>
              </label>
            ) : null}
            <button disabled={authSubmitting || (authView === "signup" && !authForm.termsAccepted)} onClick={function () {
              if (!authForm.email || !authForm.password || authSubmitting) return;
              if (authView === "signup" && !authForm.termsAccepted) return;
              setAuthError(null);
              setAuthSubmitting(true);
              var path = authView === "signin" ? "/auth/login" : "/auth/signup";
              var body = authView === "signin"
                ? { email: authForm.email, password: authForm.password }
                : { email: authForm.email, password: authForm.password, orgName: authForm.orgName, plan: authForm.plan, termsAccepted: authForm.termsAccepted };
              var gotResponse = null;
              fetch(API_BASE + path, {
                credentials: "include",
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body)
              }).then(function (r) { gotResponse = r; return r.json().then(function (data) { return { ok: r.ok, data: data }; }); })
                .then(function (resultAuth) {
                  if (!resultAuth.ok) { setAuthError(resultAuth.data.error || "Something went wrong."); return; }
                  clearAuthQueryParams();
                  setFakeUser(resultAuth.data.user);
                  if (resultAuth.data.requestedEnterprise) {
                    setEnterpriseConfirmed(true);
                  } else {
                    setAuthView(null);
                    setAuthForm({ email: "", password: "", orgName: "", plan: "individual", termsAccepted: false });
                  }
                })
                .catch(function (err) { setAuthError(describeFetchError(err, gotResponse)); })
                .finally(function () { setAuthSubmitting(false); });
            }} style={{ width: "100%", padding: "12px 16px", borderRadius: 3, border: "none", background: (authSubmitting || (authView === "signup" && !authForm.termsAccepted)) ? "#3d4a5e" : "#0F1B2E", color: "#F7F9FC", fontWeight: 700, fontSize: 14, fontFamily: "'IBM Plex Mono',monospace", letterSpacing: "0.01em", cursor: (authSubmitting || (authView === "signup" && !authForm.termsAccepted)) ? "default" : "pointer", marginBottom: 12, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, opacity: (authSubmitting || (authView === "signup" && !authForm.termsAccepted)) ? 0.85 : 1 }}>
              {authSubmitting ? (
                <>
                  <span style={{ width: 13, height: 13, borderRadius: "50%", border: "2px solid rgba(247,249,252,0.35)", borderTopColor: "#F7F9FC", display: "inline-block", animation: "authSpin 0.7s linear infinite" }} />
                  {authView === "signin" ? "Signing In…" : "Creating Account…"}
                </>
              ) : (authView === "signin" ? "Sign In" : "Create Account")}
            </button>
            {enterpriseConfirmed ? (
              <div style={{ background: "rgba(22,163,74,0.08)", border: "1px solid rgba(22,163,74,0.35)", borderRadius: 3, padding: "13px 14px", marginBottom: 10, fontSize: 13, color: "#16A34A" }}>
                Thanks! Your account is ready to explore. Our team will reach out shortly to set up your Enterprise plan.
                <button onClick={function () { setAuthView(null); setEnterpriseConfirmed(false); setAuthForm({ email: "", password: "", orgName: "", plan: "individual", termsAccepted: false }); }} style={{ display: "block", marginTop: 10, background: "#0F1B2E", color: "#F7F9FC", border: "none", borderRadius: 3, padding: "8px 14px", fontWeight: 600, fontSize: 12.5, fontFamily: "'IBM Plex Mono',monospace", cursor: "pointer" }}>
                  Continue
                </button>
              </div>
            ) : null}
            <div style={{ textAlign: "center", fontSize: 13, color: "#5b6b80" }}>
              {authView === "signin" ? (
                <span>Don't have an account? <button onClick={function () { resetAuthForm(); setAuthView("signup"); }} style={{ background: "none", border: "none", color: "#0D9488", fontWeight: 600, cursor: "pointer", padding: 0 }}>Sign up</button></span>
              ) : (
                <span>Already have an account? <button onClick={function () { resetAuthForm(); setAuthView("signin"); }} style={{ background: "none", border: "none", color: "#0D9488", fontWeight: 600, cursor: "pointer", padding: 0 }}>Sign in</button></span>
              )}
            </div>
            </div>
            )}
          </div>
        </div>
      ) : null;

  return (
    <div style={pageBg()}>
      {authView || !fakeUser ? null : (
      <>
      {/* Header/banner backgrounds stay full-bleed (edge to edge, same as
          before) but their INNER content is now capped at the same
          maxWidth:1600 + horizontal padding as the content area below (see
          the wrapper around the tab bar/views further down) — this is what
          actually fixes the width mismatch: previously the header/banner
          used a flat 28px side padding with no max-width, so on viewports
          wider than 1600+28px*2 their content edges drifted outward past
          where the content area's edges landed, creating a visible seam.
          Matches landing.html's own header pattern (full-bleed dark bar,
          centered/capped inner .nav row). */}
      <div style={{ background: colors.ink }}>
        <div style={{ maxWidth: 1600, margin: "0 auto", padding: "18px 28px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", boxSizing: "border-box" }}>
          <a href="/landing.html" style={{ display: "flex", alignItems: "center", gap: 14, textDecoration: "none", cursor: "pointer" }}>
            <div>
              <div style={{ color: colors.paper, fontWeight: 600, fontSize: 17, letterSpacing: "-0.01em", fontFamily: fonts.mono }}>CompCheck</div>
              <div style={{ color: colors.inkFaint, fontSize: 12, fontWeight: 400 }}>Underwriting review platform</div>
            </div>
          </a>
          <div>
            {fakeUser ? (
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <div style={{ textAlign: "right" }}>
                  <div style={{ color: colors.paper, fontWeight: 600, fontSize: 13 }}>{fakeUser.email}</div>
                  {fakeUser.orgName ? <div style={{ color: colors.inkFaint, fontSize: 11 }}>{fakeUser.orgName}</div> : null}
                </div>
                <button onClick={handleLogout} style={hdBtn}>Sign Out</button>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={function () { resetAuthForm(); setAuthView("signin"); }} style={hdBtn}>Sign In</button>
                <button onClick={function () { resetAuthForm(); setAuthView("signup"); }} style={btnPrimary({ background: colors.paper, color: colors.ink })}>Sign Up</button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div style={{ background: colors.brassSoft, borderBottom: "1px solid rgba(13,148,136,0.3)" }}>
        <div className="fh-disclosure" style={{ maxWidth: 1600, margin: "0 auto", padding: "9px 28px", display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "#7a5c1e", fontFamily: fonts.mono, boxSizing: "border-box" }}>
          <span>⚠️</span><span>AI-generated analysis is a decision-support aid only and may contain errors. Always independently verify results before relying on them.</span>
        </div>
      </div>
      </>
      )}

      {requestTarget ? (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,15,25,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 70, padding: 16 }} onClick={function (e) { if (e.target === e.currentTarget) setRequestTarget(null); }}>
          <div style={{ background: "#fff", borderRadius: 10, padding: 26, maxWidth: 420, width: "100%", border: "1px solid #D8DEE7" }}>
            <h3 style={{ margin: "0 0 6px", color: "#0F1B2E", fontSize: 16, fontWeight: 700 }}>Manage Access</h3>
            <p style={{ color: "#64748b", fontSize: 12.5, lineHeight: 1.5, margin: "0 0 14px" }}>
              Add the email of anyone who should be able to view "{requestTarget.name}" — a bank contact, your manager, or the homeowner. They'll need an account with that same email to view it. View-only, revocable anytime.
            </p>

            <div style={{ display: "flex", gap: 8, marginBottom: 10, position: "relative" }}>
              <div style={{ flex: 1, position: "relative" }}>
                <input
                  value={recipientEmailInput}
                  onChange={function (e) { setRecipientEmailInput(e.target.value); }}
                  onKeyDown={function (e) { if (e.key === "Enter" && recipientEmailInput) addRecipient(requestTarget.id, recipientEmailInput); }}
                  placeholder="name@example.com"
                  style={{ width: "100%", padding: "9px 12px", borderRadius: 6, border: "1px solid #D8DEE7", fontSize: 13.5, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }}
                />
                {(function () {
                  var q = recipientEmailInput.trim().toLowerCase();
                  if (!q) return null;
                  var alreadyHasAccess = recipients.map(function (r) { return r.recipient_email.toLowerCase(); });
                  var matches = networkContacts.filter(function (c) {
                    return c.email.toLowerCase().indexOf(q) !== -1 && alreadyHasAccess.indexOf(c.email.toLowerCase()) === -1;
                  }).slice(0, 5);
                  if (matches.length === 0) return null;
                  return (
                    <div style={{ position: "absolute", top: "calc(100% + 4px)", left: 0, right: 0, background: "#fff", border: "1px solid #D8DEE7", borderRadius: 6, boxShadow: "0 6px 16px rgba(0,0,0,0.1)", zIndex: 10, overflow: "hidden" }}>
                      {matches.map(function (c, i) {
                        return (
                          <div key={i} onClick={function () { addRecipient(requestTarget.id, c.email); }} style={{ padding: "8px 12px", cursor: "pointer", borderBottom: i < matches.length - 1 ? "1px solid #EEF2F7" : "none" }}
                            onMouseEnter={function (e) { e.currentTarget.style.background = "#EEF2F7"; }}
                            onMouseLeave={function (e) { e.currentTarget.style.background = "#fff"; }}>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>{c.email}</div>
                            <div style={{ fontSize: 11, color: "#94a3b8" }}>{c.label}</div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
              <button onClick={function () { if (recipientEmailInput) addRecipient(requestTarget.id, recipientEmailInput); }} style={{ padding: "9px 16px", borderRadius: 6, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer", whiteSpace: "nowrap" }}>
                Add
              </button>
            </div>

            {recipientError ? <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 6, padding: "7px 10px", fontSize: 12, color: "#b91c1c", marginBottom: 10 }}>{recipientError}</div> : null}

            <div style={{ borderTop: "1px solid #EEF2F7", paddingTop: 10, marginTop: 4 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: "#94a3b8", textTransform: "uppercase", marginBottom: 8 }}>Currently has access</div>
              {recipientsLoading ? (
                <div style={{ color: "#94a3b8", fontSize: 13 }}>Loading…</div>
              ) : recipients.length === 0 ? (
                <div style={{ color: "#94a3b8", fontSize: 13 }}>No one else has access yet.</div>
              ) : (
                recipients.map(function (r) {
                  return (
                    <div key={r.recipient_email} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "7px 0", borderBottom: "1px solid #EEF2F7" }}>
                      <span style={{ fontSize: 13.5, color: "#0F1B2E" }}>{r.recipient_email}</span>
                      <button onClick={function () { removeRecipient(requestTarget.id, r.recipient_email); }} style={{ background: "#fff", border: "1px solid #fecaca", color: "#b91c1c", borderRadius: 6, padding: "4px 10px", fontSize: 11.5, fontWeight: 600, cursor: "pointer" }}>
                        Revoke
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <button onClick={function () { setRequestTarget(null); setRecipientEmailInput(""); setRecipientError(null); }} style={{ marginTop: 18, width: "100%", padding: "9px 16px", borderRadius: 6, border: "1px solid #D8DEE7", background: "#fff", color: "#5b6b80", fontWeight: 600, fontSize: 13, cursor: "pointer" }}>
              Done
            </button>
          </div>
        </div>
      ) : null}

      {confirmDelete ? (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,15,25,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 70, padding: 16 }} onClick={function (e) { if (e.target === e.currentTarget) setConfirmDelete(null); }}>
          <div style={{ background: "#fff", borderRadius: 10, padding: 26, maxWidth: 380, border: "1px solid #D8DEE7" }}>
            <h3 style={{ margin: "0 0 10px", color: "#0F1B2E", fontSize: 16, fontWeight: 700 }}>Delete this analysis?</h3>
            <p style={{ color: "#5b6b80", fontSize: 13.5, lineHeight: 1.5, margin: "0 0 20px" }}>"{confirmDelete.name}" will be permanently removed. This can't be undone.</p>
            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={function () { setConfirmDelete(null); }} style={{ flex: 1, padding: "9px 16px", borderRadius: 6, border: "1px solid #D8DEE7", background: "#fff", color: "#5b6b80", fontWeight: 600, fontSize: 13, cursor: "pointer" }}>No, cancel</button>
              <button onClick={function () {
                if (confirmDelete.kind === "batch") setBatchFiles(function (prev) { return prev.filter(function (x) { return x.id !== confirmDelete.id; }); });
                if (confirmDelete.kind === "uadBatch") setUadBatchFiles(function (prev) { return prev.filter(function (x) { return x.id !== confirmDelete.id; }); });
                if (confirmDelete.kind === "uadSubZip") setUadSubZipEntries(function (prev) { return prev.filter(function (x) { return x.id !== confirmDelete.id; }); });
                if (confirmDelete.kind === "history") deleteFromHistory(confirmDelete.entry);
                setConfirmDelete(null);
              }} style={{ flex: 1, padding: "9px 16px", borderRadius: 6, border: "none", background: "#b91c1c", color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>Yes, delete</button>
            </div>
          </div>
        </div>
      ) : null}

      {authModalNode}

      {/* Global content-width cap for every authenticated view (Single Upload,
          Batch Mode, History, Network, Teams, Account, Bulk Upload all render
          inside this one wrapper) — widened 1400->1600 to match the landing
          page fix (landing.html's --max), so data-dense views (History's
          table, Compare Homes, batch results) make better use of wide
          monitors instead of sitting in a narrow column with large empty
          gutters. Settings-style views with short, non-tabular content
          (Account/Network/Teams cards, the Single/Bulk Upload dropzone rows)
          get their own tighter inner cap below rather than stretching to the
          full 1600px — see the per-view maxWidth wrappers at each call site. */}
      {fakeUser ? (
      // Horizontal padding (28px) matches the header/banner's inner wrapper
      // above exactly, so the tab bar and every view's left/right edges
      // line up with the header/banner's content edges at every viewport
      // width — that alignment, not just sharing the same maxWidth number,
      // is what actually removes the seam.
      <div style={{ maxWidth: 1600, margin: "0 auto", padding: "20px 28px", boxSizing: "border-box" }}>
        {/* Bulk Upload's Batch API pipeline doesn't match the Individual plan's
            usage model (5 included uploads/mo + $6/credit overage) — hidden for
            that plan here, at the inline link below, and guarded at the view
            itself (mode === "bulk" render) in case both entry points are missed.
            Backend also hard-rejects POST /bulk for plan === 'individual'
            (bulk.js) — this is UI convenience, not the actual enforcement. */}
        <div style={{ display: "flex", gap: 6, marginBottom: 24, background: colors.white, borderRadius: radius, padding: 4, border: "1px solid " + colors.line, width: "fit-content", flexWrap: "wrap" }}>
          <a href="/landing.html" style={{ padding: "9px 20px", borderRadius: radius, border: "none", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: fonts.mono, background: "transparent", color: colors.inkMuted, textDecoration: "none", display: "inline-flex", alignItems: "center" }}>Home</a>
          <button onClick={function () {
            // Only reset when actually navigating here FROM another tab —
            // not while already on Single Upload (which would wipe the
            // result the user is still looking at). Needed because the only
            // other path that resets this view is a full page reload (the
            // "Home" link above is a real <a href> to landing.html, not a
            // setMode call — coming back from there remounts the whole app).
            // Same reset shape as ResultView's own onReset prop below.
            if (mode !== "single") { setResult(null); setFile(null); setError(null); setCapacityError(null); }
            setMode("single");
          }} style={tabBtn(mode === "single")}>Single Upload</button>
          <button onClick={function () { setMode("batch"); }} style={tabBtn(mode === "batch")}>Batch Mode</button>
          <button onClick={openHistory} style={tabBtn(mode === "history")}>History</button>
          <button onClick={function () { setMode("connections"); }} style={tabBtn(mode === "connections")}>Network</button>
          {!isIndividualPlan ? (
            <button onClick={function () { setMode("teams"); }} style={tabBtn(mode === "teams")}>Teams</button>
          ) : null}
          {!isIndividualPlan ? (
            <button onClick={function () { setMode("bulk"); }} style={tabBtn(mode === "bulk")}>Bulk Upload</button>
          ) : null}
          <button onClick={function () { setMode("account"); }} style={tabBtn(mode === "account")}>Account</button>
        </div>

        {mode === "single" ? (
          <div>
            {!result && !loading ? (
              // Capped narrower than the (now-widened) global 1600px container —
              // two short drag-and-drop boxes stretched edge to edge on a wide
              // monitor just means more empty space inside each box, not a
              // better layout. Centered so it doesn't look off-balance sitting
              // inside the wider outer column.
              <div style={{ maxWidth: 900, margin: "0 auto" }}>
                <PolicyContextForm value={policyContext} onChange={setPolicyContext} />
                <div style={{ display: "flex", gap: 20, marginBottom: 10, flexWrap: "wrap" }}>
                  <div onDragOver={function (e) { e.preventDefault(); setDragOver(true); }} onDragLeave={function () { setDragOver(false); }} onDrop={onDrop}
                    style={{ flex: "1 1 300px", border: "1.5px dashed " + (dragOver ? colors.brass : colors.line), borderRadius: radius, background: dragOver ? colors.brassSoft : colors.white, minHeight: 280, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", cursor: "pointer", boxSizing: "border-box" }}
                    onClick={function () { document.getElementById("fileInput").click(); }}>
                    <div style={{ width: 48, height: 48, borderRadius: radius, background: colors.paper2, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px", fontSize: 20 }}>📄</div>
                    <div style={headingMono({ fontSize: 16, marginBottom: 6 })}>Upload PDF</div>
                    <div style={{ color: colors.inkMuted, marginBottom: 18, fontSize: 13.5 }}>Drag and drop, or click to select a single PDF appraisal report (15 MB limit)</div>
                    <div style={btnPrimary({ display: "inline-block", padding: "10px 24px" })}>Select PDF</div>
                    <input id="fileInput" type="file" accept="application/pdf" style={{ display: "none" }} onChange={function (e) { if (e.target.files[0]) processFile(e.target.files[0]); }} />
                  </div>

                  <div onDragOver={function (e) { e.preventDefault(); setUadDragOver(true); }} onDragLeave={function () { setUadDragOver(false); }} onDrop={onUadDrop}
                    style={{ flex: "1 1 300px", border: "1.5px dashed " + (uadDragOver ? colors.brass : colors.line), borderRadius: radius, background: uadDragOver ? colors.brassSoft : colors.white, minHeight: 280, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", cursor: "pointer", boxSizing: "border-box" }}
                    onClick={function () { document.getElementById("uadFileInput").click(); }}>
                    <div style={{ width: 48, height: 48, borderRadius: radius, background: colors.paper2, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px", fontSize: 20 }}>🗂️</div>
                    <div style={headingMono({ fontSize: 16, marginBottom: 6 })}>Upload UAD 3.6 ZIP</div>
                    <div style={{ color: colors.inkMuted, marginBottom: 18, fontSize: 13.5 }}>Drag and drop, or click to select one or more UAD 3.6 ZIP exports</div>
                    <div style={btnPrimary({ display: "inline-block", padding: "10px 24px" })}>Select ZIP(s)</div>
                    <input id="uadFileInput" type="file" accept=".zip,application/zip" multiple style={{ display: "none" }} onChange={function (e) { handleUadFiles(e.target.files); }} />
                  </div>
                </div>
                {!isIndividualPlan ? (
                  <div style={{ textAlign: "center", color: colors.inkMuted, fontSize: 12.5, marginBottom: 24 }}>
                    Have a ZIP containing multiple UAD 3.6 ZIP exports? Use{" "}
                    <span onClick={function () { setMode("bulk"); }} style={{ color: colors.brass, cursor: "pointer", fontWeight: 600, textDecoration: "underline" }}>Bulk Upload</span> instead.
                  </div>
                ) : null}
              </div>
            ) : null}
            {uadBatchFiles.length > 0 ? renderBatchResultsPanel({
              entries: uadBatchFiles, setEntries: setUadBatchFiles,
              selectedId: selectedUadBatchId, setSelectedId: setSelectedUadBatchId,
              deleteKind: "uadBatch", resultsLabel: "UAD ZIP Results", backLabel: "UAD ZIP Results",
            }) : null}
            {loading ? (
              <div style={{ background: colors.white, borderRadius: radius, padding: 52, textAlign: "center", border: "1px solid " + colors.line }}>
                <div style={{ fontSize: 40, marginBottom: 16, display: "inline-block", animation: "spin 1s linear infinite" }}>⚙️</div>
                <div style={headingMono({ fontSize: 16, marginBottom: 8 })}>Analyzing Appraisal…</div>
                <div style={{ color: colors.inkMuted, fontSize: 13.5 }}>Reviewing {file ? file.name : ""}</div>
                <style>{"@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}"}</style>
              </div>
            ) : null}
            {error ? <div style={{ background: colors.stampRedSoft, border: "1px solid #e8c4bf", borderRadius: radius, padding: 16, marginBottom: 16, color: colors.stampRed, fontSize: 13.5 }}>{error}</div> : null}
            <CapacityModal capacityError={capacityError} subscriptionStatus={currentAccount && currentAccount.subscription_status} apiFetch={apiFetch} onClose={function () { setCapacityError(null); }} />
            {result ? <ResultView result={result} activeTab={activeTab} setActiveTab={setActiveTab} tabs={tabs} apiFetch={apiFetch} analysisId={result._backendId} onReset={function () { setResult(null); setFile(null); setError(null); setCapacityError(null); }} /> : null}
          </div>
        ) : null}

        {mode === "batch" ? (
          <div>
            {!selectedBatch ? (
              // Capped and centered, same reasoning/width as Single Upload's
              // dropzone row — a single short drag-and-drop card stretched
              // to the full 1600px container is a small island of centered
              // content surrounded by a lot of empty card, not a better
              // layout than a reasonably-sized card centered in the space.
              <div style={{ maxWidth: 560, margin: "0 auto 20px" }}>
                <div onDragOver={function (e) { e.preventDefault(); setBatchDragOver(true); }} onDragLeave={function () { setBatchDragOver(false); }} onDrop={onBatchDrop}
                  style={{ border: "1.5px dashed " + (batchDragOver ? colors.brass : colors.line), borderRadius: radius, background: batchDragOver ? colors.brassSoft : colors.white, minHeight: 280, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", cursor: "pointer", boxSizing: "border-box" }}
                  onClick={function () { document.getElementById("batchInput").click(); }}>
                  <div style={{ width: 48, height: 48, borderRadius: radius, background: colors.paper2, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px", fontSize: 20 }}>📁</div>
                  <div style={headingMono({ fontSize: 16, marginBottom: 6 })}>Upload Multiple 1004 Forms</div>
                  <div style={{ color: colors.inkMuted, marginBottom: 18, fontSize: 13.5 }}>Drag & drop several PDFs, or click to select multiple files (15 MB per PDF)</div>
                  <div style={btnPrimary({ display: "inline-block", padding: "10px 24px" })}>Select PDFs</div>
                  <input id="batchInput" type="file" accept="application/pdf" multiple style={{ display: "none" }} onChange={function (e) { var fs = Array.from(e.target.files || []); if (fs.length) processBatch(fs); }} />
                </div>
              </div>
            ) : null}
            {renderBatchResultsPanel({
              entries: batchFiles, setEntries: setBatchFiles,
              selectedId: selectedBatchId, setSelectedId: setSelectedBatchId,
              deleteKind: "batch", resultsLabel: "Batch Results", backLabel: "Batch Results",
            })}
          </div>
        ) : null}

        {mode === "history" ? (
          <div>
            {selHistEntry ? (function () {
              var idx = hPI.findIndex(function (e) { return e.id === selectedHistoryId; });
              var hasPrev = idx > 0;
              var hasNext = idx >= 0 && idx < hPI.length - 1;
              function navBtn(disabled) {
                return { padding: "8px 16px", borderRadius: 6, border: "1px solid #D8DEE7", background: disabled ? "#EEF2F7" : "#fff", color: disabled ? "#D8DEE7" : "#5b6b80", fontWeight: 600, fontSize: 13, cursor: disabled ? "default" : "pointer" };
              }
              return (
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, flexWrap: "wrap", gap: 8 }}>
                    <button onClick={function () { setSelectedHistoryId(null); }} style={{ background: "#fff", border: "1px solid #D8DEE7", borderRadius: 6, padding: "8px 16px", fontWeight: 600, color: "#5b6b80", fontSize: 13, cursor: "pointer" }}>← Back to History</button>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      {idx >= 0 ? <span style={{ fontSize: 12.5, color: "#94a3b8" }}>{idx + 1} of {hPI.length} on this page</span> : null}
                      <button onClick={function () { if (hasPrev) setSelectedHistoryId(hPI[idx - 1].id); }} disabled={!hasPrev} style={navBtn(!hasPrev)}>‹ Previous</button>
                      <button onClick={function () { if (hasNext) setSelectedHistoryId(hPI[idx + 1].id); }} disabled={!hasNext} style={navBtn(!hasNext)}>Next ›</button>
                    </div>
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 16 }}>
                    {selHistMine && selHistEntry.result ? (
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <button onClick={function () { toggleFavorite(selHistEntry); }} title={selHistEntry.favorite ? "Remove from favorites" : "Add to favorites"} style={{ background: selHistEntry.favorite ? "#fffbeb" : "#fff", border: "1px solid " + (selHistEntry.favorite ? "#fbbf24" : "#D8DEE7"), borderRadius: 6, padding: "8px 14px", fontWeight: 600, fontSize: 13, cursor: "pointer", color: selHistEntry.favorite ? "#92400e" : "#5b6b80", display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ color: selHistEntry.favorite ? "#f59e0b" : "#D8DEE7" }}>★</span> {selHistEntry.favorite ? "Favorited" : "Add to Favorites"}
                        </button>
                        <button onClick={function () { setRequestTarget(selHistEntry); loadRecipients(selHistEntry.id); }} style={{ background: "#fff", color: "#5b6b80", border: "1px solid #D8DEE7", borderRadius: 6, padding: "8px 14px", fontWeight: 600, fontSize: 13, cursor: "pointer" }}>
                          Manage Access
                        </button>
                        <button onClick={function () { setConfirmDelete({ kind: "history", id: selHistEntry.id, name: selHistEntry.name, entry: selHistEntry }); }} style={{ background: "#fef2f2", color: "#b91c1c", border: "1px solid #fecaca", borderRadius: 6, padding: "8px 14px", fontWeight: 600, fontSize: 13, cursor: "pointer" }}>Delete</button>
                      </div>
                    ) : null}
                  </div>
                  {selHistEntry.result ? <ResultView result={selHistEntry.result} activeTab={activeTab} setActiveTab={setActiveTab} tabs={tabs} apiFetch={apiFetch} analysisId={selHistEntry.id} /> : (
                    <div role="status" style={{ padding: 20, border: "1px solid " + colors.line, borderRadius: radius, background: colors.white }}>
                      {selHistEntry.status === "error" ? "Processing could not be confirmed or completed. Refresh History before uploading again." : "Analysis is not complete. Refresh History to check its status."}
                    </div>
                  )}
                </div>
              );
            })() : (
              <div>
                <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button onClick={function () { setHF("mine"); }} style={{ padding: "7px 16px", borderRadius: 6, border: "1px solid #D8DEE7", cursor: "pointer", fontWeight: 600, fontSize: 13, background: historyFilter === "mine" ? "#0F1B2E" : "#fff", color: historyFilter === "mine" ? "#fff" : "#5b6b80" }}>My Analyses ({historyEntries.length}{favCount > 0 ? (" · ★" + favCount) : ""})</button>
                    <button onClick={function () { loadHistory(); loadShared(); }} style={{ padding: "7px 16px", borderRadius: 6, border: "1px solid #D8DEE7", background: "#fff", color: "#5b6b80", cursor: "pointer", fontWeight: 600, fontSize: 13 }}>Refresh</button>
                    <button onClick={function () { setHF("shared"); }} style={{ padding: "7px 16px", borderRadius: 6, border: "1px solid #D8DEE7", cursor: "pointer", fontWeight: 600, fontSize: 13, background: historyFilter === "shared" ? "#0F1B2E" : "#fff", color: historyFilter === "shared" ? "#fff" : "#5b6b80" }}>Shared With Me ({sharedEntries.length})</button>
                  </div>
                  {historyFilter === "mine" ? (
                    <button onClick={downloadHistoryCsv} disabled={exportingCsv} style={{ padding: "7px 16px", borderRadius: 6, border: "1px solid #D8DEE7", background: "#fff", color: "#0F1B2E", fontWeight: 600, fontSize: 13, cursor: exportingCsv ? "default" : "pointer", opacity: exportingCsv ? 0.6 : 1 }}>
                      {exportingCsv ? "Exporting…" : "Export CSV"}
                    </button>
                  ) : null}
                </div>

                {historyError ? <div style={{ background: "#fef2f2", borderRadius: 8, padding: 14, color: "#b91c1c", marginBottom: 14, fontSize: 13 }}>{historyError}</div> : null}
                {csvExportError ? <div style={{ background: "#fef2f2", borderRadius: 8, padding: 14, color: "#b91c1c", marginBottom: 14, fontSize: 13 }}>{csvExportError}</div> : null}

                <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
                  <select value={historyRecFilter} onChange={function (e) { setHR(e.target.value); }} style={{ padding: "7px 12px", borderRadius: 6, border: "1px solid #D8DEE7", fontSize: 13, background: "#fff", color: "#5b6b80", fontWeight: 600, cursor: "pointer" }}>
                    <option value="all">All Recommendations</option>
                    <option value="approve">Looks Good</option>
                    <option value="review">Worth a Closer Look</option>
                    <option value="reject">Needs Careful Review</option>
                  </select>
                  <button onClick={function () { setFavoritesOnly(!favoritesOnly); setHistoryPage(1); }} style={{ padding: "7px 14px", borderRadius: 6, border: "1px solid " + (favoritesOnly ? "#fbbf24" : "#D8DEE7"), background: favoritesOnly ? "#fffbeb" : "#fff", color: favoritesOnly ? "#92400e" : "#5b6b80", fontWeight: 600, fontSize: 13, cursor: "pointer", display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ color: favoritesOnly ? "#f59e0b" : "#D8DEE7" }}>★</span> Favorites Only
                  </button>
                  <div style={{ flex: 1, minWidth: 200, position: "relative" }}>
                    <input value={historySearch} onChange={function (e) { setHS(e.target.value); }} placeholder="Search by name, address, or city..." style={{ width: "100%", padding: "8px 14px 8px 34px", borderRadius: 6, border: "1px solid #D8DEE7", fontSize: 13, background: "#fff", color: "#0F1B2E", boxSizing: "border-box" }} />
                    <span style={{ position: "absolute", left: 12, top: 8, color: "#94a3b8", fontSize: 14 }}>🔍</span>
                    {historySearch ? <button onClick={function () { setHS(""); }} style={{ position: "absolute", right: 8, top: 6, background: "none", border: "none", color: "#94a3b8", cursor: "pointer", fontSize: 16, padding: "2px 6px" }}>×</button> : null}
                  </div>
                  <select value={historyPageSize} onChange={function (e) { setHistoryPageSize(Number(e.target.value)); setHistoryPage(1); }} style={{ padding: "7px 10px", borderRadius: 6, border: "1px solid #D8DEE7", fontSize: 13, background: "#fff", color: "#5b6b80", fontWeight: 600, cursor: "pointer" }}>
                    <option value={25}>25 / page</option>
                    <option value={50}>50 / page</option>
                    <option value={100}>100 / page</option>
                  </select>
                </div>

                {visHist.length === 0 ? (
                  <div style={{ background: colors.white, borderRadius: radius, padding: "52px 24px", textAlign: "center", border: "1px solid " + colors.line }}>
                    <div style={{ width: 44, height: 44, borderRadius: radius, background: colors.paper2, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px", fontSize: 18 }}>📋</div>
                    <div style={headingMono({ fontSize: 15, marginBottom: 6 })}>
                      {historySearch ? "No matching results" : historyFilter === "mine" ? "No analyses yet" : "Nothing shared with you yet"}
                    </div>
                    <div style={{ color: colors.inkMuted, fontSize: 13.5 }}>
                      {historySearch ? ("No results matching \"" + historySearch + "\".") : historyFilter === "mine" ? "Upload a 1004 form to see your first risk score here." : "Reports shared with you by teammates will show up here."}
                    </div>
                  </div>
                ) : (
                  <div>
                    <div style={{ overflowX: "auto" }}>
                      <style>{".hist-row:hover{background:rgba(13,148,136,0.05) !important;}"}</style>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, background: colors.white, borderRadius: radius, overflow: "hidden", border: "1px solid " + colors.line }}>
                        <thead><tr style={{ background: colors.ink }}>
                          <th style={{ color: colors.paper, padding: "11px 14px", textAlign: "center", width: 36, fontFamily: fonts.mono, fontSize: 10.5, letterSpacing: "0.04em", textTransform: "uppercase", fontWeight: 600 }}></th>
                          <th style={{ color: colors.paper, padding: "11px 14px", textAlign: "left", fontFamily: fonts.mono, fontSize: 10.5, letterSpacing: "0.04em", textTransform: "uppercase", fontWeight: 600 }}>File</th>
                          <th style={{ color: colors.paper, padding: "11px 14px", textAlign: "left", fontFamily: fonts.mono, fontSize: 10.5, letterSpacing: "0.04em", textTransform: "uppercase", fontWeight: 600 }}>Address</th>
                          <th style={{ color: colors.paper, padding: "11px 14px", textAlign: "center", fontFamily: fonts.mono, fontSize: 10.5, letterSpacing: "0.04em", textTransform: "uppercase", fontWeight: 600 }}>Saved</th>
                          <th style={{ color: colors.paper, padding: "11px 14px", textAlign: "center", fontFamily: fonts.mono, fontSize: 10.5, letterSpacing: "0.04em", textTransform: "uppercase", fontWeight: 600 }}>Score</th>
                          <th style={{ color: colors.paper, padding: "11px 14px", textAlign: "center", fontFamily: fonts.mono, fontSize: 10.5, letterSpacing: "0.04em", textTransform: "uppercase", fontWeight: 600 }}>Recommendation</th>
                          <th style={{ color: colors.paper, padding: "11px 14px", textAlign: "center", fontFamily: fonts.mono, fontSize: 10.5, letterSpacing: "0.04em", textTransform: "uppercase", fontWeight: 600 }}></th>
                        </tr></thead>
                        <tbody>
                          {hPI.map(function (e, i) {
                            var recBg = null, recFg = null, recLabel = null;
                            var unscoredLocal = e.status === "done" && isLocalPdf(e.result) && e.result.qualityScore == null;
                            var liveRec = historyRecommendation(e);
                            if (liveRec) {
                              var parts = recBadge(liveRec);
                              recBg = parts[0]; recFg = parts[1]; recLabel = unscoredLocal ? "Review Required" : parts[2];
                            }

                            return (
                              <tr key={e.id} className="hist-row" style={{ background: i % 2 === 0 ? colors.paper2 : colors.white, borderBottom: "1px solid " + colors.paper2, transition: "background 0.12s ease" }}>
                                <td style={{ padding: "11px 14px", textAlign: "center" }}>
                                  {historyFilter === "mine" ? (
                                    <button onClick={function () { toggleFavorite(e); }} title={e.favorite ? "Remove from favorites" : "Add to favorites"} style={{ background: "none", border: "none", cursor: "pointer", fontSize: 17, color: e.favorite ? "#f59e0b" : colors.line, padding: 0, lineHeight: 1 }}>★</button>
                                  ) : (e.favorite ? <span style={{ fontSize: 17, color: "#f59e0b" }}>★</span> : null)}
                                </td>
                                <td style={{ padding: "11px 14px", fontWeight: 600, color: colors.ink, maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis" }}>{e.name}</td>
                                <td style={{ padding: "11px 14px", color: colors.inkMuted }}>{e.result && e.result.subject ? e.result.subject.address : "—"}</td>
                                <td style={{ padding: "11px 14px", textAlign: "center", color: colors.inkFaint, fontSize: 12, fontFamily: fonts.mono }}>{e.savedAt ? new Date(e.savedAt).toLocaleDateString() : "—"}</td>
                                <td style={{ padding: "11px 14px", textAlign: "center", fontWeight: 700, fontFamily: fonts.mono, fontVariantNumeric: "tabular-nums", color: scoreColor(e.result ? e.result.qualityScore : null) }}>{e.result ? (e.result.qualityScore != null ? e.result.qualityScore : unscoredLocal ? "Not Scored" : "—") : "—"}</td>
                                <td style={{ padding: "11px 14px", textAlign: "center" }}>
                                  {!e.result ? <span style={{ color: e.status === "error" ? colors.stampRed : colors.inkMuted, fontWeight: 600 }}>{e.status === "error" ? "Processing Error" : e.status === "pending" ? "Pending" : e.status === "processing" ? "Processing" : "Result Unavailable"}</span> : null}
                                  {recLabel ? <span style={{ background: recBg, color: recFg, padding: "4px 11px", borderRadius: BR, fontWeight: 700, fontSize: 11, fontFamily: fonts.mono }}>{recLabel}</span> : null}
                                </td>
                                <td style={{ padding: "11px 14px", textAlign: "center" }}>
                                  <div style={{ display: "flex", gap: 6, justifyContent: "center" }}>
                                    {e.result ? <button onClick={function () { setSelectedHistoryId(e.id); }} style={btnPrimary({ padding: "5px 12px", fontSize: 12 })}>View</button> : null}
                                    {historyFilter === "mine" ? <button onClick={function () { setConfirmDelete({ kind: "history", id: e.id, name: e.name, entry: e }); }} title="Delete" style={{ background: colors.white, color: colors.stampRed, border: "1px solid #fecaca", borderRadius: radius, padding: "5px 9px", fontSize: 13, cursor: "pointer" }}>🗑</button> : null}
                                    {historyFilter === "mine" && e.result ? <button onClick={function () { setRequestTarget(e); loadRecipients(e.id); }} title="Manage who can view this report" style={{ background: colors.white, color: colors.brass, border: "1px solid #99E6DD", borderRadius: radius, padding: "5px 9px", fontSize: 11, cursor: "pointer" }}>Manage Access</button> : null}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <PaginationBar page={hPC} totalPages={hTP} start={hPS} pageSize={historyPageSize} totalItems={visHist.length} onPage={setHistoryPage} />
                  </div>
                )}
              </div>
            )}
          </div>
        ) : null}

        {/* Network/Teams/Account are settings-style views — short labels,
            badges, and narrow form rows inside cards, not tabular/data-dense
            content. Capped narrower than the (now-widened) 1600px outer
            container so their cards don't stretch into mostly-empty white
            space on a wide monitor, same reasoning as the Upload dropzone
            caps above. */}
        {mode === "connections" ? <div style={{ maxWidth: 800, margin: "0 auto" }}><ConnectionsTab apiFetch={apiFetch} /></div> : null}

        {mode === "teams" && isIndividualPlan ? (
          // Defense-in-depth guard, same pattern as the Bulk Upload one
          // above — the nav tab is already hidden, so this should be
          // unreachable in normal use (e.g. stale mode state from a plan
          // downgrade, or the browser back button after leaving the tab
          // open), but shouldn't be silently reachable if it is.
          <div style={{ background: colors.stampRedSoft, border: "1px solid #e8c4bf", borderRadius: radius, padding: 16, color: colors.stampRed, fontSize: 13.5 }}>
            Teams isn't available on the Individual plan. Individual accounts are limited to a single user.
          </div>
        ) : mode === "teams" ? (
          <div style={{ maxWidth: 800, margin: "0 auto" }}><TeamsTab apiFetch={apiFetch} /></div>
        ) : null}

        {mode === "account" ? <div style={{ maxWidth: 800, margin: "0 auto" }}><AccountTab apiFetch={apiFetch} /></div> : null}

        {mode === "bulk" && isIndividualPlan ? (
          // Defense-in-depth guard — both entry points into mode "bulk" are
          // already gated above, so this should be unreachable in normal
          // use, but a hidden nav button alone would leave the view itself
          // silently reachable if that assumption ever broke.
          <div style={{ background: colors.stampRedSoft, border: "1px solid #e8c4bf", borderRadius: radius, padding: 16, color: colors.stampRed, fontSize: 13.5 }}>
            Bulk Upload isn't available on the Individual plan. Use Single Upload or Batch Mode instead.
          </div>
        ) : mode === "bulk" ? (
          <BulkUploadTab
            apiFetch={apiFetch}
            subscriptionStatus={currentAccount && currentAccount.subscription_status}
            onUadSubZipResults={enrichAndStoreUadSubZipResults}
            uadSubZipEntries={uadSubZipEntries}
            uadSubZipPanelNode={renderBatchResultsPanel({
              entries: uadSubZipEntries, setEntries: setUadSubZipEntries,
              selectedId: selectedUadSubZipId, setSelectedId: setSelectedUadSubZipId,
              deleteKind: "uadSubZip", resultsLabel: "UAD Sub-ZIP Results", backLabel: "UAD Sub-ZIP Results",
            })}
          />
        ) : null}

        {/* Minimal footer, visible across every authenticated view since it's
            inside the same shared content wrapper as the tab bar/views above
            — same three legal-doc links already used on the signup form
            (App.jsx's auth modal), just surfaced persistently for users who
            are already logged in and past that screen. */}
        <div style={{ marginTop: 40, paddingTop: 16, borderTop: "1px solid " + colors.line, display: "flex", gap: 20, flexWrap: "wrap", fontSize: 12, color: colors.inkFaint }}>
          <a href="/terms" target="_blank" rel="noopener noreferrer" style={{ color: colors.inkFaint, textDecoration: "underline" }}>Terms of Service</a>
          <a href="/privacy" target="_blank" rel="noopener noreferrer" style={{ color: colors.inkFaint, textDecoration: "underline" }}>Privacy Policy</a>
          <a href="/disclaimer" target="_blank" rel="noopener noreferrer" style={{ color: colors.inkFaint, textDecoration: "underline" }}>AI & Fair Housing Disclaimer</a>
        </div>
      </div>
      ) : (
        <iframe
          src="/landing.html"
          title="CompCheck"
          style={{ display: "block", width: "100%", height: "100vh", border: "none" }}
        />
      )}
    </div>
  );
}
