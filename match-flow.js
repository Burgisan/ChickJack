'use strict';
const ROUND_GRACE_MS=2000;
const DISCONNECT_GRACE_MS=30000;
const AI_FALLBACK_RETRY_MS=2000;
const QUICKMATCH_FALLBACK_DELAY_MS=3000;
function winnerFromTotals(totals,ids){
 if(!Array.isArray(totals)||totals.length!==2||!Array.isArray(ids)||ids.length!==2)throw new TypeError('A duel requires two totals and two player IDs.');
 if(totals[0]===totals[1])return null;
 return totals[0]>totals[1]?String(ids[0]):String(ids[1]);
}
function shouldDeferLeave(phase){return['play','settling','settled','starting'].includes(phase);}
function roundDeadline(now=Date.now()){return Number(now)+ROUND_GRACE_MS;}
function delayUntil(deadline,now=Date.now()){return Math.max(0,Number(deadline||now+ROUND_GRACE_MS)-Number(now));}
function disconnectExpired(at,now=Date.now(),grace=DISCONNECT_GRACE_MS){return at!==null&&at!==undefined&&Number.isFinite(Number(at))&&Number(now)-Number(at)>=grace;}
function shouldResumeAiFallback(phase,hasQueueEntry){return phase==='awaiting_human'&&!!hasQueueEntry;}
function lowFundsExitPlan(players,failedUid,minimum=150){
 const failed=Array.isArray(players)?players.find(p=>!p.bot&&String(p.uid)===String(failedUid)):null;
 if(!failed)return null;
 const remaining=players.find(p=>p!==failed&&!p.bot);
 return {failedUid:String(failed.uid),remainingUid:remaining?String(remaining.uid):null,requeueRemaining:!!remaining&&Number(remaining.bankroll||0)>=minimum};
}
function shouldYieldAiSeat(readyHumanCount){return Number(readyHumanCount)>0;}
function canPairQuickmatchTickets(first,second){return !!first&&!!second&&String(first.uid)!==String(second.uid)&&first.ready===true&&second.ready===true&&!first.pairing&&!second.pairing;}
function shouldPauseAiForHumanMatch(hasOwnTicket,otherTicketCount){return !!hasOwnTicket&&Number(otherTicketCount)>0;}
module.exports={ROUND_GRACE_MS,DISCONNECT_GRACE_MS,AI_FALLBACK_RETRY_MS,QUICKMATCH_FALLBACK_DELAY_MS,winnerFromTotals,shouldDeferLeave,roundDeadline,delayUntil,disconnectExpired,shouldResumeAiFallback,lowFundsExitPlan,shouldYieldAiSeat,canPairQuickmatchTickets,shouldPauseAiForHumanMatch};
