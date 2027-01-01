import {readFileSync} from 'node:fs';
import {mapUadToInternalSchema,parseUadXml} from '../src/uadMapping.js';

// Public Appendix D-1 synthetic sample, not customer data.
export const uadBytes=readFileSync(new URL('../test/fixtures/uad36/SF1_Appraisal_v1.4.xml',import.meta.url));
export const usableUad=()=>({
  resultJson:mapUadToInternalSchema(parseUadXml(uadBytes.toString('utf8'))),
  qualityScore:90,recommendation:'review'
});
export const unusableUad=()=>{
  const value=usableUad();
  value.resultJson.salesComparison.comps[0].uadComparableEvidence.currentSaleSelection='unverified';
  return value;
};
