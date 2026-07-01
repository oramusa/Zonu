// frontend/src/theme.js
//
// Shared design tokens matching the landing page's visual language —
// ink-navy/paper-cream palette, IBM Plex Mono/Sans typography, brass accent,
// sharp 3px corners. Import these into any component instead of hardcoding
// colors, so the whole app stays visually consistent and easy to retune later.

export const colors = {
  ink: "#0F1B2E",
  inkMuted: "#5b6b80",
  inkFaint: "#94a3b8",
  paper: "#F7F9FC",
  paper2: "#EEF2F7",
  line: "#D8DEE7",
  brass: "#0D9488",
  brassSoft: "rgba(13,148,136,0.1)",
  stampRed: "#DC2626",
  stampRedSoft: "#fef2f2",
  stampGreen: "#16A34A",
  stampGreenSoft: "rgba(22,163,74,0.08)",
  amber: "#92400e",
  amberSoft: "#fffbeb",
  white: "#ffffff",
};

export const fonts = {
  mono: "'IBM Plex Mono',monospace",
  sans: "'IBM Plex Sans',sans-serif",
};

export const radius = 3; // sharp corners throughout, matching the landing page

// --- Reusable style-object factories ---
// Use these instead of re-writing the same inline style object in every file.

export function pageBg() {
  return { fontFamily: fonts.sans, minHeight: "100vh", background: colors.paper2, color: colors.ink };
}

export function card(extra) {
  return Object.assign({ background: colors.white, borderRadius: radius, border: "1px solid " + colors.line, padding: 20 }, extra || {});
}

export function label(extra) {
  return Object.assign({
    fontFamily: fonts.mono, fontSize: 10.5, fontWeight: 600, color: colors.inkMuted,
    textTransform: "uppercase", letterSpacing: "0.04em", display: "block", marginBottom: 6,
  }, extra || {});
}

export function input(extra) {
  return Object.assign({
    width: "100%", padding: "10px 12px", borderRadius: radius, border: "1px solid " + colors.line,
    fontSize: 14, color: colors.ink, background: colors.white, boxSizing: "border-box",
  }, extra || {});
}

export function btnPrimary(extra) {
  return Object.assign({
    padding: "10px 18px", borderRadius: radius, border: "none", background: colors.ink, color: colors.paper,
    fontWeight: 700, fontSize: 13.5, fontFamily: fonts.mono, letterSpacing: "0.01em", cursor: "pointer",
  }, extra || {});
}

export function btnGhost(extra) {
  return Object.assign({
    padding: "10px 18px", borderRadius: radius, border: "1px solid " + colors.line, background: "transparent",
    color: colors.inkMuted, fontWeight: 600, fontSize: 13.5, cursor: "pointer",
  }, extra || {});
}

export function eyebrow(extra) {
  return Object.assign({
    fontFamily: fonts.mono, fontSize: 11, letterSpacing: "0.1em", color: colors.brass,
    textTransform: "uppercase",
  }, extra || {});
}

export function headingMono(extra) {
  return Object.assign({ fontFamily: fonts.mono, fontWeight: 700, color: colors.ink, letterSpacing: "-0.01em" }, extra || {});
}