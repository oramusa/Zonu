// frontend/src/TeamsTab.jsx
//
// Lets a user create multiple teams, add/remove members (owner only),
// and move a member from one of their teams into another. Distinct from
// the auto-grouped org_name "My Team" feature in ConnectionsTab — these
// are explicit, owner-managed teams.
//
// Usage in App.jsx:
//   import TeamsTab from "./TeamsTab";
//   <button onClick={() => setMode("teams")}>Teams</button>
//   {mode === "teams" ? <TeamsTab apiFetch={apiFetch} /> : null}

import React, { useState, useCallback, useEffect } from "react";
import { colors, fonts, radius } from "./theme";

export default function TeamsTab(props) {
  var apiFetch = props.apiFetch;

  var teamsState = useState([]); var teams = teamsState[0], setTeams = teamsState[1];
  var loadingState = useState(true); var loading = loadingState[0], setLoading = loadingState[1];
  var errorState = useState(null); var error = errorState[0], setError = errorState[1];

  var accountState = useState(null); var account = accountState[0], setAccount = accountState[1];
  var accountLoadingState = useState(true); var accountLoading = accountLoadingState[0], setAccountLoading = accountLoadingState[1];

  var newTeamNameState = useState(""); var newTeamName = newTeamNameState[0], setNewTeamName = newTeamNameState[1];
  var createErrorState = useState(null); var createError = createErrorState[0], setCreateError = createErrorState[1];

  // Per-team "add member" email input, keyed by team id.
  var addInputsState = useState({}); var addInputs = addInputsState[0], setAddInputs = addInputsState[1];
  var addErrorsState = useState({}); var addErrors = addErrorsState[0], setAddErrors = addErrorsState[1];

  // Move-member modal state
  var moveTargetState = useState(null); var moveTarget = moveTargetState[0], setMoveTarget = moveTargetState[1]; // { fromTeamId, userId, email }
  var moveDestState = useState(""); var moveDest = moveDestState[0], setMoveDest = moveDestState[1];
  var moveErrorState = useState(null); var moveError = moveErrorState[0], setMoveError = moveErrorState[1];

  var loadTeams = useCallback(function () {
    return (async function () {
      setLoading(true);
      setError(null);
      try {
        var resp = await apiFetch("/teams");
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not load teams.");
        setTeams(data);
      } catch (e) {
        setError(e.message || "Could not load teams.");
      } finally {
        setLoading(false);
      }
    })();
  }, [apiFetch]);

  useEffect(function () { loadTeams(); }, [loadTeams]);

  useEffect(function () {
    (async function () {
      try {
        var resp = await apiFetch("/account");
        var data = await resp.json();
        if (resp.ok) setAccount(data);
      } catch (e) {
        // Non-fatal — if this fails, we just don't gate on plan client-side;
        // the backend still enforces it on create/add.
      } finally {
        setAccountLoading(false);
      }
    })();
  }, [apiFetch]);

  function createTeam() {
    setCreateError(null);
    if (!newTeamName.trim()) return;
    (async function () {
      try {
        var resp = await apiFetch("/teams", { method: "POST", body: JSON.stringify({ name: newTeamName }) });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not create team.");
        setNewTeamName("");
        loadTeams();
      } catch (e) {
        setCreateError(e.message || "Could not create team.");
      }
    })();
  }

  function addMember(teamId) {
    var email = (addInputs[teamId] || "").trim();
    setAddErrors(function (prev) { return Object.assign({}, prev, { [teamId]: null }); });
    if (!email) return;
    (async function () {
      try {
        var resp = await apiFetch("/teams/" + teamId + "/members", { method: "POST", body: JSON.stringify({ email: email }) });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not add member.");
        setAddInputs(function (prev) { return Object.assign({}, prev, { [teamId]: "" }); });
        loadTeams();
      } catch (e) {
        setAddErrors(function (prev) { return Object.assign({}, prev, { [teamId]: e.message || "Could not add member." }); });
      }
    })();
  }

  function removeMember(teamId, userId) {
    (async function () {
      try {
        var resp = await apiFetch("/teams/" + teamId + "/members/" + userId, { method: "DELETE" });
        if (!resp.ok) { var d = await resp.json(); throw new Error(d.error || "Could not remove member."); }
        loadTeams();
      } catch (e) { setError(e.message || "Could not remove member."); }
    })();
  }

  function deleteTeamFully(teamId) {
    (async function () {
      try {
        var resp = await apiFetch("/teams/" + teamId, { method: "DELETE" });
        if (!resp.ok) { var d = await resp.json(); throw new Error(d.error || "Could not delete team."); }
        loadTeams();
      } catch (e) { setError(e.message || "Could not delete team."); }
    })();
  }

  function openMoveModal(fromTeamId, userId, email) {
    setMoveTarget({ fromTeamId: fromTeamId, userId: userId, email: email });
    setMoveDest("");
    setMoveError(null);
  }

  function confirmMove() {
    if (!moveDest) { setMoveError("Choose a destination team."); return; }
    (async function () {
      try {
        var resp = await apiFetch("/teams/" + moveTarget.fromTeamId + "/move-member", {
          method: "POST",
          body: JSON.stringify({ userId: moveTarget.userId, toTeamId: moveDest })
        });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not move member.");
        setMoveTarget(null);
        loadTeams();
      } catch (e) {
        setMoveError(e.message || "Could not move member.");
      }
    })();
  }

  var card = { background: "#fff", borderRadius: radius, border: "1px solid #D8DEE7", padding: 20, marginBottom: 18 };
  var rowStyle = { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 0", borderBottom: "1px solid #EEF2F7" };

  function smallBtn(bg, fg, border) {
    return { background: bg, color: fg, border: "1px solid " + border, borderRadius: radius, padding: "5px 10px", fontWeight: 600, fontSize: 12, cursor: "pointer" };
  }

  if (loading || accountLoading) {
    return <div style={{ textAlign: "center", padding: 40, color: "#94a3b8" }}>Loading your teams…</div>;
  }

  if (account && account.plan === "individual") {
    return (
      <div style={card}>
        <div style={{ fontWeight: 700, fontSize: 14, color: "#0F1B2E", marginBottom: 8 }}>Teams are a Team / Enterprise feature</div>
        <p style={{ color: "#64748b", fontSize: 12.5, lineHeight: 1.5, margin: "0 0 4px" }}>
          Individual accounts are limited to a single user, so there's no one to add here yet. Upgrade to a Team or Enterprise plan from the Account tab to create teams and add teammates.
        </p>
      </div>
    );
  }

  var ownedTeams = teams.filter(function (t) { return t.is_owner; });

  return (
    <div>
      {error ? <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: radius, padding: 14, color: "#DC2626", marginBottom: 16, fontSize: 13 }}>{error}</div> : null}

      <div style={card}>
        <div style={{ fontWeight: 700, fontSize: 14, color: "#0F1B2E", marginBottom: 12 }}>Create a Team</div>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            value={newTeamName}
            onChange={function (e) { setNewTeamName(e.target.value); }}
            onKeyDown={function (e) { if (e.key === "Enter") createTeam(); }}
            placeholder="e.g. Underwriting Team West"
            style={{ flex: 1, padding: "9px 12px", borderRadius: radius, border: "1px solid #D8DEE7", fontSize: 13.5, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }}
          />
          <button onClick={createTeam} style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer", whiteSpace: "nowrap" }}>
            Create
          </button>
        </div>
        {createError ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 8 }}>{createError}</div> : null}
      </div>

      {teams.length === 0 ? (
        <div style={{ textAlign: "center", padding: 32, color: "#94a3b8", background: "#fff", borderRadius: radius, border: "1px solid #D8DEE7" }}>
          You're not part of any teams yet. Create one above to get started.
        </div>
      ) : (
        teams.map(function (team) {
          var otherOwnedTeams = ownedTeams.filter(function (t) { return t.id !== team.id; });
          return (
            <div key={team.id} style={card}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15, color: "#0F1B2E" }}>{team.name}</div>
                  <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{team.is_owner ? "You own this team" : "You're a member"} · {team.members.length} member{team.members.length === 1 ? "" : "s"}</div>
                </div>
                {team.is_owner ? (
                  <button onClick={function () { if (window.confirm('Delete "' + team.name + '"? This removes all members.')) deleteTeamFully(team.id); }} style={smallBtn("#fff", "#DC2626", "#fecaca")}>
                    Delete Team
                  </button>
                ) : null}
              </div>

              {team.members.map(function (m) {
                return (
                  <div key={m.id} style={rowStyle}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>{m.email}</div>
                      <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{m.id === team.owner_id ? "Owner" : "Member"}</div>
                    </div>
                    {team.is_owner && m.id !== team.owner_id ? (
                      <div style={{ display: "flex", gap: 6 }}>
                        {otherOwnedTeams.length > 0 ? (
                          <button onClick={function () { openMoveModal(team.id, m.id, m.email); }} style={smallBtn("#fff", "#0D9488", "#99E6DD")}>Move</button>
                        ) : null}
                        <button onClick={function () { removeMember(team.id, m.id); }} style={smallBtn("#fff", "#DC2626", "#fecaca")}>Remove</button>
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {team.is_owner ? (
                <div style={{ marginTop: 12 }}>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      value={addInputs[team.id] || ""}
                      onChange={function (e) { setAddInputs(Object.assign({}, addInputs, { [team.id]: e.target.value })); }}
                      onKeyDown={function (e) { if (e.key === "Enter") addMember(team.id); }}
                      placeholder="Add member by email"
                      style={{ flex: 1, padding: "8px 12px", borderRadius: radius, border: "1px solid #D8DEE7", fontSize: 13, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }}
                    />
                    <button onClick={function () { addMember(team.id); }} style={{ padding: "8px 14px", borderRadius: radius, border: "1px solid #D8DEE7", background: "#fff", color: "#5b6b80", fontWeight: 600, fontSize: 12.5, cursor: "pointer", whiteSpace: "nowrap" }}>
                      Add
                    </button>
                  </div>
                  {addErrors[team.id] ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 6 }}>{addErrors[team.id]}</div> : null}
                  <div style={{ color: "#94a3b8", fontSize: 11.5, marginTop: 6 }}>They must already have an account with that email.</div>
                </div>
              ) : null}
            </div>
          );
        })
      )}

      {moveTarget ? (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,15,25,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 70, padding: 16 }} onClick={function (e) { if (e.target === e.currentTarget) setMoveTarget(null); }}>
          <div style={{ background: "#fff", borderRadius: radius, padding: 26, maxWidth: 380, width: "100%", border: "1px solid #D8DEE7" }}>
            <h3 style={{ margin: "0 0 6px", color: "#0F1B2E", fontSize: 16, fontWeight: 700 }}>Move Member</h3>
            <p style={{ color: "#64748b", fontSize: 12.5, lineHeight: 1.5, margin: "0 0 14px" }}>
              Move <strong>{moveTarget.email}</strong> to another team you own.
            </p>
            <select value={moveDest} onChange={function (e) { setMoveDest(e.target.value); }} style={{ width: "100%", padding: "9px 12px", borderRadius: radius, border: "1px solid #D8DEE7", fontSize: 13.5, marginBottom: 12, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }}>
              <option value="">Choose a team…</option>
              {ownedTeams.filter(function (t) { return t.id !== moveTarget.fromTeamId; }).map(function (t) {
                return <option key={t.id} value={t.id}>{t.name}</option>;
              })}
            </select>
            {moveError ? <div style={{ color: "#DC2626", fontSize: 12, marginBottom: 12 }}>{moveError}</div> : null}
            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={function () { setMoveTarget(null); }} style={{ flex: 1, padding: "9px 16px", borderRadius: radius, border: "1px solid #D8DEE7", background: "#fff", color: "#5b6b80", fontWeight: 600, fontSize: 13, cursor: "pointer" }}>Cancel</button>
              <button onClick={confirmMove} style={{ flex: 1, padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>Move</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}