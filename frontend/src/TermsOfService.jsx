// frontend/src/TermsOfService.jsx
//
// Static Terms of Service page at /terms. Reachable without being logged
// in (see main.jsx's isTermsRoute check) — a prospective user must be able
// to read this before signing up, and the signup checkbox links here.
//
// CONTENT NOTE: this is a legal draft, not finished copy — it still
// contains [PLACEHOLDER]/[NOTE FOR COUNSEL] brackets on purpose (per the
// request that added this page: "leave those in as-is, don't invent
// values for them"). Bracketed notes get a distinct visual treatment
// (PlaceholderNote below) so they're easy to spot before this goes live,
// not because the design calls for it otherwise.
//
// Usage in main.jsx:
//   import TermsOfService from './TermsOfService.jsx'
//   const isTermsRoute = /^\/terms\/?$/.test(window.location.pathname);
//   {isTermsRoute ? <TermsOfService /> : ...}

import React from "react";
import { colors, fonts, radius } from "./theme";

function PlaceholderNote(props) {
  return (
    <div style={{ background: colors.amberSoft, border: "1px solid #fde68a", borderRadius: radius, padding: "12px 16px", margin: "12px 0", fontSize: 13.5, color: colors.amber, lineHeight: 1.6, fontStyle: "italic" }}>
      {props.children}
    </div>
  );
}

function Section(props) {
  return (
    <section style={{ marginBottom: 30 }}>
      <h2 style={{ fontFamily: fonts.mono, fontSize: 18, fontWeight: 700, color: colors.ink, marginBottom: 12, letterSpacing: "-0.01em" }}>{props.title}</h2>
      {props.children}
    </section>
  );
}

function SubSection(props) {
  return (
    <div style={{ marginBottom: 16 }}>
      <h3 style={{ fontFamily: fonts.mono, fontSize: 14.5, fontWeight: 700, color: colors.ink, marginBottom: 8 }}>{props.title}</h3>
      {props.children}
    </div>
  );
}

var p = { color: colors.inkMuted, lineHeight: 1.7, marginBottom: 12, fontSize: 14.5 };
var pCaps = Object.assign({}, p, { fontWeight: 600, color: colors.ink });
var ul = { color: colors.inkMuted, lineHeight: 1.7, marginBottom: 12, fontSize: 14.5, paddingLeft: 22 };

export default function TermsOfService() {
  return (
    <div style={{ fontFamily: fonts.sans, minHeight: "100vh", background: colors.paper2, color: colors.ink }}>
      <div style={{ maxWidth: 860, margin: "0 auto", padding: "40px 20px 80px" }}>
        <a href="/landing.html" style={{ color: colors.brass, fontWeight: 600, fontSize: 13, textDecoration: "none" }}>← Back to CompCheck</a>

        <h1 style={{ fontFamily: fonts.mono, fontSize: 30, fontWeight: 700, color: colors.ink, margin: "20px 0 6px", letterSpacing: "-0.01em" }}>
          CompCheck Terms of Service
        </h1>
        <p style={{ color: colors.inkMuted, fontSize: 14, marginBottom: 4 }}>DRAFT — Attorney Review Required Before Publication. Last Updated: [DATE]</p>

        <PlaceholderNote>
          [PLACEHOLDER NOTE: This document is a working draft prepared to accelerate legal review, not a substitute for it. Bracketed items require your input or a licensed attorney's judgment before this is published or relied upon.]
        </PlaceholderNote>

        <div style={{ background: colors.white, borderRadius: radius, border: "1px solid " + colors.line, padding: "28px 32px", marginTop: 24 }}>

          <Section title="1. Introduction and Acceptance">
            <p style={p}>These Terms of Service ("Terms") govern access to and use of CompCheck (the "Service"), a software platform operated by [LEGAL ENTITY NAME] ("CompCheck," "we," "us," or "our"). The Service provides AI-assisted risk scoring, comparable-sale analysis, and Fair Housing Act language review for residential real estate appraisal reports, including reports submitted as PDF documents or as Uniform Appraisal Dataset (UAD) 3.6 XML files.</p>
            <p style={p}>By creating an account, accessing, or using the Service, you ("User," "you," or "your") agree to be bound by these Terms. If you are using the Service on behalf of an organization (a firm, lender, or institution), you represent that you have authority to bind that organization, and "you" refers to both you and that organization.</p>
            <p style={p}>If you do not agree to these Terms, do not access or use the Service.</p>
          </Section>

          <Section title="2. Eligibility and Account Registration">
            <SubSection title="2.1 Who May Use the Service">
              <p style={p}>The Service is intended for licensed real estate appraisers, appraisal firms, mortgage lenders, banks, appraisal management companies (AMCs), and their authorized personnel. You represent that you are at least 18 years old and, where you hold yourself out as a licensed appraiser, that you hold an active, valid appraisal license in good standing in the jurisdiction(s) in which you practice.</p>
            </SubSection>
            <SubSection title="2.2 Account Types">
              <p style={p}>The Service offers multiple account types, including Individual, Team/Professional, and Enterprise accounts, each with different features, seat limits, and pricing as described on our pricing page or in a separate order form. CompCheck may add, remove, or modify account types and their associated features at its discretion, with notice as described in Section 12.</p>
            </SubSection>
            <SubSection title="2.3 Account Security">
              <p style={p}>You are responsible for maintaining the confidentiality of your account credentials and for all activity that occurs under your account. You must notify us promptly of any unauthorized use of your account.</p>
            </SubSection>
            <SubSection title="2.4 Accurate Information">
              <p style={p}>You agree to provide accurate, current, and complete information during registration and to keep such information updated, including but not limited to your professional license information if and when the Service requests it.</p>
            </SubSection>
          </Section>

          <Section title="3. The Service — Nature and Limitations">
            <SubSection title="3.1 Decision-Support Tool Only">
              <p style={pCaps}>THE SERVICE IS A DECISION-SUPPORT TOOL. IT DOES NOT PERFORM APPRAISALS, DOES NOT RENDER PROFESSIONAL APPRAISAL, LEGAL, OR COMPLIANCE OPINIONS, AND DOES NOT MAKE LENDING OR UNDERWRITING DECISIONS. All outputs of the Service — including risk scores, flags, recommendations, and Fair Housing language findings — are generated through a combination of artificial intelligence (including large language models operated by third parties) and deterministic, rule-based scanning logic, and are provided for informational purposes to assist a qualified human reviewer. They are not a substitute for independent professional judgment.</p>
            </SubSection>
            <SubSection title="3.2 No Guarantee of Accuracy or Completeness">
              <p style={p}>AI-generated analysis may contain errors, omissions, or inaccuracies. The Service's field extraction, risk scoring, and comparable-sale analysis depend on the quality, completeness, and format of the data submitted, and results may vary between documents. You must independently verify all outputs before relying on them for any purpose, including but not limited to loan underwriting, quality control, or regulatory compliance.</p>
            </SubSection>
            <SubSection title="3.3 Fair Housing Language Review — Specific Limitations">
              <p style={p}>The Service includes a feature that scans narrative text in appraisal reports for language patterns that may raise concerns under the Fair Housing Act and related fair lending guidance ("Fair Housing Review"). YOU ACKNOWLEDGE AND AGREE THAT:</p>
              <ul style={ul}>
                <li>The Fair Housing Review is based on a defined set of terms, phrase patterns, and word-proximity rules maintained by CompCheck, which may be updated from time to time, and which may not capture every instance of language that could raise Fair Housing Act, ECOA, or other fair lending concerns.</li>
                <li>A result of "No Concerns Found" or "No Fair Housing indicators detected" is NOT a certification, warranty, or legal opinion that a report is free of Fair Housing Act violations or fair lending risk. It reflects only that the specific patterns scanned for were not detected in the text provided to the Service.</li>
                <li>The Fair Housing Review does not evaluate appraisal conclusions, valuation methodology, comparable selection, or any basis for disparate impact or disparate treatment claims that may not be reflected in narrative text.</li>
                <li>CompCheck is not a law firm, does not provide legal advice, and the Fair Housing Review is not a substitute for review by qualified legal counsel or a compliance professional.</li>
              </ul>
            </SubSection>
            <SubSection title="3.4 Third-Party AI Processing">
              <p style={p}>The Service uses third-party artificial intelligence infrastructure (including Anthropic's Claude models) to extract and analyze data from uploaded documents. Data submitted to the Service may be transmitted to such third parties for processing, subject to their applicable terms and our Privacy Policy.</p>
            </SubSection>
          </Section>

          <Section title="4. Subscription Plans, Fees, and Billing">
            <SubSection title="4.1 Individual Plan">
              <p style={p}>The Individual plan is billed at a recurring monthly subscription fee (currently $19.00/month, subject to change with notice) and includes a set number of included appraisal analyses per billing cycle (currently five (5)), which reset each billing cycle and do not roll over or carry forward to subsequent cycles.</p>
            </SubSection>
            <SubSection title="4.2 Overage Credits">
              <p style={p}>Analyses submitted beyond the plan's included monthly allotment are billed against a prepaid credit balance, at a flat rate per analysis (currently $6.00/analysis, subject to change with notice). Credits may be purchased in preset or custom amounts, subject to applicable minimum and maximum purchase limits. Purchased credits do not expire, but are non-refundable and non-transferable except as required by law.</p>
            </SubSection>
            <SubSection title="4.3 Team, Professional, and Enterprise Plans">
              <p style={p}>Team, Professional, and Enterprise accounts may be billed under separate pricing, seat limits, and terms, including negotiated contract pricing and invoiced billing arrangements, as set forth in an applicable order form or separate written agreement between you and CompCheck. In the event of a conflict between such an agreement and these Terms, the separate agreement controls for that account.</p>
            </SubSection>
            <SubSection title="4.4 Payment Processing">
              <p style={p}>All payments are processed by Stripe, Inc. ("Stripe") or another third-party payment processor designated by CompCheck. By providing payment information, you authorize CompCheck (via its payment processor) to charge your payment method for all fees incurred. You are responsible for keeping your payment information current.</p>
            </SubSection>
            <SubSection title="4.5 Failed Payments">
              <p style={p}>If a subscription payment fails, your account may be marked past due, and continued access to plan-included analyses may be suspended until payment is successfully processed or your payment method is updated. Access to purchased, unexpired credits is not affected by a past-due subscription status.</p>
            </SubSection>
            <SubSection title="4.6 Price Changes">
              <p style={p}>CompCheck may change subscription fees, credit pricing, or plan features with at least [30] days' notice for existing subscribers, delivered via the Service or to your account email. Continued use of the Service after a price change takes effect constitutes acceptance of the new pricing.</p>
            </SubSection>
            <SubSection title="4.7 No Refunds">
              <p style={p}>Except as required by applicable law or expressly stated in these Terms, all fees are non-refundable, including partial-month subscription fees and unused purchased credits.</p>
            </SubSection>
          </Section>

          <Section title="5. Acceptable Use">
            <p style={p}>You agree not to:</p>
            <ul style={ul}>
              <li>Use the Service to process appraisal documents you do not have the legal right to submit;</li>
              <li>Upload borrower, applicant, or property data in violation of any applicable privacy law or contractual confidentiality obligation;</li>
              <li>Attempt to reverse-engineer, decompile, or extract the underlying scoring methodology, Fair Housing term lists, or AI prompts used by the Service;</li>
              <li>Use the Service to build or train a competing product or service;</li>
              <li>Circumvent any usage limits, credit-metering, or account-tier restrictions of the Service;</li>
              <li>Misrepresent your professional licensing status or the verification status of your account;</li>
              <li>Use the Service in a manner that violates any applicable law, including fair lending, fair housing, or consumer protection laws.</li>
            </ul>
          </Section>

          <Section title="6. Data Ownership and License">
            <SubSection title="6.1 Your Data">
              <p style={p}>As between you and CompCheck, you retain all right, title, and interest in the appraisal documents, data, and files you upload to the Service ("Customer Data"). You grant CompCheck a limited license to process, store, and analyze Customer Data solely to provide, maintain, and improve the Service, including transmitting Customer Data to third-party AI providers as described in Section 3.4 and our Privacy Policy.</p>
            </SubSection>
            <SubSection title="6.2 Aggregated and De-Identified Data">
              <p style={p}>CompCheck may use Customer Data in aggregated or de-identified form (such that it does not identify any individual, property, or specific transaction) to improve the Service, develop new features, and for internal analytics, benchmarking, and research purposes.</p>
            </SubSection>
            <SubSection title="6.3 Our Intellectual Property">
              <p style={p}>The Service, including its risk-scoring methodology, Fair Housing detection logic, software, and all related intellectual property, is owned by CompCheck and its licensors. These Terms do not grant you any right to CompCheck's intellectual property except the limited right to use the Service as intended.</p>
            </SubSection>
          </Section>

          <Section title="7. Confidentiality and Security">
            <p style={p}>CompCheck will implement commercially reasonable administrative, technical, and physical safeguards designed to protect the confidentiality and security of Customer Data, consistent with our Privacy Policy.</p>
            <PlaceholderNote>
              [If pursuing SOC 2 or similar certification, describe status here once applicable — e.g., "CompCheck maintains / is pursuing SOC 2 Type II certification" — do not state a certification status that has not been achieved.]
            </PlaceholderNote>
          </Section>

          <Section title="8. Disclaimers">
            <p style={pCaps}>THE SERVICE IS PROVIDED "AS IS" AND "AS AVAILABLE," WITHOUT WARRANTIES OF ANY KIND, WHETHER EXPRESS, IMPLIED, OR STATUTORY, INCLUDING BUT NOT LIMITED TO IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, NON-INFRINGEMENT, AND ACCURACY. COMPCHECK DOES NOT WARRANT THAT THE SERVICE WILL BE UNINTERRUPTED, ERROR-FREE, OR THAT ANY RISK SCORE, FLAG, RECOMMENDATION, OR FAIR HOUSING FINDING WILL BE ACCURATE, COMPLETE, OR SUFFICIENT FOR ANY REGULATORY, UNDERWRITING, OR COMPLIANCE PURPOSE.</p>
          </Section>

          <Section title="9. Limitation of Liability">
            <p style={pCaps}>TO THE MAXIMUM EXTENT PERMITTED BY LAW, COMPCHECK AND ITS OFFICERS, EMPLOYEES, AND LICENSORS WILL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES, OR ANY LOSS OF PROFITS, REVENUE, DATA, OR BUSINESS OPPORTUNITY, ARISING OUT OF OR RELATED TO YOUR USE OF THE SERVICE, INCLUDING ANY DECISION MADE OR ACTION TAKEN IN RELIANCE ON A RISK SCORE, FLAG, RECOMMENDATION, OR FAIR HOUSING FINDING GENERATED BY THE SERVICE. COMPCHECK'S TOTAL AGGREGATE LIABILITY ARISING OUT OF OR RELATED TO THESE TERMS OR THE SERVICE WILL NOT EXCEED THE AMOUNT YOU PAID TO COMPCHECK IN THE TWELVE (12) MONTHS PRECEDING THE EVENT GIVING RISE TO THE CLAIM.</p>
            <PlaceholderNote>
              [NOTE FOR COUNSEL: Confirm this limitation-of-liability structure and cap are appropriate given your jurisdiction, your Enterprise contract terms (which may separately negotiate liability caps), and your insurance coverage (E&O / cyber liability) once obtained.]
            </PlaceholderNote>
          </Section>

          <Section title="10. Indemnification">
            <p style={p}>You agree to indemnify, defend, and hold harmless CompCheck from and against any claims, damages, losses, and expenses (including reasonable attorneys' fees) arising out of: (a) your use of the Service in violation of these Terms; (b) Customer Data you submit; or (c) any decision made or action taken by you or a third party in reliance on the Service's output without independent verification.</p>
          </Section>

          <Section title="11. Termination">
            <p style={p}>You may cancel your subscription at any time through your account settings or the Service's billing portal; cancellation takes effect at the end of the current billing cycle. CompCheck may suspend or terminate your access to the Service for violation of these Terms, non-payment, or as required by law, with notice where reasonably practicable.</p>
          </Section>

          <Section title="12. Changes to These Terms">
            <p style={p}>CompCheck may modify these Terms from time to time. Material changes will be communicated via the Service or to your account email at least [30] days before taking effect. Continued use of the Service after changes take effect constitutes acceptance of the revised Terms.</p>
          </Section>

          <Section title="13. Governing Law and Disputes">
            <PlaceholderNote>
              [PLACEHOLDER: These Terms are governed by the laws of the State of [STATE], without regard to conflict-of-laws principles. Disputes will be resolved [in the courts of / by binding arbitration in] [LOCATION]. Confirm governing law, venue, and whether an arbitration clause and/or class-action waiver is desired with counsel.]
            </PlaceholderNote>
          </Section>

          <Section title="14. General">
            <p style={p}>These Terms, together with our Privacy Policy and any applicable order form, constitute the entire agreement between you and CompCheck regarding the Service. If any provision is found unenforceable, the remaining provisions remain in full effect. CompCheck's failure to enforce any provision is not a waiver of that provision.</p>
          </Section>

          <Section title="15. Contact">
            <p style={p}>Questions about these Terms may be directed to [SUPPORT/LEGAL EMAIL].</p>
          </Section>

        </div>
      </div>
    </div>
  );
}
