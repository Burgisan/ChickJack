'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const{ROUND_GRACE_MS,DISCONNECT_GRACE_MS,AI_FALLBACK_RETRY_MS,QUICKMATCH_FALLBACK_DELAY_MS,winnerFromTotals,shouldDeferLeave,roundDeadline,delayUntil,disconnectExpired,shouldResumeAiFallback,lowFundsExitPlan,shouldYieldAiSeat,canPairQuickmatchTickets,shouldPauseAiForHumanMatch}=require('./match-flow');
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
 assert.equal(AI_FALLBACK_RETRY_MS,2000);
});

test('an underfunded player leaves matchmaking while a funded opponent is requeued',()=>{
 const plan=lowFundsExitPlan([{uid:'a',bankroll:120},{uid:'b',bankroll:450}], 'a');
 assert.deepEqual(plan,{failedUid:'a',remainingUid:'b',requeueRemaining:true});
});
test('both players leave matchmaking when neither can afford the next entry',()=>{
 const plan=lowFundsExitPlan([{uid:'a',bankroll:120},{uid:'b',bankroll:149}], 'a');
 assert.deepEqual(plan,{failedUid:'a',remainingUid:'b',requeueRemaining:false});
});

test('persistent quickmatch tickets pair only distinct ready players',()=>{
 const readyA={uid:'a',ready:true,pairing:false},readyB={uid:'b',ready:true,pairing:false};
 assert.equal(canPairQuickmatchTickets(readyA,readyB),true);
 assert.equal(canPairQuickmatchTickets(readyA,{...readyB,ready:false}),false);
 assert.equal(canPairQuickmatchTickets(readyA,{...readyB,uid:'a'}),false);
 assert.equal(canPairQuickmatchTickets(readyA,{...readyB,pairing:true}),false);
});
test('AI waits at a safe round boundary when another opted-in player is still finishing a hand',()=>{
 assert.equal(shouldPauseAiForHumanMatch(true,1),true);
 assert.equal(shouldPauseAiForHumanMatch(true,0),false);
 assert.equal(shouldPauseAiForHumanMatch(false,2),false);
});
test('dealer AI only yields its seat when a human opponent is ready',()=>{
 assert.equal(shouldYieldAiSeat(0),false);
 assert.equal(shouldYieldAiSeat(1),true);
 assert.equal(shouldYieldAiSeat(2),true);
});

test('matchmaking uses short fallback waits without removing the result reading pause',()=>{
 assert.equal(QUICKMATCH_FALLBACK_DELAY_MS,3000);
 assert.equal(AI_FALLBACK_RETRY_MS,2000);
 assert.equal(ROUND_GRACE_MS,2000);
});
