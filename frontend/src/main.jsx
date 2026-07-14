import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ReportPrint from './ReportPrint.jsx'

// No router library — this app only has one static-shaped alternate route
// (the Puppeteer-only print view for PDF export, see reportExport.js on the
// backend), so a plain pathname check here is simpler than adding a routing
// dependency for one case.
const isPrintRoute = /^\/report\/[^/]+\/print\/?$/.test(window.location.pathname);

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {isPrintRoute ? <ReportPrint /> : <App />}
  </StrictMode>,
)
