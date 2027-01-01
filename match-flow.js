'use strict';
const ROUND_GRACE_MS=2000,DISCONNECT_GRACE_MS=30000,SERIES_WINS_TO_TAKE=3;
function winnerFromTotals(totals,ids){if(!Array.isArray(totals)||totals.length!==2||!Array.isArray(ids)||ids.length!==2)throw new TypeError('A duel requires two totals and two player IDs.');if(totals[0]===totals[1])return null;return totals[0]>totals[1]?String(ids[0]):String(ids[1]);}
function createSeries(ids,target=SERIES_WINS_TO_TAKE){if(!Array.isArray(ids)||ids.length!==2||String(ids[0])===String(ids[1]))throw new TypeError('A series requires two distinct players.');if(!Number.isInteger(target)||target<1)throw new TypeError('Series target must be a positive integer.');return{target,rounds:0,scoreByUid:{[String(ids[0])]:0,[String(ids[1])]:0},winnerId:null,complete:false};}
function recordSeriesRound(series,ids,winnerId){if(!series||series.complete)return series;const pids=ids.map(String),next={...series,scoreByUid:{...series.scoreByUid},rounds:series.rounds+1};if(winnerId!==null&&winnerId!==undefined&&pids.includes(String(winnerId))){const id=String(winnerId);next.scoreByUid[id]=(next.scoreByUid[id]||0)+1;if(next.scoreByUid[id]>=next.target){next.winnerId=id;next.complete=true;}}return next;}
function shouldDeferLeave(phase){return['play','settling','settled','starting'].includes(phase);}
function roundDeadline(now=Date.now()){return Number(now)+ROUND_GRACE_MS;}
function delayUntil(deadline,now=Date.now()){return Math.max(0,Number(deadline||now+ROUND_GRACE_MS)-Number(now));}
function disconnectExpired(at,now=Date.now(),grace=DISCONNECT_GRACE_MS){return at!==null&&at!==undefined&&Number.isFinite(Number(at))&&Number(now)-Number(at)>=grace;}
function seriesResultFor(series,ids){if(!series)return null;const pids=ids.map(String);return{target:series.target,rounds:series.rounds,scoreByUid:{...series.scoreByUid},winnerId:series.winnerId,complete:!!series.complete,playerOneScore:series.scoreByUid[pids[0]]||0,playerTwoScore:series.scoreByUid[pids[1]]||0};}
module.exports={ROUND_GRACE_MS,DISCONNECT_GRACE_MS,SERIES_WINS_TO_TAKE,winnerFromTotals,createSeries,recordSeriesRound,shouldDeferLeave,roundDeadline,delayUntil,disconnectExpired,seriesResultFor};
