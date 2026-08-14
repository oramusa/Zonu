// frontend/src/AccountTab.jsx
//
// Shows the current user's billing account: plan, seat usage, and members.
// Account owners can upgrade Individual -> Team and manage seats (add/remove
// members by email). This is a billing/seat concept, separate from the
// Teams feature (which stays an internal organizational tool).
//
// Usage in App.jsx:
//   import AccountTab from "./AccountTab";
//   <button onClick={() => setMode("account")}>Account</button>
//   {mode === "account" ? <AccountTab apiFetch={apiFetch} /> : null}

import React, { useState, useCallback, useEffect } from "react";
import { colors, fonts, radius } from "./theme";

// Minimum is $6, not $5 (found 2026-08-06) — matches OVERAGE_CREDIT_COST_CENTS
// (backend/src/db.js) exactly, the real per-upload overage rate. A $5
// preset/minimum was strictly less than what a single upload actually
// costs, so buying the smallest preset would never unlock an upload. Same
// fix applied in CapacityModal.jsx, which has the identical preset/custom
// credit-pack UI — keep both in sync.
var CREDIT_PACK_PRESETS_USD = [6, 10, 25, 50];
var CREDIT_PACK_MIN_USD = 6;

export default function AccountTab(props) {
  var apiFetch = props.apiFetch;

  var accountState = useState(null); var account = accountState[0], setAccount = accountState[1];
  var loadingState = useState(true); var loading = loadingState[0], setLoading = loadingState[1];
  var errorState = useState(null); var error = errorState[0], setError = errorState[1];

  var addEmailState = useState(""); var addEmail = addEmailState[0], setAddEmail = addEmailState[1];
  var addErrorState = useState(null); var addError = addErrorState[0], setAddError = addErrorState[1];

  var subscribingState = useState(false); var subscribing = subscribingState[0], setSubscribing = subscribingState[1];
  var subscribeErrorState = useState(null); var subscribeError = subscribeErrorState[0], setSubscribeError = subscribeErrorState[1];
  var buyingCreditsState = useState(false); var buyingCredits = buyingCreditsState[0], setBuyingCredits = buyingCreditsState[1];
  var buyCreditsErrorState = useState(null); var buyCreditsError = buyCreditsErrorState[0], setBuyCreditsError = buyCreditsErrorState[1];
  var customCreditAmountState = useState(""); var customCreditAmount = customCreditAmountState[0], setCustomCreditAmount = customCreditAmountState[1];
  var openingPortalState = useState(false); var openingPortal = openingPortalState[0], setOpeningPortal = openingPortalState[1];
  var portalErrorState = useState(null); var portalError = portalErrorState[0], setPortalError = portalErrorState[1];

  var loadAccount = useCallback(function () {
    return (async function () {
      setLoading(true);
      setError(null);
      try {
        var resp = await apiFetch("/account");
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not load account.");
        setAccount(data);
      } catch (e) {
        setError(e.message || "Could not load account.");
      } finally {
        setLoading(false);
      }
    })();
  }, [apiFetch]);

  useEffect(function () { loadAccount(); }, [loadAccount]);

  function startSubscription() {
    setSubscribeError(null);
    setSubscribing(true);
    (async function () {
      try {
        var resp = await apiFetch("/billing/checkout/subscription", { method: "POST" });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not start checkout.");
        window.location.href = data.url;
      } catch (e) {
        setSubscribeError(e.message || "Could not start checkout.");
        setSubscribing(false);
      }
    })();
  }

  function buyCreditPack(amountCents) {
    setBuyCreditsError(null);
    setBuyingCredits(true);
    (async function () {
      try {
        var resp = await apiFetch("/billing/checkout/credit-pack", {
          method: "POST",
          body: JSON.stringify({ amountCents: amountCents })
        });
        var data = await resp.json();
        if (!resp.ok) {
          // Distinct code from the backend's amount-validation error — branch
          // on it specifically rather than showing the generic message, per
          // the actual error shape the backend returns for this case.
          if (data.error === "amount_exceeds_self_serve_maximum") {
            throw new Error("Need more? Contact us about volume pricing.");
          }
          throw new Error(data.error || "Could not start checkout.");
        }
        window.location.href = data.url;
      } catch (e) {
        setBuyCreditsError(e.message || "Could not start checkout.");
        setBuyingCredits(false);
      }
    })();
  }

  function openBillingPortal() {
    setPortalError(null);
    setOpeningPortal(true);
    (async function () {
      try {
        var resp = await apiFetch("/billing/portal", { method: "POST" });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not open billing portal.");
        window.location.href = data.url;
      } catch (e) {
        setPortalError(e.message || "Could not open billing portal.");
        setOpeningPortal(false);
      }
    })();
  }

  function addMember() {
    setAddError(null);
    if (!addEmail.trim()) return;
    (async function () {
      try {
        var resp = await apiFetch("/account/members", {
          method: "POST",
          body: JSON.stringify({ email: addEmail.trim() })
        });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not add member.");
        setAddEmail("");
        loadAccount();
      } catch (e) {
        setAddError(e.message || "Could not add member.");
      }
    })();
  }

  function removeMember(userId) {
    (async function () {
      try {
        var resp = await apiFetch("/account/members/" + userId, { method: "DELETE" });
        if (!resp.ok) { var d = await resp.json(); throw new Error(d.error || "Could not remove member."); }
        loadAccount();
      } catch (e) { setError(e.message || "Could not remove member."); }
    })();
  }

  var card = { background: "#fff", borderRadius: radius, border: "1px solid #D8DEE7", padding: 20, marginBottom: 18 };
  var sectionTitle = { fontWeight: 700, fontSize: 14, color: "#0F1B2E", marginBottom: 12 };
  var rowStyle = { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 0", borderBottom: "1px solid #EEF2F7" };

  function smallBtn(bg, fg, border) {
    return { background: bg, color: fg, border: "1px solid " + border, borderRadius: radius, padding: "5px 12px", fontWeight: 600, fontSize: 12, cursor: "pointer" };
  }

  function planLabel(plan) {
    if (plan === "individual") return "Individual";
    if (plan === "team") return "Team / Professional";
    if (plan === "enterprise") return "Enterprise";
    return plan;
  }

  function planBadgeColor(plan) {
    if (plan === "individual") return ["rgba(13,148,136,0.08)", "#0D9488", "#99E6DD"];
    if (plan === "team") return ["#f0fdf4", "#166534", "#bbf7d0"];
    return ["#fef3c7", "#92400e", "#fde68a"];
  }

  if (loading) {
    return <div style={{ textAlign: "center", padding: 40, color: "#94a3b8" }}>Loading your account…</div>;
  }

  if (error && !account) {
    return <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: radius, padding: 14, color: "#DC2626", fontSize: 13 }}>{error}</div>;
  }

  if (!account) return null;

  var isOwner = account.my_role === "owner";
  var isInvoiced = account.billing_type === "invoiced";
  var memberCount = account.members.length;
  var seatLimit = account.seat_limit;
  var overSeatLimit = memberCount > seatLimit;
  var atSeatLimit = memberCount >= seatLimit;
  var badgeParts = planBadgeColor(account.plan);
  var customCreditAmountIsValid = customCreditAmount !== "" && !isNaN(Number(customCreditAmount)) && Number(customCreditAmount) >= CREDIT_PACK_MIN_USD;

  function formatCents(cents) {
    if (cents == null) return null;
    return "$" + (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  return (
    <div>
      {error ? <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: radius, padding: 14, color: "#DC2626", marginBottom: 16, fontSize: 13 }}>{error}</div> : null}

      <div style={card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}>
          <div>
            <div style={sectionTitle}>Your Plan</div>
            <div style={{ display: "inline-block", background: badgeParts[0], color: badgeParts[1], border: "1px solid " + badgeParts[2], padding: "6px 14px", borderRadius: radius, fontWeight: 700, fontSize: 14 }}>
              {planLabel(account.plan)}
            </div>
            <div style={{ marginTop: 10, fontSize: 13, color: "#5b6b80" }}>
              {memberCount} of {seatLimit} included seat{seatLimit === 1 ? "" : "s"} used
              {overSeatLimit && !isInvoiced ? <span style={{ color: "#92400e", fontWeight: 600 }}> · over included seats, additional seats may incur a per-seat charge</span> : null}
              {overSeatLimit && isInvoiced ? <span style={{ color: "#92400e", fontWeight: 600 }}> · over your contracted seat count, contact your account manager to adjust</span> : null}
            </div>
            <div style={{ marginTop: 4, fontSize: 12, color: "#94a3b8" }}>Your role: {isOwner ? "Owner" : account.my_role}</div>
          </div>
        </div>
      </div>

      {isOwner && account.plan === "individual" ? (
        <div style={card}>
          <div style={sectionTitle}>Individual Plan</div>
          {account.subscription_status === "active" ? (
            <div>
              <div style={{ fontSize: 13.5, color: "#0F1B2E", marginBottom: 6 }}>
                {account.monthly_uploads_used} of {account.monthly_uploads_included} included uploads used this cycle
              </div>
              {account.billing_cycle_reset_at ? (
                <div style={{ fontSize: 12, color: "#94a3b8", marginBottom: 12 }}>
                  Resets {new Date(account.billing_cycle_reset_at).toLocaleDateString()}
                </div>
              ) : null}
              <div style={{ fontSize: 13, color: "#5b6b80", marginBottom: 10 }}>
                Extra credits balance: {formatCents(account.credits_balance_cents || 0)}
              </div>
              <button onClick={openBillingPortal} disabled={openingPortal} style={{ padding: "9px 16px", borderRadius: radius, border: "1px solid #D8DEE7", background: "#fff", color: "#0F1B2E", fontWeight: 700, fontSize: 13, cursor: openingPortal ? "default" : "pointer", opacity: openingPortal ? 0.6 : 1, marginBottom: 14 }}>
                {openingPortal ? "Redirecting…" : "Manage Subscription"}
              </button>
              {portalError ? <div style={{ color: "#DC2626", fontSize: 12, marginBottom: 10 }}>{portalError}</div> : null}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                {CREDIT_PACK_PRESETS_USD.map(function (amt) {
                  return (
                    <button key={amt} onClick={function () { buyCreditPack(amt * 100); }} disabled={buyingCredits} style={{ padding: "9px 16px", borderRadius: radius, border: "1px solid #D8DEE7", background: "#fff", color: "#0F1B2E", fontWeight: 700, fontSize: 13, cursor: buyingCredits ? "default" : "pointer", opacity: buyingCredits ? 0.6 : 1 }}>
                      ${amt}
                    </button>
                  );
                })}
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span style={{ fontSize: 13, color: "#5b6b80" }}>$</span>
                <input
                  type="number"
                  min={CREDIT_PACK_MIN_USD}
                  step="1"
                  value={customCreditAmount}
                  onChange={function (e) { setCustomCreditAmount(e.target.value); }}
                  placeholder="Custom amount"
                  style={{ width: 110, padding: "8px 10px", borderRadius: radius, border: "1px solid #D8DEE7", fontSize: 13.5, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }}
                />
                {customCreditAmountIsValid ? (
                  <button onClick={function () { buyCreditPack(Math.round(Number(customCreditAmount) * 100)); }} disabled={buyingCredits} style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: buyingCredits ? "default" : "pointer", opacity: buyingCredits ? 0.6 : 1 }}>
                    {buyingCredits ? "Redirecting…" : "Buy"}
                  </button>
                ) : (
                  <button disabled style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: "default", opacity: 0.6 }}>
                    Buy
                  </button>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: "#94a3b8", marginTop: 6 }}>Minimum ${CREDIT_PACK_MIN_USD}</div>
              {buyCreditsError ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 8 }}>{buyCreditsError}</div> : null}
            </div>
          ) : account.subscription_status === "past_due" ? (
            <div>
              <div style={{ background: "#fef3c7", border: "1px solid #fde68a", borderRadius: radius, padding: 10, fontSize: 12.5, color: "#92400e", marginBottom: 12 }}>
                Your last payment failed. Update your payment method to restore included uploads.
              </div>
              <button onClick={openBillingPortal} disabled={openingPortal} style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: openingPortal ? "default" : "pointer", opacity: openingPortal ? 0.6 : 1 }}>
                {openingPortal ? "Redirecting…" : "Update Payment Method"}
              </button>
              {portalError ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 8 }}>{portalError}</div> : null}
            </div>
          ) : (
            // REVERTED (2026-08-05): back to the subscribe-only pitch — the
            // 2026-07-31 "always show usage stats, 5/month is free
            // regardless of subscription" change is reversed. A
            // non-subscribed account genuinely has monthly_uploads_included
            // = 0 now, so showing "0 of 0 included uploads used" here would
            // be a confusing, technically-true-but-useless number rather
            // than the withheld-but-real data it was before.
            <div>
              <p style={{ color: "#64748b", fontSize: 12.5, lineHeight: 1.5, margin: "0 0 14px" }}>
                $19/month includes 5 appraisal uploads. Additional uploads are available as credit packs.
              </p>
              <button onClick={startSubscription} disabled={subscribing} style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: subscribing ? "default" : "pointer", opacity: subscribing ? 0.6 : 1 }}>
                {subscribing ? "Redirecting…" : "Subscribe — $19/month"}
              </button>
              {subscribeError ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 8 }}>{subscribeError}</div> : null}
            </div>
          )}
        </div>
      ) : null}

      {isInvoiced ? (
        <div style={card}>
          <div style={sectionTitle}>Prepaid Credits Balance</div>
          <div style={{ fontFamily: "monospace", fontSize: 28, fontWeight: 700, color: account.credits_balance_cents > 0 ? "#166534" : "#DC2626" }}>
            {formatCents(account.credits_balance_cents || 0)}
          </div>
          <div style={{ fontSize: 12.5, color: "#94a3b8", marginTop: 6 }}>
            Bulk uploads draw down from this balance automatically. Contact your account manager to add credits.
          </div>
        </div>
      ) : null}

      {isInvoiced ? (
        <div style={card}>
          <div style={sectionTitle}>Contract Details</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {account.custom_price_cents != null ? (
              <div style={{ background: "#EEF2F7", borderRadius: radius, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>Contract Price</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{formatCents(account.custom_price_cents)}</div>
              </div>
            ) : null}
            {account.payment_terms ? (
              <div style={{ background: "#EEF2F7", borderRadius: radius, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>Payment Terms</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{account.payment_terms}</div>
              </div>
            ) : null}
            {account.contract_start_date ? (
              <div style={{ background: "#EEF2F7", borderRadius: radius, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>Contract Start</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{new Date(account.contract_start_date).toLocaleDateString()}</div>
              </div>
            ) : null}
            {account.contract_end_date ? (
              <div style={{ background: "#EEF2F7", borderRadius: radius, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>Contract End</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{new Date(account.contract_end_date).toLocaleDateString()}</div>
              </div>
            ) : null}
            {account.billing_contact_email ? (
              <div style={{ background: "#EEF2F7", borderRadius: radius, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>Billing Contact</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{account.billing_contact_email}</div>
              </div>
            ) : null}
          </div>
          {account.contract_notes ? (
            <div style={{ marginTop: 12, padding: "10px 14px", background: "#EEF2F7", borderRadius: radius, fontSize: 13, color: "#5b6b80", lineHeight: 1.6 }}>
              {account.contract_notes}
            </div>
          ) : null}
          <div style={{ marginTop: 12, fontSize: 12, color: "#94a3b8" }}>
            This account is billed by invoice under a negotiated contract, not by card on file. Contact your account manager for any changes.
          </div>
        </div>
      ) : null}

      {isOwner && account.plan !== "individual" ? (
        <div style={card}>
          <div style={sectionTitle}>Add a Seat</div>
          {atSeatLimit ? (
            <div style={{ background: "#fef3c7", border: "1px solid #fde68a", borderRadius: radius, padding: 10, fontSize: 12.5, color: "#92400e", marginBottom: 10 }}>
              You've used all {seatLimit} included seat{seatLimit === 1 ? "" : "s"} on this account. Remove an existing member, or contact us to increase your plan's seat limit.
            </div>
          ) : null}
          <div style={{ display: "flex", gap: 8 }}>
            <input
              value={addEmail}
              onChange={function (e) { setAddEmail(e.target.value); }}
              onKeyDown={function (e) { if (e.key === "Enter" && !atSeatLimit) addMember(); }}
              placeholder="teammate@company.com"
              disabled={atSeatLimit}
              style={{ flex: 1, padding: "9px 12px", borderRadius: radius, border: "1px solid #D8DEE7", fontSize: 13.5, color: "#0F1B2E", background: atSeatLimit ? "#EEF2F7" : "#fff", boxSizing: "border-box" }}
            />
            <button onClick={addMember} disabled={atSeatLimit} style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: atSeatLimit ? "#D8DEE7" : "#0F1B2E", color: atSeatLimit ? "#94a3b8" : "#fff", fontWeight: 700, fontSize: 13, cursor: atSeatLimit ? "default" : "pointer", whiteSpace: "nowrap" }}>
              Add Seat
            </button>
          </div>
          {addError ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 8 }}>{addError}</div> : null}
          <div style={{ color: "#94a3b8", fontSize: 12, marginTop: 8 }}>They must already have an account with that email. Adding them moves them out of any account they currently belong to.</div>
        </div>
      ) : null}

      <div style={card}>
        <div style={sectionTitle}>Members ({memberCount})</div>
        {account.members.map(function (m) {
          return (
            <div key={m.id} style={rowStyle}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>{m.email}</div>
                <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{m.role === "owner" ? "Owner" : "Member"}{m.org_name ? " · " + m.org_name : ""}</div>
              </div>
              {isOwner && m.role !== "owner" ? (
                <button onClick={function () { removeMember(m.id); }} style={smallBtn("#fff", "#DC2626", "#fecaca")}>Remove</button>
              ) : null}
            </div>
          );
        })}
      </div>

      <div style={card}>
        <div style={sectionTitle}>Legal</div>
        <div style={{ display: "flex", gap: 20, flexWrap: "wrap", fontSize: 13, color: "#5b6b80" }}>
          <a href="/terms" target="_blank" rel="noopener noreferrer" style={{ color: "#0D9488", fontWeight: 600, textDecoration: "underline" }}>Terms of Service</a>
          <a href="/privacy" target="_blank" rel="noopener noreferrer" style={{ color: "#0D9488", fontWeight: 600, textDecoration: "underline" }}>Privacy Policy</a>
          <a href="/disclaimer" target="_blank" rel="noopener noreferrer" style={{ color: "#0D9488", fontWeight: 600, textDecoration: "underline" }}>AI & Fair Housing Disclaimer</a>
        </div>
      </div>
    </div>
  );
}