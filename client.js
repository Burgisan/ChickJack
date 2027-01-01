'use strict';
const $=id=>document.getElementById(id);
let socket,token=localStorage.getItem('chickjack_token')||'',profile=null,authMode='login',room=null,leaderTimer=null,lastEmoteId=null,emoteOpen=false;
const money=n=>Math.floor(Number(n)||0).toLocaleString('en-US');
function connect(){
 const scheme=location.protocol==='https:'?'wss:':'ws:';socket=new WebSocket(scheme+'//'+location.host+'/duel/ws');
 socket.onopen=()=>{if(token)send('auth',{token});else send('leaderboard')};
 socket.onmessage=e=>{let m;try{m=JSON.parse(e.data)}catch{return}handle(m)};
 socket.onclose=()=>{setTimeout(connect,2200)};
}
function send(type,data={}){if(socket&&socket.readyState===1)socket.send(JSON.stringify({type,...data}));}
function handle(m){
 if(m.type==='authenticated'){profile=m.profile;token=m.token||token;if(token)localStorage.setItem('chickjack_token',token);$('authOverlay').classList.add('hidden');paintProfile(m.ads);send('leaderboard');updateTop();return}
 if(m.type==='profile'){profile=m.profile;updateTop();return}
 if(m.type==='ads'){paintAds(m);return}
 if(m.type==='leaderboard'){paintLeaderboard(m.rows||[]);return}
 if(m.type==='room'){room=m.room;renderRoom();if(room.lastEmote&&room.lastEmote.id!==lastEmoteId){lastEmoteId=room.lastEmote.id;showEmote(room.lastEmote)}return}
 if(m.type==='left'){room=null;location.reload();return}
 if(m.type==='tables'){return}
 if(m.type==='error'){notice(m.message);$('authNotice').textContent=m.message;if($('roomNotice'))$('roomNotice').textContent=m.message;return}
 if(m.type==='reward'){profile=m.profile;paintAds(m.ads);updateTop();$('rewardNotice').textContent=m.message||'Chips added.';return}
}
function notice(t){$('homeNotice').textContent=t}
function updateTop(){const b=profile?money(profile.bankroll):'—';$('balance').textContent=profile?b:'—';$('topBalance').textContent=profile?b:'—';$('balanceMeta').textContent=profile?profile.username+' · '+profile.wins+' wins':'Sign in to view your balance';$('accountBtn').textContent=profile?profile.username:'Sign in';$('rewardBtn').disabled=!profile}
function paintProfile(ads){updateTop();if(ads)paintAds(ads)}
function paintAds(a){$('rewardRemaining').textContent=(a.left??0)+' / '+(a.daily??0)+' views';$('rewardBtn').disabled=!profile||a.left<=0;$('rewardBtn').textContent=a.left>0?'▶ Watch & earn':'Daily limit reached'}
function paintLeaderboard(rows){$('leaderRows').innerHTML=rows.length?rows.slice(0,8).map((r,i)=>'<tr><td class="rank">'+String(i+1).padStart(2,'0')+'</td><td class="leadername">'+escapeHtml(r.username)+'</td><td class="positive">'+money(r.bankroll)+'</td></tr>').join(''):'<tr><td colspan="3" style="text-align:center;color:#758196">No players yet</td></tr>'}
function escapeHtml(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function cardHTML(c){if(c.hidden)return '<div class="playingcard back">✦</div>';const red=c.s==='♥'||c.s==='♦';return '<div class="playingcard '+(red?'red':'')+'"><span>'+c.r+'</span><span class="suit">'+c.s+'</span><span class="bottom">'+c.r+'</span></div>'}
const EMOTES=['😂','😬','😎','😭','🔥','👏','🤯','🫣','💀','🧠'];
function showEmote(e){
 const stage=$('emoteStage');if(!stage)return;
 const node=document.createElement('div');node.className='emote-float '+(e.userId===profile?.id?'mine':'theirs');
 node.innerHTML='<span>'+e.emoji+'</span><span class="caption">'+(e.userId===profile?.id?'YOU':'OPPONENT')+'</span>';
 stage.replaceChildren(node);setTimeout(()=>{if(node.isConnected)node.remove()},1800);
}
function emoteMarkup(){return '<div class="emote-launch"><button class="emote-toggle" id="emoteToggle">☺ REACT</button></div><div class="emote-tray '+(emoteOpen?'':'hidden')+'" id="emoteTray">'+EMOTES.map(e=>'<button class="emote" data-emoji="'+e+'" aria-label="Send '+e+'">'+e+'</button>').join('')+'</div>'}
function renderRoom(){
 const r=room,me=r.players.find(p=>p.userId===profile?.id),opp=r.players.find(p=>p.userId!==profile?.id);
 $('tableStatus').innerHTML='<span class="dot"></span>'+escapeHtml(r.phase.toUpperCase());
 if(!me)return;
 const player=(p,right)=>'<div class="player '+(right?'right':'')+'"><div class="playername">'+escapeHtml(p.name)+(p.userId===profile?.id?' · YOU':'')+'</div><div class="playerstatus">'+(p.isBot?'AI · BASIC STRATEGY':(p.online?'CONNECTED':'RECONNECTING'))+(p.userId===r.currentUserId?' · YOUR MOVE':'')+'</div><div class="scoreline"><span class="score '+(p.total>21?'over':'')+'">'+p.total+'</span><span class="target">/ 21</span></div><div class="cardrow">'+p.cards.map(cardHTML).join('')+'</div></div>';
 const waiting=r.players.length<2||r.phase==='waiting';
 let body='<div class="versus">'+player(me,false)+'<div class="vs">VS</div>'+(opp?player(opp,true):'<div class="player right"><div class="playername">Waiting for opponent</div><div class="playerstatus">ROOM '+r.code+'</div><div class="scoreline"><span class="score">—</span></div><div class="cardrow"></div></div>')+'</div>';
 let title='',sub='',controls='';
 if(waiting){title='Your table is ready';sub='Invite code: '+r.code+' · Share it to bring in an opponent.';controls='<button class="btn subtle" id="copyCode">Copy invite code · '+r.code+'</button> <button class="btn ghost" id="leaveBtn">Leave room</button>'}
 else if(r.phase==='play'){const mine=r.currentUserId===profile.id;title=mine?'Your move':'Opponent is thinking';sub=mine?'Draw another card or hold your total.':(opp?.isBot?'Dealer AI is playing by the book.':'Waiting for '+escapeHtml(opp?.name||'opponent')+'.');controls=mine?'<button class="btn primary draw" id="drawBtn">＋ Draw card</button><button class="btn subtle hold" id="holdBtn">Hold</button>':'<button class="btn subtle" disabled>Waiting for opponent…</button>'}
 else if(r.phase==='settled'){title=r.result?.winnerId===profile.id?'You win the duel':r.result?.winnerId?'You lost this duel':'It’s a draw';sub=(r.result?.reason||'Match settled')+' · '+((r.result?.deltaByUid?.[profile.id]||0)>0?'+':'')+money(r.result?.deltaByUid?.[profile.id]||0)+' chips';controls='<button class="btn primary" id="rematchBtn">Play again</button><button class="btn subtle" id="leaveBtn">Leave table</button>'}
 else {title='Match lobby';sub='Waiting for the duel to begin.';controls=''}
 $('arena').innerHTML=body+'<div class="centerstatus"><div class="turntitle">'+title+'</div><div class="turnsub">'+sub+'</div></div><div class="controls">'+controls+'</div><div class="notice" id="roomNotice"></div>';
 if($('drawBtn'))$('drawBtn').onclick=()=>send('action',{action:'draw'});
 if($('holdBtn'))$('holdBtn').onclick=()=>send('action',{action:'hold'});
 if($('copyCode'))$('copyCode').onclick=async()=>{try{await navigator.clipboard.writeText(r.code);notice('Invite code copied.')}catch{notice('Room code: '+r.code)}};
 if($('leaveBtn'))$('leaveBtn').onclick=()=>send('leave');
 if($('rematchBtn'))$('rematchBtn').onclick=()=>send('rematch');
 if($('emoteToggle'))$('emoteToggle').onclick=()=>{emoteOpen=!emoteOpen;const tray=$('emoteTray');tray.classList.toggle('hidden',!emoteOpen)};
 document.querySelectorAll('.emote[data-emoji]').forEach(btn=>btn.onclick=()=>{send('action',{action:'emote',emoji:btn.dataset.emoji});emoteOpen=false;$('emoteTray').classList.add('hidden')});
}
function showAuth(mode){authMode=mode;$('authOverlay').classList.remove('hidden');$('authTitle').textContent=mode==='login'?'Welcome back':'Create your player';$('authHint').textContent=mode==='login'?'Sign in to enter the arena.':'Choose a handle and secure password.';$('authSubmit').textContent=mode==='login'?'Sign in':'Create account';$('switchText').textContent=mode==='login'?'New here?':'Already have an account?';$('switchAuth').textContent=mode==='login'?'Create account':'Sign in';$('adultRow').style.display=mode==='register'?'block':'none';$('authNotice').textContent='';$('password').autocomplete=mode==='login'?'current-password':'new-password'}
$('accountBtn').onclick=()=>profile?(()=>{if(confirm('Sign out of ChickJack?')){token='';profile=null;localStorage.removeItem('chickjack_token');updateTop();}})():showAuth('login');
$('authCancel').onclick=()=>$('authOverlay').classList.add('hidden');
$('switchAuth').onclick=()=>showAuth(authMode==='login'?'register':'login');
$('authForm').onsubmit=e=>{e.preventDefault();send(authMode,{username:$('username').value,password:$('password').value,adult:$('adultCheck').checked})};
$('quickBtn').onclick=()=>profile?send('quickmatch'):showAuth('login');
$('createBtn').onclick=()=>profile?send('create'):showAuth('login');
$('joinBtn').onclick=()=>profile?send('join',{code:$('joinCode').value.trim().toUpperCase()}):showAuth('login');
$('refreshBtn').onclick=()=>{send('profile');send('leaderboard');send('ads')};
$('rewardBtn').onclick=()=>{$('rewardOverlay').classList.remove('hidden');send('ads')};
$('rewardCancel').onclick=()=>$('rewardOverlay').classList.add('hidden');
$('demoReward').onclick=()=>send('reward',{proof:'demo'});
connect();setInterval(()=>{if(socket?.readyState===1){send('leaderboard');if(profile)send('ads')}},30000);
