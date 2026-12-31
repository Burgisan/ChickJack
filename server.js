'use strict';
const http = require('http');
const express = require('express');
const WebSocket = require('ws');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 10000);
const DATABASE_URL = process.env.DATABASE_URL;
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!DATABASE_URL || !SESSION_SECRET) {
  console.error('Missing DATABASE_URL or SESSION_SECRET environment variable.');
  process.exit(1);
}
const pool = new Pool({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 5 });
const app = express();
app.use(express.json({ limit: '16kb' }));
app.get('/', (_req, res) => res.sendFile(__dirname + '/index.html'));
app.get('/online-table.js', (_req, res) => res.sendFile(__dirname + '/online-table.js'));
app.get('/health', (_req, res) => res.json({ ok: true, service: 'blackJ online' }));
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws', maxPayload: 16 * 1024 });
const rooms = new Map();
const suits = ['♠','♥','♦','♣'];
const ranks = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
const hash = s => crypto.createHmac('sha256', SESSION_SECRET).update(s).digest('hex');
const send = (ws, type, data={}) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, ...data })); };
const money = n => Math.round((Number(n) || 0) * 100) / 100;
const cardValue = c => c.r === 'A' ? 11 : (['J','Q','K'].includes(c.r) ? 10 : Number(c.r));
function handTotal(cards) { let total=0, aces=0; for (const c of cards) { total += cardValue(c); if (c.r==='A') aces++; } while(total>21 && aces){total-=10;aces--;} return { total, soft: aces>0 }; }
const natural = h => h.cards.length===2 && handTotal(h.cards).total===21 && !h.split;
function shuffleCards(a) { for(let i=a.length-1;i>0;i--){const j=crypto.randomInt(i+1);[a[i],a[j]]=[a[j],a[i]];} return a; }
function shuffledShoe(decks=6) {
  const a=[]; for(let d=0;d<decks;d++) for(const s of suits) for(const r of ranks) a.push({r,s,id:`${d}:${s}:${r}`});
  return shuffleCards(a);
}
async function initDb(){
  await pool.query(`CREATE TABLE IF NOT EXISTS bj_users (
    id BIGSERIAL PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    bankroll NUMERIC(14,2) NOT NULL DEFAULT 1000, wins BIGINT NOT NULL DEFAULT 0,
    losses BIGINT NOT NULL DEFAULT 0, pushes BIGINT NOT NULL DEFAULT 0,
    net NUMERIC(14,2) NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS bj_sessions (
    token_hash TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES bj_users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS bj_users_leaderboard ON bj_users (bankroll DESC)');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS bj_users_username_ci ON bj_users (lower(username))');
}
async function issueSession(userId){
  const token=crypto.randomBytes(32).toString('hex');
  await pool.query('INSERT INTO bj_sessions(token_hash,user_id,expires_at) VALUES($1,$2,NOW()+INTERVAL \'30 days\')',[hash(token),userId]);
  return token;
}
async function getUser(token){
  if(typeof token!=='string'||token.length<40||token.length>100)return null;
  const q=await pool.query(`SELECT u.id,u.username,u.bankroll,u.wins,u.losses,u.pushes,u.net
    FROM bj_sessions s JOIN bj_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW()`,[hash(token)]);
  return q.rows[0]||null;
}
function profile(u){return {id:String(u.id),username:u.username,bankroll:money(u.bankroll),wins:Number(u.wins),losses:Number(u.losses),pushes:Number(u.pushes),net:money(u.net)};}
function randomCode(){let s='';for(let i=0;i<5;i++)s+='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(0, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'.length)];return s;}
function roomFor(ws){return ws.roomCode?rooms.get(ws.roomCode):null;}
function playerFor(room,ws){return room?.players.find(p=>p.userId===String(ws.user.id));}
function publicRoom(room,viewerId){
  return {code:room.code,isPublic:room.isPublic,turnMs:room.turnEnds?Math.max(0,room.turnEnds-Date.now()):0,dealMs:room.dealAt?Math.max(0,room.dealAt-Date.now()):0,hostId:room.hostId,phase:room.phase,players:room.players.map(p=>({userId:p.userId,name:p.name,bankroll:p.bankroll,bet:p.bet,nextBet:p.nextBet??null,last:p.last||null,sitting:!!p.sitting,online:!!p.ws,ready:p.bet>0,
    hands:p.hands.map(h=>({cards:h.cards,total:handTotal(h.cards).total,soft:handTotal(h.cards).soft,done:!!h.done,busted:handTotal(h.cards).total>21,result:h.result||null}))})),
    dealer:room.dealer.map((c,i)=>room.holeHidden&&i===1?{hidden:true}:c),dealerTotal:room.holeHidden&&room.dealer.length>1?cardValue(room.dealer[0]):handTotal(room.dealer).total,
    currentUserId:room.currentPlayerId,currentHand:room.handIndex,host:room.hostId===viewerId,note:room.note||''};
}
const TURN_MS=10000, DEAL_MS=500, BET_MS=10000;
const busyRound=r=>r.phase==='play'||r.phase==='dealer';
function tableList(){return [...rooms.values()].filter(r=>r.isPublic).map(r=>({code:r.code,players:r.players.map(p=>p.name),playing:busyRound(r)}));}
function pushTables(){const tables=tableList();for(const ws of wss.clients)if(ws.user&&!ws.roomCode)send(ws,'tables',{tables});}
// Turn timer (all tables) and automatic deal (public tables).
function schedule(r){
  const turn=r.phase==='play'&&r.currentPlayerId?`${r.currentPlayerId}:${r.handIndex}:${current(r)?.hands[r.handIndex]?.cards.length}`:'';
  if(turn!==r.turnKey){clearTimeout(r.turnTimer);r.turnKey=turn;r.turnEnds=0;
    if(turn){r.turnEnds=Date.now()+TURN_MS;r.turnTimer=setTimeout(()=>{const p=current(r);if(p&&r.phase==='play'){try{playerAction(r,p,'stand');}catch(e){console.error(e);}}},TURN_MS);}}
  const ready=!busyRound(r)&&r.players.filter(p=>p.ws&&p.bet>0&&p.bet<=p.bankroll).length>=2;
  if(!ready){clearTimeout(r.dealTimer);r.dealAt=0;}
  else{
    // Deal at once when everyone has bet or sat out; otherwise give the others BET_MS.
    const wait=r.players.some(p=>p.ws&&!p.bet&&!p.sitting)?BET_MS:DEAL_MS;
    if(!r.dealAt||r.dealWait!==wait){clearTimeout(r.dealTimer);r.dealWait=wait;r.dealAt=Date.now()+wait;r.dealTimer=setTimeout(()=>{r.dealAt=0;try{startRound(r);}catch(e){r.note=e.message;broadcast(r);}},wait);}
  }
}
function destroy(r){clearTimeout(r.turnTimer);clearTimeout(r.dealTimer);rooms.delete(r.code);}
function broadcast(room){if(rooms.get(room.code)!==room)return;schedule(room);for(const p of room.players) if(p.ws) send(p.ws,'room',{room:publicRoom(room,p.userId)});pushTables();}
function prune(r){r.players=r.players.filter(p=>p.ws);if(!r.players.length){destroy(r);pushTables();return;}if(!r.players.some(p=>p.userId===r.hostId))r.hostId=r.players[0].userId;}
function seatedElsewhere(uid,code){return [...rooms.values()].some(r=>r.code!==code&&r.players.some(p=>p.userId===uid));}
function sendError(ws,message){send(ws,'error',{message});}
function getRoom(ws){const r=roomFor(ws);if(!r||!playerFor(r,ws)){sendError(ws,'You are no longer in that room.');return null;}return r;}
function current(r){return r.players.find(p=>p.userId===r.currentPlayerId);}
function nextTurn(r){
  while(r.turnIndex<r.turnOrder.length){
    const uid=r.turnOrder[r.turnIndex],p=r.players.find(x=>x.userId===uid);
    if(!p||!p.hands[r.handIndex]){r.turnIndex++;r.handIndex=0;continue;}
    const h=p.hands[r.handIndex];
    if(h.done||handTotal(h.cards).total>=21){h.done=true;r.handIndex++;continue;}
    r.currentPlayerId=uid;
    if(p.ws){} else {h.done=true;r.handIndex++;continue;}
    return;
  }
  r.currentPlayerId=null; r.phase='dealer'; dealerPlay(r).catch(e=>{console.error(e);r.note='Dealer error; round cancelled.';r.phase='lobby';broadcast(r);});
}
async function dealerPlay(r){
  r.holeHidden=false;
  if(!r.players.some(p=>p.hands.some(h=>!h.surrendered&&handTotal(h.cards).total<=21))){settle(r);return;}
  while(handTotal(r.dealer).total<17) r.dealer.push(draw(r));
  settle(r);
}
function draw(r){if(!r.shoe.length)throw Error('The shoe is exhausted. The round cannot continue without repeating a card.');return r.shoe.pop();}
async function settle(r){
  const dt=handTotal(r.dealer).total,dn=natural({cards:r.dealer,split:false});
  for(const p of r.players){let wins=0,losses=0,pushes=0,net=0;
    for(const h of p.hands){const t=handTotal(h.cards).total;let returned=0,result='Lost';
      if(h.surrendered){returned=h.bet/2;result='Surrendered';}
      else if(t>21){result='Bust';}
      else if(natural(h)&&!dn){returned=h.bet*2.5;result='Blackjack';}
      else if(dn&&!natural(h)){result='Lost';}
      else if(dt>21||t>dt){returned=h.bet*2;result='Won';}
      else if(t===dt){returned=h.bet;result='Push';}
      p.bankroll=money(p.bankroll+returned);const delta=money(returned-h.bet);net=money(net+delta);h.result={label:result,net:delta};
      if(delta>0)wins++;else if(delta<0)losses++;else pushes++;
    }
    p.stats={wins,losses,pushes,net};
    await pool.query(`UPDATE bj_users SET bankroll=$1,wins=wins+$2,losses=losses+$3,pushes=pushes+$4,net=net+$5 WHERE id=$6`,[p.bankroll,wins,losses,pushes,net,p.userId]);
    const refreshed=await pool.query('SELECT id,username,bankroll,wins,losses,pushes,net FROM bj_users WHERE id=$1',[p.userId]);
    if(refreshed.rows[0]){p.bankroll=money(refreshed.rows[0].bankroll);if(p.ws){p.ws.user=profile(refreshed.rows[0]);send(p.ws,'profile',{profile:profile(refreshed.rows[0])});}}
  }
  r.phase='settled';r.currentPlayerId=null;r.note=dn?'Dealer has blackjack.':dt>21?'Dealer busts.':dt<17?'All hands are out, so the dealer does not draw.':'Dealer has '+dt+'.';for(const p of r.players){p.last=p.hands.length?p.hands.map(h=>`${h.result.label} ${h.result.net>=0?'+':''}${h.result.net.toFixed(2)}`).join(', '):null;if(p.nextBet!=null){p.bet=p.nextBet;p.nextBet=null;}if(p.bet>p.bankroll)p.bet=0;}prune(r);broadcast(r);
}
function startRound(r){
  if(r.phase!=='lobby'&&r.phase!=='settled')throw Error('A round is already in progress.');
  const betting=r.players.filter(p=>p.ws&&p.bet>0&&p.bet<=p.bankroll);
  if(betting.length<2)throw Error('At least two players need to place a bet.');
  clearTimeout(r.dealTimer);r.dealAt=0;
  if(r.dealer.length)r.discard.push(...r.dealer);
  for(const p of r.players)for(const h of p.hands)r.discard.push(...h.cards);
  r.dealer=[];for(const p of r.players)p.hands=[];
  if(!r.shoe.length)r.shoe=shuffledShoe(6);
  if(r.discard.length>=Math.ceil(6*52*2/3)){r.shoe=shuffleCards([...r.shoe,...r.discard]);r.discard=[];r.note='The full six-deck shoe was collected and reshuffled at two-thirds penetration.';}else r.note='';
  r.holeHidden=true;r.phase='play';r.currentHand=0;r.turnOrder=betting.map(p=>p.userId);r.turnIndex=0;r.handIndex=0;
  for(const p of betting){p.bankroll=money(p.bankroll-p.bet);p.hands=[{cards:[draw(r)],bet:p.bet,done:false,split:false,surrendered:false,result:null}];}
  r.dealer=[draw(r)];
  for(const p of betting)p.hands[0].cards.push(draw(r));
  r.dealer.push(draw(r));
  if(handTotal(r.dealer).total===21){r.holeHidden=false;settle(r);return;}
  // Natural player hands stand automatically.
  nextTurn(r);broadcast(r);
}
function playerAction(r,p,action){
  if(r.phase!=='play'||r.currentPlayerId!==p.userId)throw Error('It is not your turn.');
  const h=p.hands[r.handIndex];if(!h||h.done)throw Error('This hand is already complete.');
  const t=handTotal(h.cards).total,two=h.cards.length===2;
  if(action==='hit'){
    const c=draw(r);h.cards.push(c);if(handTotal(h.cards).total>=21)h.done=true;
  }else if(action==='stand'){h.done=true;
  }else if(action==='double'){
    if(!two||p.bankroll<h.bet)throw Error('Double is not available.');p.bankroll=money(p.bankroll-h.bet);h.bet=money(h.bet*2);h.cards.push(draw(r));h.done=true;
  }else if(action==='split'){
    if(!two||p.hands.length>=4||p.bankroll<h.bet||cardValue(h.cards[0])!==cardValue(h.cards[1]))throw Error('Split is not available.');
    p.bankroll=money(p.bankroll-h.bet);const moved=h.cards.pop(),splitAces=moved.r==='A';const nh={cards:[moved],bet:h.bet,done:false,split:true,surrendered:false,result:null};p.hands.splice(r.handIndex+1,0,nh);h.split=true;h.cards.push(draw(r));nh.cards.push(draw(r));
    if(splitAces){h.done=true;nh.done=true;}else{if(handTotal(h.cards).total>=21)h.done=true;if(handTotal(nh.cards).total>=21)nh.done=true;}
  }else if(action==='surrender'){
    if(!two||h.split)throw Error('Surrender is not available.');h.surrendered=true;h.done=true;
  }else throw Error('Unknown action.');
  if(h.done){r.handIndex++;nextTurn(r);}broadcast(r);
}
function leaveRoom(ws){const r=roomFor(ws);if(!r)return;const uid=String(ws.user?.id||'');const departing=r.players.find(p=>p.userId===uid);if(departing)for(const h of departing.hands)r.discard.push(...h.cards);r.players=r.players.filter(p=>p.userId!==uid);ws.roomCode=null;
  if(!r.players.length){destroy(r);pushTables();return;}
  if(r.hostId===uid)r.hostId=r.players[0].userId;
  if(r.phase==='play'&&r.currentPlayerId===uid){r.currentPlayerId=null;r.turnIndex++;r.handIndex=0;nextTurn(r);}
  broadcast(r);
}
async function handle(ws,msg){
  if(!msg||typeof msg!=='object'||typeof msg.type!=='string')return;
  if(msg.type==='register'||msg.type==='login'){
    const username=String(msg.username||'').trim();const password=String(msg.password||'');
    if(!/^[A-Za-z0-9_]{3,18}$/.test(username)||password.length<8||password.length>128)return sendError(ws,'Use a 3–18 character username (letters, numbers, underscore) and a password of at least 8 characters.');
    let user;
    if(msg.type==='register'){
      try{const ph=await bcrypt.hash(password,12);const q=await pool.query('INSERT INTO bj_users(username,password_hash) VALUES($1,$2) RETURNING id,username,bankroll,wins,losses,pushes,net',[username,ph]);user=q.rows[0];}
      catch(e){if(e.code==='23505')return sendError(ws,'That username is already taken.');throw e;}
    }else{
      const q=await pool.query('SELECT id,username,password_hash,bankroll,wins,losses,pushes,net FROM bj_users WHERE lower(username)=lower($1)',[username]);
      if(!q.rows[0]||!(await bcrypt.compare(password,q.rows[0].password_hash)))return sendError(ws,'Incorrect username or password.');user=q.rows[0];
    }
    const token=await issueSession(user.id);ws.user=profile(user);send(ws,'authenticated',{token,profile:profile(user)});return;
  }
  if(msg.type==='auth'){
    const user=await getUser(msg.token);if(!user)return sendError(ws,'Session expired. Please log in again.');ws.user=profile(user);send(ws,'authenticated',{profile:profile(user)});return;
  }
  if(msg.type==='leaderboard'){
    const q=await pool.query('SELECT username,bankroll,wins,losses,pushes,net FROM bj_users ORDER BY bankroll DESC,net DESC LIMIT 20');send(ws,'leaderboard',{rows:q.rows.map(x=>({username:x.username,bankroll:money(x.bankroll),wins:Number(x.wins),losses:Number(x.losses),pushes:Number(x.pushes),net:money(x.net)}))});return;
  }
  if(!ws.user)return sendError(ws,'Please log in first.');
  if(msg.type==='tables'){send(ws,'tables',{tables:tableList()});return;}
  if((msg.type==='create'||msg.type==='join')&&seatedElsewhere(ws.user.id,msg.type==='join'?String(msg.code||'').toUpperCase():ws.roomCode))return sendError(ws,'This account is already seated at another table.');
  if(msg.type==='create'){
    const existingRoom=roomFor(ws);if(existingRoom&&busyRound(existingRoom))return sendError(ws,'Finish the current round before creating or joining another room.');
    leaveRoom(ws);let code;do{code=randomCode()}while(rooms.has(code));const room={code,isPublic:msg.public===true,hostId:ws.user.id,players:[{userId:ws.user.id,name:ws.user.username,bankroll:ws.user.bankroll,bet:0,hands:[],ws,stats:null}],phase:'lobby',dealer:[],holeHidden:true,shoe:shuffledShoe(6),discard:[],turnOrder:[],turnIndex:0,handIndex:0,currentPlayerId:null,note:msg.public===true?'Public table open. The deal starts once two players bet.':'Room created. Share the code with friends. The deal starts once two players bet.'};rooms.set(code,room);ws.roomCode=code;broadcast(room);return;
  }
  if(msg.type==='join'){
    const existingRoom=roomFor(ws);if(existingRoom&&busyRound(existingRoom))return sendError(ws,'Finish the current round before creating or joining another room.');
    if(ws.roomCode!==String(msg.code||'').toUpperCase())leaveRoom(ws);const code=String(msg.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r)return sendError(ws,'Room not found. Check the code.');    const existing=r.players.find(p=>p.userId===ws.user.id);if(existing){existing.ws=ws;existing.name=ws.user.username;ws.roomCode=code;broadcast(r);return;}
    if(r.players.length>=6)return sendError(ws,'This table is full (six players maximum).');
    r.players.push({userId:ws.user.id,name:ws.user.username,bankroll:ws.user.bankroll,bet:0,hands:[],ws,stats:null});ws.roomCode=code;broadcast(r);return;
  }
  if(msg.type==='leave'){const r=roomFor(ws);if(r&&busyRound(r)&&playerFor(r,ws)?.hands.length)return sendError(ws,'You cannot leave during a live round. You can leave after it settles.');leaveRoom(ws);send(ws,'left');return;}
  if(msg.type==='bet'){
    const r=getRoom(ws);if(!r)return;const p=playerFor(r,ws),v=Number(msg.amount);if(!Number.isFinite(v)||(v!==0&&v<1)||v>p.bankroll||v>1000000)return sendError(ws,'Bet must be between 1 and your available bankroll.');p.sitting=v===0;if(busyRound(r))p.nextBet=money(v);else{p.bet=money(v);r.phase='lobby';}broadcast(r);return;
  }
  if(msg.type==='topup'){
    const r=getRoom(ws);if(!r)return;if(r.phase==='play'||r.phase==='dealer')return sendError(ws,'Top-ups are only available between rounds.');const p=playerFor(r,ws);p.bankroll=money(p.bankroll+1000);await pool.query('UPDATE bj_users SET bankroll=$1 WHERE id=$2',[p.bankroll,p.userId]);ws.user.bankroll=p.bankroll;send(ws,'profile',{profile:ws.user});broadcast(r);return;
  }
  if(msg.type==='action'){
    const r=getRoom(ws);if(!r)return;const p=playerFor(r,ws);try{playerAction(r,p,String(msg.action||''));}catch(e){return sendError(ws,e.message);}return;
  }
  sendError(ws,'Unknown command.');
}
wss.on('connection',ws=>{
  ws.isAlive=true;ws.on('pong',()=>ws.isAlive=true);
  ws.on('message',raw=>{let msg;try{msg=JSON.parse(raw.toString());}catch{return sendError(ws,'Invalid message.');}handle(ws,msg).catch(e=>{console.error(e);sendError(ws,'Server error. Please try again.');});});
  ws.on('close',()=>{const r=roomFor(ws);if(r){const p=playerFor(r,ws);if(p){p.ws=null;if(r.hostId===p.userId){const replacement=r.players.find(x=>x.ws);if(replacement)r.hostId=replacement.userId;}if(r.phase==='play'&&r.currentPlayerId===p.userId){const h=p.hands[r.handIndex];if(h)h.done=true;r.handIndex++;nextTurn(r);}if(!busyRound(r))prune(r);broadcast(r);}}});
});
setInterval(()=>{for(const ws of wss.clients){if(!ws.isAlive){ws.terminate();continue;}ws.isAlive=false;ws.ping();}},25000).unref();
initDb().then(()=>server.listen(PORT,()=>console.log(`blackJ online listening on ${PORT}`))).catch(e=>{console.error('Database initialization failed:',e);process.exit(1);});
