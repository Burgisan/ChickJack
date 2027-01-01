'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const{ROUND_GRACE_MS,DISCONNECT_GRACE_MS,AI_FALLBACK_RETRY_MS,winnerFromTotals,shouldDeferLeave,roundDeadline,delayUntil,disconnectExpired,shouldResumeAiFallback}=require('./match-flow');
test('round winner handles both sides and ties',()=>{
 assert.equal(winnerFromTotals([20,18],['a','b']),'a');
 assert.equal(winnerFromTotals([17,21],['a','b']),'b');
 assert.equal(winnerFromTotals([19,19],['a','b']),null);
});
test('leave is deferred during a round and its result grace period',()=>{
 for(const phase of ['play','settling','settled','starting'])assert.equal(shouldDeferLeave(phase),true);
 for(const phase of ['waiting','awaiting_human','paused'])assert.equal(shouldDeferLeave(phase),false);
});
test('round grace is two seconds and delay is nonnegative',()=>{
 const deadline=roundDeadline(10000);
 assert.equal(deadline,10000+ROUND_GRACE_MS);
 assert.equal(delayUntil(deadline,10000),2000);
 assert.equal(delayUntil(deadline,12000),0);
});
test('disconnect grace leaves time for reconnect before expiry',()=>{
 assert.equal(disconnectExpired(null,100000),false);
 assert.equal(disconnectExpired(1000,1000+DISCONNECT_GRACE_MS-1),false);
 assert.equal(disconnectExpired(1000,1000+DISCONNECT_GRACE_MS),true);
});
test('AI fallback remains queued while waiting and can resume without returning to lobby',()=>{
 assert.equal(shouldResumeAiFallback('awaiting_human',true),true);
 assert.equal(shouldResumeAiFallback('awaiting_human',false),false);
 assert.equal(shouldResumeAiFallback('play',true),false);
 assert.equal(AI_FALLBACK_RETRY_MS,7000);
});
