import {test} from 'node:test';
import assert from 'node:assert/strict';
import {STANDARD_THRESHOLDS,validateRiskThresholds} from '../src/localRiskProfile.js';
test('standard defaults preserved',()=>assert.deepEqual(validateRiskThresholds(),STANDARD_THRESHOLDS));
test('custom thresholds do not mutate standard',()=>{
  const p=validateRiskThresholds({netAdjustmentPct:{minor:12,major:22}});
  assert.equal(p.netAdjustmentPct.major,22);
  assert.equal(STANDARD_THRESHOLDS.netAdjustmentPct.major,15);
  assert.ok(Object.isFrozen(p.netAdjustmentPct));
});
test('reject invalid and nonnumeric thresholds',()=>{
  for(const v of [{minor:15,major:10},{minor:10,major:10},{minor:0,major:15},{minor:'10',major:15},{minor:10,major:Infinity},{minor:10,major:101},null,{minor:10,major:15,extra:true}])
    assert.throws(()=>validateRiskThresholds({netAdjustmentPct:v}));
});
test('reject unknown fields and fractional ordinal thresholds',()=>{
  assert.throws(()=>validateRiskThresholds({compliance:{minor:1,major:2}}));
  assert.throws(()=>validateRiskThresholds({quality:{minor:1.5,major:2}}));
  assert.throws(()=>validateRiskThresholds({condition:{minor:1,major:6}}));
  assert.throws(()=>validateRiskThresholds(null));
});
