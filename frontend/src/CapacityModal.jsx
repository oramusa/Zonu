// frontend/src/CapacityModal.jsx
//
// Shown when a POST /analyze or /bulk upload is blocked by the backend's
// insufficient_upload_capacity response (checkAndConsumeUpload in db.js —
// see its own comments for the underlying $19/mo + 5 included uploads +
// $6/credit overage model). Previously rendered as an inline red banner
// (easy to miss/dismiss by scrolling past) with "Buy Credit Pack" as the
// only action, even for someone with no subscription at all, for whom a
// one-off $6/upload credit is worse value than the $19/mo plan (5 included
// uploads = $3.80/upload). This is a modal instead — same overlay pattern
// already used elsewhere in App.jsx (Manage Access / Delete confirmation:
// position:fixed, inset:0, click-outside-to-dismiss) — reused rather than
// inventing a new one, per that same "reuse what already exists" reasoning.
//
// Single shared component so App.jsx (single upload) and BulkUploadTab.jsx
// (bulk upload) don't each carry their own copy of the subscribe/buy-credits
// checkout logic — same "avoid a third copy of this pattern" principle
// already applied to BatchResultsPanel.jsx.
//
// Usage:
//   <CapacityModal capacityError={capacityError} subscriptionStatus={currentAccount && currentAccount.subscription_status} apiFetch={apiFetch} onClose={function () { setCapacityError(null); }} />

import React, { useState } from "react";
import { colors, fonts, radius, btnPrimary } from "./theme";

// Preset amounts + $6 minimum/$500 max validation — same flexible-amount
// credit-pack model as AccountTab.jsx's purchase UI (2026-07-24, replaced
// the old fixed $25 pack). Reused here rather than reinvented so both
// surfaces stay in sync — same "one copy of this logic" principle CLAUDE.md
// flags repeatedly for this codebase's past duplication bugs.
//
// Minimum is $6, not $5 (found 2026-08-06) — matches OVERAGE_CREDIT_COST_CENTS
// (backend/src/db.js) exactly, the real per-upload overage rate this
// modal's own error text quotes. A $5 preset/minimum was strictly less than
// what a single upload actually costs, so buying the smallest preset would
// never actually unlock an upload — the user would return and hit the same
// insufficient_upload_capacity block immediately.
var CREDIT_PACK_PRESETS_USD = [6, 10, 25, 50];
var CREDIT_PACK_MIN_USD = 6;

export default function CapacityModal(props) {
  var capacityError = props.capacityError;
  var subscriptionStatus = props.subscriptionStatus;
  var apiFetch = props.apiFetch;
  var onClose = props.onClose;

  var subscribingState = useState(false); var subscribing = subscribingState[0], setSubscribing = subscribingState[1];
  var buyingCreditsState = useState(false); var buyingCredits = buyingCreditsState[0], setBuyingCredits = buyingCreditsState[1];
  var actionErrorState = useState(null); var actionError = actionErrorState[0], setActionError = actionErrorState[1];
  var customCreditAmountState = useState(""); var customCreditAmount = customCreditAmountState[0], setCustomCreditAmount = customCreditAmountState[1];

  if (!capacityError) return null;

  var customCreditAmountIsValid = customCreditAmount !== "" && !isNaN(Number(customCreditAmount)) && Number(customCreditAmount) >= CREDIT_PACK_MIN_USD;

  // Someone with an active subscription who's exhausted this cycle's 5
  // included uploads has already made the "I use this regularly" decision —
  // subscribing again isn't a real option for them, so Buy Credit Pack is
  // their only action. Everyone else (no subscription yet, or a lapsed one)
  // sees ONLY Subscribe — credit packs are deliberately not offered here at
  // all, not even as a secondary option: they're exclusively for subscribed
  // users covering overage, not a way to skip subscribing entirely.
  var hasActiveSubscription = subscriptionStatus === "active";

  function startSubscription() {
    setActionError(null);
    setSubscribing(true);
    (async function () {
      try {
        var resp = await apiFetch("/billing/checkout/subscription", { method: "POST" });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not start checkout.");
        window.location.href = data.url;
      } catch (e) {
        setActionError(e.message || "Could not start checkout.");
        setSubscribing(false);
      }
    })();
  }

  function buyCreditPack(amountCents) {
    setActionError(null);
    setBuyingCredits(true);
    (async function () {
      try {
        var resp = await apiFetch("/billing/checkout/credit-pack", {
          method: "POST",
          body: JSON.stringify({ amountCents: amountCents }),
        });
        var data = await resp.json();
        if (!resp.ok) {
          if (data.error === "amount_exceeds_self_serve_maximum") {
            throw new Error("Need more? Contact us about volume pricing.");
          }
          throw new Error(data.error || "Could not start checkout.");
        }
        window.location.href = data.url;
      } catch (e) {
        setActionError(e.message || "Could not start checkout.");
        setBuyingCredits(false);
      }
    })();
  }

  var busy = subscribing || buyingCredits;

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(10,15,25,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 80, padding: 16 }}
      onClick={function (e) { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div style={{ background: colors.white, borderRadius: 10, padding: 26, maxWidth: 420, width: "100%", border: "1px solid " + colors.line, position: "relative" }}>
        <button
          onClick={onClose}
          disabled={busy}
          aria-label="Close"
          style={{ position: "absolute", top: 14, right: 14, background: "none", border: "none", fontSize: 18, color: colors.inkFaint, cursor: busy ? "default" : "pointer", padding: 4, lineHeight: 1 }}
        >×</button>

        <h3 style={{ margin: "0 0 10px", color: colors.ink, fontSize: 16, fontWeight: 700, fontFamily: fonts.mono, paddingRight: 20 }}>
          {hasActiveSubscription ? "Out of included uploads" : "Upload limit reached"}
        </h3>
        {/* checkAndConsumeUpload (db.js) has no concept of subscription
            status — it only looks at monthly_uploads_included/used and
            credits_balance_cents — so the raw backend message is identical
            either way, always mentioning credits and the $6 overage rate.
            That's accurate and actionable for the subscribed-exhausted case
            (they're being offered a credit pack), but confusing for a
            non-subscribed user who isn't being offered credits at all —
            display a message matching the actual action shown instead of
            the raw backend text for that case. Fixed here (display-only),
            not in db.js — no backend/error-shape change needed. */}
        <p style={{ color: colors.stampRed, fontSize: 13.5, lineHeight: 1.5, margin: "0 0 20px" }}>
          {hasActiveSubscription ? capacityError.message : "You need an active subscription to analyze reports. Subscribe to get started."}
        </p>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {hasActiveSubscription ? (
            // Same preset+custom-amount credit-pack UI as AccountTab.jsx —
            // reused, not reinvented (see that file's buyCreditPack/
            // customCreditAmountIsValid for the canonical version). Presets
            // wrap (flexWrap) since the modal (maxWidth 420, padding 26 —
            // ~368px of usable width) is narrower than AccountTab's card.
            <React.Fragment>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {CREDIT_PACK_PRESETS_USD.map(function (amt) {
                  return (
                    <button key={amt} onClick={function () { buyCreditPack(amt * 100); }} disabled={busy} style={{ flex: "1 1 auto", padding: "9px 12px", borderRadius: radius, border: "1px solid " + colors.line, background: colors.white, color: colors.ink, fontWeight: 700, fontSize: 13, cursor: busy ? "default" : "pointer", opacity: buyingCredits ? 0.6 : 1 }}>
                      ${amt}
                    </button>
                  );
                })}
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span style={{ fontSize: 13, color: colors.inkMuted }}>$</span>
                <input
                  type="number"
                  min={CREDIT_PACK_MIN_USD}
                  step="1"
                  value={customCreditAmount}
                  onChange={function (e) { setCustomCreditAmount(e.target.value); }}
                  placeholder="Custom amount"
                  disabled={busy}
                  style={{ flex: 1, minWidth: 0, padding: "8px 10px", borderRadius: radius, border: "1px solid " + colors.line, fontSize: 13.5, color: colors.ink, background: colors.white, boxSizing: "border-box" }}
                />
                <button
                  onClick={function () { buyCreditPack(Math.round(Number(customCreditAmount) * 100)); }}
                  disabled={busy || !customCreditAmountIsValid}
                  style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: colors.ink, color: "#fff", fontWeight: 700, fontSize: 13, cursor: (busy || !customCreditAmountIsValid) ? "default" : "pointer", opacity: (busy || !customCreditAmountIsValid) ? 0.6 : 1 }}
                >
                  {buyingCredits ? "Redirecting…" : "Buy"}
                </button>
              </div>
              <div style={{ fontSize: 11.5, color: colors.inkFaint, textAlign: "center" }}>Minimum ${CREDIT_PACK_MIN_USD}</div>
            </React.Fragment>
          ) : (
            <React.Fragment>
              <button onClick={startSubscription} disabled={busy} style={btnPrimary({ opacity: subscribing ? 0.6 : 1, cursor: busy ? "default" : "pointer" })}>
                {subscribing ? "Redirecting…" : "Subscribe — $19/month"}
              </button>
              <div style={{ fontSize: 11.5, color: colors.inkFaint, textAlign: "center", marginTop: -4 }}>Includes 5 uploads/month</div>
            </React.Fragment>
          )}

          {actionError ? <div style={{ color: colors.stampRed, fontSize: 12 }}>{actionError}</div> : null}

          <button
            onClick={onClose}
            disabled={busy}
            style={{ background: "none", border: "none", color: colors.inkMuted, fontSize: 12.5, cursor: busy ? "default" : "pointer", padding: "4px 0", textDecoration: "underline" }}
          >
            Maybe later
          </button>
        </div>
      </div>
    </div>
  );
}
