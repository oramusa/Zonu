import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('legacy null-score row without saved score detail never gets a frontend approval', async () => {
  const server=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try {
    const {computeScore,plainLanguageSummary}=await server.ssrLoadModule('/src/reportHelpers.js');
    const {default:Notice}=await server.ssrLoadModule('/src/AssessmentNotice.jsx');
    // Mirrors mapBackendRow and the print loader for a legacy/null-score row.
    const result={qualityScore:null,recommendation:'review',subject:{address:'Synthetic legacy record'},salesComparison:{comps:[]}};
    result._scoreDetail=computeScore(result);
    assert.equal(result._scoreDetail.score,null);
    assert.equal(result._scoreDetail.rec,'review');
    assert.match(plainLanguageSummary(result),/No risk score/);
    assert.match(renderToStaticMarkup(React.createElement(Notice,{result})),/Insufficient data/);
  } finally {await server.close();}
});

test('batch table preserves unscored review and still displays a genuine zero score',async()=>{
  const server=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try{
    const {default:Panel}=await server.ssrLoadModule('/src/BatchResultsPanel.jsx');
    const {scoreColor,recBadge}=await server.ssrLoadModule('/src/reportHelpers.js');
    const {colors}=await server.ssrLoadModule('/src/theme.js');
    const props={entries:[{id:'synthetic',status:'done',name:'synthetic.pdf',result:{qualityScore:null,recommendation:'review'}}],selectedId:null,
      setEntries(){},setSelectedId(){},setConfirmDelete(){},setActiveTab(){},headingMono(){return{};},btnPrimary(){return{};},btnGhost(){return{};},
      colors,radius:6,scoreColor,recBadge};
    const unscored=renderToStaticMarkup(React.createElement(Panel,props));
    assert.match(unscored,/Not scored/);assert.match(unscored,/Worth a Closer Look/);assert.doesNotMatch(unscored,/Lower Score Band/);
    props.entries[0].result={qualityScore:0,recommendation:'approve'};
    const zero=renderToStaticMarkup(React.createElement(Panel,props));
    assert.match(zero,/Lower Score Band/);assert.doesNotMatch(zero,/Not scored/);
  }finally{await server.close();}
});
