import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('screen and print share an explicit unscored source-review notice', async () => {
  const server = await createServer({ server:{middlewareMode:true},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]} });
  try {
    const { default: Notice } = await server.ssrLoadModule('/src/AssessmentNotice.jsx');
    const { plainLanguageSummary, scoreColor } = await server.ssrLoadModule('/src/reportHelpers.js');
    const result = { qualityScore:null, recommendation:'review',_scoreDetail:{ assessment:{ status:'insufficient-data',issues:[{field:'siteAndImprovements.grossLivingArea',reason:'Missing critical value.'}] } } };
    const html = renderToStaticMarkup(React.createElement(Notice,{result}));
    assert.match(html,/Insufficient data/);
    assert.match(html,/No risk score or approval\/rejection conclusion/);
    assert.match(html,/grossLivingArea/);
    assert.match(plainLanguageSummary(result),/No risk score/);
    assert.equal(scoreColor(null),'#64748b');
    assert.equal(renderToStaticMarkup(React.createElement(Notice,{result:{}})),'');
  } finally { await server.close(); }
});

test('unverified existing accounts get a verification action without losing own-report access', async () => {
  const server = await createServer({server:{middlewareMode:true},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]} });
  try {
    const {default: Verification} = await server.ssrLoadModule('/src/EmailVerification.jsx');
    const props={user:{email:'synthetic@example.test'},apiFetch(){},onVerified(){}};
    const html=renderToStaticMarkup(React.createElement(Verification,props));
    assert.match(html,/Send verification email/);
    assert.match(html,/Your own reports remain available/);
    assert.equal(renderToStaticMarkup(React.createElement(Verification,{...props,user:{emailVerified:true}})),'');
  } finally { await server.close(); }
});
