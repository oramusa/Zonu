// frontend/src/PrivacyPolicy.jsx
//
// Static Privacy Policy page at /privacy. Mirrors TermsOfService.jsx's
// structure exactly (same PlaceholderNote/Section/SubSection components,
// same theme.js styling, same "leave bracketed placeholders in as-is"
// content handling) — see that file's header comment for the full
// reasoning, not repeated here.
//
// Usage in main.jsx:
//   import PrivacyPolicy from './PrivacyPolicy.jsx'
//   const isPrivacyRoute = /^\/privacy\/?$/.test(window.location.pathname);
//   {isPrivacyRoute ? <PrivacyPolicy /> : ...}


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
var ul = { color: colors.inkMuted, lineHeight: 1.7, marginBottom: 12, fontSize: 14.5, paddingLeft: 22 };

export default function PrivacyPolicy() {
  return (
    <div style={{ fontFamily: fonts.sans, minHeight: "100vh", background: colors.paper2, color: colors.ink }}>
      <div style={{ maxWidth: 860, margin: "0 auto", padding: "40px 20px 80px" }}>
        <a href="/landing.html" style={{ color: colors.brass, fontWeight: 600, fontSize: 13, textDecoration: "none" }}>← Back to CompCheck</a>

        <h1 style={{ fontFamily: fonts.mono, fontSize: 30, fontWeight: 700, color: colors.ink, margin: "20px 0 6px", letterSpacing: "-0.01em" }}>
          CompCheck Privacy Policy
        </h1>
        <p style={{ color: colors.inkMuted, fontSize: 14, marginBottom: 4 }}>DRAFT — Attorney Review Required Before Publication. Last Updated: [DATE]</p>

        <PlaceholderNote>
          [PLACEHOLDER NOTE: This draft assumes U.S.-only operation and does not address GDPR, CCPA/CPRA, or other state/international privacy regimes in detail. If you have or expect California, other U.S. state, or international users, counsel must expand this document accordingly before publication.]
        </PlaceholderNote>

        <div style={{ background: colors.white, borderRadius: radius, border: "1px solid " + colors.line, padding: "28px 32px", marginTop: 24 }}>

          <Section title="1. Introduction">
            <p style={p}>This Privacy Policy explains how [LEGAL ENTITY NAME] ("CompCheck," "we," "us," or "our") collects, uses, discloses, and protects information in connection with the CompCheck platform (the "Service"). This Policy applies to account holders (appraisers, firm administrators, and institutional users) and, where applicable, to information about borrowers and other individuals contained within appraisal documents processed by the Service.</p>
          </Section>

          <Section title="2. Information We Collect">
            <SubSection title="2.1 Account Information">
              <p style={p}>When you create an account, we collect your email address, hashed password, organization name (if provided), and, where applicable, professional license information.</p>
            </SubSection>
            <SubSection title="2.2 Appraisal Document Content">
              <p style={p}>When you upload appraisal documents (PDF files or UAD 3.6 XML deliveries) to the Service, we process the content of those documents, which may include:</p>
              <ul style={ul}>
                <li>Property address and characteristics</li>
                <li>Borrower and lender names</li>
                <li>Sale prices and transaction details of the subject property and comparable sales</li>
                <li>Appraiser name, license number, and company information</li>
                <li>Narrative commentary written by the appraiser</li>
              </ul>
              <p style={p}>This content may constitute personal information about borrowers and other individuals who are not themselves CompCheck account holders. We process this information solely as necessary to provide the Service's analysis functionality.</p>
            </SubSection>
            <SubSection title="2.3 Payment Information">
              <p style={p}>Payment card and billing information is collected and processed directly by our payment processor, Stripe, Inc. CompCheck does not directly store full payment card numbers. We retain records of transactions, subscription status, and billing history as necessary for account administration.</p>
            </SubSection>
            <SubSection title="2.4 Usage and Technical Data">
              <p style={p}>We automatically collect certain technical information when you use the Service, including IP address, browser type, device information, log data, and usage patterns (such as which features are used and how frequently).</p>
            </SubSection>
          </Section>

          <Section title="3. How We Use Information">
            <p style={p}>We use the information described above to:</p>
            <ul style={ul}>
              <li>Provide, operate, and maintain the Service, including generating risk scores, comparable-sale analyses, and Fair Housing language review results;</li>
              <li>Process payments and manage subscriptions and billing;</li>
              <li>Enforce usage limits and credit-based billing tied to your account;</li>
              <li>Communicate with you about your account, including service updates, billing notices, and support requests;</li>
              <li>Monitor, investigate, and prevent fraud, abuse, or security incidents;</li>
              <li>Improve and develop the Service, including through aggregated or de-identified analysis of usage and document data;</li>
              <li>Comply with legal obligations.</li>
            </ul>
          </Section>

          <Section title="4. Third-Party Service Providers">
            <SubSection title="4.1 AI Processing (Anthropic)">
              <p style={p}>To extract and analyze data from uploaded appraisal PDF documents, the Service transmits document content to Anthropic, PBC ("Anthropic"), which operates the Claude family of AI models used for this processing. Anthropic processes this data pursuant to its own applicable terms and data-handling practices.</p>
              <PlaceholderNote>
                [PLACEHOLDER: Confirm and cite the specific Anthropic API data-retention/training terms applicable to your account tier — e.g., whether API data is used to train Anthropic's models by default, and any opt-out or zero-retention arrangement in place.]
              </PlaceholderNote>
            </SubSection>
            <SubSection title="4.2 Payment Processing (Stripe)">
              <p style={p}>Payment and billing information is processed by Stripe, Inc., a PCI-DSS compliant payment processor. Stripe's use of your information is governed by Stripe's own privacy policy.</p>
            </SubSection>
            <SubSection title="4.3 UAD 3.6 Data Processing">
              <p style={p}>For appraisal reports submitted as UAD 3.6 XML deliveries, the Service parses and analyzes the structured data directly within our own infrastructure; this data is not transmitted to Anthropic or any AI provider, since UAD 3.6 processing uses deterministic, rule-based mapping and scoring logic rather than AI extraction.</p>
            </SubSection>
            <SubSection title="4.4 Infrastructure Providers">
              <PlaceholderNote>
                [PLACEHOLDER: List your hosting provider, database provider, and any other infrastructure vendor once your production hosting decision is finalized — e.g., "our Service is hosted on [PROVIDER], and our database is hosted on [PROVIDER]."]
              </PlaceholderNote>
            </SubSection>
          </Section>

          <Section title="5. Data Retention">
            <p style={p}>We retain account information for as long as your account remains active and for a reasonable period thereafter to comply with legal, accounting, or reporting obligations. Analysis results are retained to support your analysis history. In the current PDF processing design, successful jobs remove the source from the active queue, and terminal failed-job sources become eligible for expiry after 24 hours. Infrastructure persistence, backups, service interruptions, and historical jobs may affect actual removal timing; removal from the active queue is not secure erasure of all copies. Deletion requests are described in Section 7.</p>
            <PlaceholderNote>
              [PLACEHOLDER: Confirm actual production source, queue persistence, snapshot and backup retention, deletion verification and account/report retention with counsel, particularly for borrower PII and any applicable customer record-retention requirements.]
            </PlaceholderNote>
          </Section>

          <Section title="6. Data Security">
            <p style={p}>We implement commercially reasonable technical and organizational measures designed to protect information processed by the Service, including encrypted transmission (HTTPS/TLS), hashed password storage, and access controls limiting data visibility to the account that owns it. No method of transmission or storage is completely secure, and we cannot guarantee absolute security.</p>
            <PlaceholderNote>
              [PLACEHOLDER: Once obtained, reference relevant security certifications here, e.g. SOC 2 Type II — do not reference a certification not yet achieved.]
            </PlaceholderNote>
          </Section>

          <Section title="7. Your Rights and Choices">
            <SubSection title="7.1 Access and Correction">
              <p style={p}>You may access and update your account information at any time through your account settings.</p>
            </SubSection>
            <SubSection title="7.2 Deletion">
              <p style={p}>You may request deletion of your account and associated data by contacting [SUPPORT/LEGAL EMAIL]. We will delete or de-identify your data except where retention is required by law, for legitimate business purposes such as fraud prevention, or where data has already been aggregated/de-identified such that it no longer identifies you.</p>
            </SubSection>
            <SubSection title="7.3 Borrower and Non-Account-Holder Information">
              <p style={p}>Individuals whose information appears within an appraisal document processed by the Service (such as borrowers) are not CompCheck account holders. Requests regarding such information should generally be directed to the appraiser, lender, or institution that submitted the document, who is the data controller for that content; CompCheck acts as a processor with respect to such third-party personal information contained in Customer Data.</p>
              <PlaceholderNote>
                [PLACEHOLDER: Confirm this controller/processor framing with counsel, and consider whether a formal Data Processing Addendum (DPA) is needed for institutional/Enterprise customers.]
              </PlaceholderNote>
            </SubSection>
          </Section>

          <Section title="8. Sharing and Disclosure">
            <p style={p}>We do not sell your personal information. We may share information: with the third-party service providers described in Section 4, to the extent necessary for them to perform services on our behalf; with another user you explicitly choose to share an analysis or report with, using the Service's sharing features; in connection with a merger, acquisition, or sale of assets, subject to standard confidentiality protections; or where required by law, subpoena, or other legal process.</p>
          </Section>

          <Section title="9. Children's Privacy">
            <p style={p}>The Service is not directed to individuals under 18, and we do not knowingly collect information from children.</p>
          </Section>

          <Section title="10. International Data">
            <PlaceholderNote>
              [PLACEHOLDER: If any users, borrowers, or data will be located outside the United States, counsel must address international data transfer mechanisms here. This draft assumes U.S.-only operation.]
            </PlaceholderNote>
          </Section>

          <Section title="11. Changes to This Policy">
            <p style={p}>We may update this Privacy Policy from time to time. Material changes will be communicated via the Service or to your account email at least [30] days before taking effect.</p>
          </Section>

          <Section title="12. Contact Us">
            <p style={p}>Questions about this Privacy Policy may be directed to [SUPPORT/LEGAL EMAIL].</p>
          </Section>

        </div>
      </div>
    </div>
  );
}
