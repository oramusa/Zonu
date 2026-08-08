import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ReportPrint from './ReportPrint.jsx'
import TermsOfService from './TermsOfService.jsx'
import PrivacyPolicy from './PrivacyPolicy.jsx'
import AiFairHousingDisclaimer from './AiFairHousingDisclaimer.jsx'

// No router library — this app only has a few static-shaped alternate
// routes (the Puppeteer-only print view for PDF export, see reportExport.js
// on the backend; the Terms of Service, Privacy Policy, and AI & Fair
// Housing Disclaimer pages, all of which must be reachable without being
// logged in, same as the print route needing no session), so a plain
// pathname check here is simpler than adding a routing dependency.
const isPrintRoute = /^\/report\/[^/]+\/print\/?$/.test(window.location.pathname);
const isTermsRoute = /^\/terms\/?$/.test(window.location.pathname);
const isPrivacyRoute = /^\/privacy\/?$/.test(window.location.pathname);
const isDisclaimerRoute = /^\/disclaimer\/?$/.test(window.location.pathname);

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {isPrintRoute ? <ReportPrint /> : isTermsRoute ? <TermsOfService /> : isPrivacyRoute ? <PrivacyPolicy /> : isDisclaimerRoute ? <AiFairHousingDisclaimer /> : <App />}
  </StrictMode>,
)
