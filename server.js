'use strict';
const http=require('http'),express=require('express'),WebSocket=require('ws'),{Pool}=require('pg'),bcrypt=require('bcryptjs'),crypto=require('crypto'),path=require('path');
const PORT=Number(process.env.PORT||10000),DATABASE_URL=process.env.DATABASE_URL,SESSION_SECRET=process.env.SESSION_SECRET;
if(!DATABASE_URL||!SESSION_SECRET){console.error('Missing DATABASE_URL or SESSION_SECRET');process.exit(1)}
const pool=new Pool({connectionString:DATABASE_URL,ssl:{rejectUnauthorized:false},max:5});
const app=express();app.use(express.json({limit:'8kb'}));
app.get('/health',(_q,s)=>s.json({ok:true,service:'chickjack-duel'}));
app.get('/',(_q,s)=>s.sendFile(path.join(__dirname,'index.html')));
app.get('/duel',(q,s)=>s.sendFile(path.join(__dirname,'index.html')));
app.get('/admin',(q,s)=>s.sendFile(path.join(__dirname,'admin.html')));
app.get('/legal',(q,s)=>s.sendFile(path.join(__dirname,'legal.html')));
app.get('/duel/client.js',(q,s)=>s.sendFile(path.join(__dirname,'client.js')));
app.get('/logo.svg',(q,s)=>s.type('image/svg+xml').sendFile(path.join(__dirname,'logo.svg')));
app.get('/favicon.svg',(q,s)=>s.type('image/svg+xml').sendFile(path.join(__dirname,'favicon.svg')));
app.get('/favicon.ico',(q,s)=>s.type('image/svg+xml').sendFile(path.join(__dirname,'favicon.svg')));
app.get('/duel/config',(_q,s)=>s.json({name:'ChickJack Duel',adMode:process.env.REWARDED_AD_PROVIDER?'verified-provider-required':'disabled-demo-only'}));

const adminSecret=()=>process.env.ADMIN_SECRET||'';
function adminAuth(req,res,next){
 const token=String(req.headers.authorization||'').replace(/^Bearer /i,'');
 const session=adminSessions.get(token);
 if(!session||session.expires<Date.now()){if(token)adminSessions.delete(token);return res.status(401).json({error:'Admin session expired. Sign in again.'})}
 next();
}
function constantEqual(a,b){const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y)}
app.post('/admin/api/login',(req,res)=>{
 const ip=req.ip||'unknown',now=Date.now(),attempt=adminLoginAttempts.get(ip)||{count:0,until:now};
 if(now-attempt.until>600000){attempt.count=0;attempt.until=now}
 if(attempt.count>=8)return res.status(429).json({error:'Too many attempts. Wait ten minutes.'});
 const secret=adminSecret();
 if(!secret||!constantEqual(req.body?.secret||'',secret)){attempt.count++;adminLoginAttempts.set(ip,attempt);return res.status(401).json({error:'Invalid admin secret.'})}
 adminLoginAttempts.delete(ip);
 const token=crypto.randomBytes(32).toString('hex');
 adminSessions.set(token,{expires:now+8*60*60*1000});
 res.json({token,expiresIn:28800});
});
app.get('/admin/api/overview',adminAuth,async(_req,res)=>{
 try{
  const q=await pool.query(`SELECT COUNT(*)::int AS users,COALESCE(SUM(bankroll),0)::bigint AS chips,COUNT(*) FILTER(WHERE is_suspended)::int AS suspended,COUNT(*) FILTER(WHERE created_at>NOW()-INTERVAL '24 hours')::int AS new_today FROM duel_users`);
  const a=await pool.query("SELECT COUNT(*)::int AS claims FROM duel_ad_rewards WHERE created_at>NOW()-INTERVAL '24 hours'");
  res.json({...q.rows[0],claims:Number(a.rows[0].claims)});
 }catch(e){console.error('Admin overview failed',e);res.status(500).json({error:'Could not load overview.'})}
});
app.get('/admin/api/users',adminAuth,async(req,res)=>{
 try{
  const q=String(req.query.q||'').trim().slice(0,80),limit=Math.min(100,Math.max(1,Number(req.query.limit)||50));
  const result=await pool.query(`SELECT u.id,u.username,u.bankroll,u.wins,u.losses,u.draws,u.net,u.current_streak,u.best_streak,u.biggest_pot,u.most_cards_win,u.comeback_wins,u.is_suspended,u.suspension_reason,u.suspended_until,u.created_at,(SELECT COUNT(*) FROM duel_ad_rewards a WHERE a.user_id=u.id AND a.created_at>NOW()-INTERVAL '24 hours')::int AS rewards_used FROM duel_users u WHERE ($1='' OR u.username ILIKE '%'||$1||'%' OR u.id::text=$1) ORDER BY u.created_at DESC LIMIT $2`,[q,limit]);
  res.json({users:result.rows.map(u=>({...u,id:String(u.id),bankroll:Number(u.bankroll),wins:Number(u.wins),losses:Number(u.losses),draws:Number(u.draws),net:Number(u.net),current_streak:Number(u.current_streak||0),best_streak:Number(u.best_streak||0),biggest_pot:Number(u.biggest_pot||0),most_cards_win:Number(u.most_cards_win||0),comeback_wins:Number(u.comeback_wins||0),rewards_used:Number(u.rewards_used||0)}))});
 }catch(e){console.error('Admin users failed',e);res.status(500).json({error:'Could not load users.'})}
});
app.get('/admin/api/users/:id',adminAuth,async(req,res)=>{
 try{
  const q=await pool.query(`SELECT id,username,bankroll,wins,losses,draws,net,current_streak,best_streak,biggest_pot,most_cards_win,comeback_wins,is_suspended,suspension_reason,suspended_until,created_at FROM duel_users WHERE id=$1`,[req.params.id]);
  if(!q.rows.length)return res.status(404).json({error:'User not found.'});
  const a=await pool.query("SELECT COUNT(*)::int AS used FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[req.params.id]);
  res.json({user:{...q.rows[0],id:String(q.rows[0].id),rewards_used:Number(a.rows[0].used)}});
 }catch(e){console.error('Admin user detail failed',e);res.status(400).json({error:'Invalid user ID.'})}
});
app.patch('/admin/api/users/:id',adminAuth,async(req,res)=>{
 const id=req.params.id,body=req.body||{},allowed=['bankroll','wins','losses','draws','net','current_streak','best_streak','biggest_pot','most_cards_win','comeback_wins'];
 const updates=[],values=[id],changed={};
 for(const key of allowed)if(Object.prototype.hasOwnProperty.call(body,key)){
  const n=Number(body[key]);if(!Number.isSafeInteger(n)||n<0&&key!=='net'||Math.abs(n)>9000000000000)return res.status(400).json({error:'Invalid value for '+key+'.'});
  values.push(n);updates.push(key+'=,wss=new WebSocket.Server({server,path:'/duel/ws',maxPayload:8192});
const rooms=new Map(),queue=[],pendingDemoRewards=new Map();
const adminSessions=new Map(),adminLoginAttempts=new Map();
const {createShuffledShoe}=require('./shoe');
const hash=s=>crypto.createHmac('sha256',SESSION_SECRET).update(s).digest('hex');
const send=(ws,type,data={})=>{if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type,...data}))};
const safeName=s=>String(s||'').trim();
const total=cards=>{let n=0,a=0;for(const c of cards){n+=c.r==='A'?11:['J','Q','K'].includes(c.r)?10:Number(c.r);if(c.r==='A')a++}while(n>21&&a){n-=10;a--}return n};
const profile=u=>({id:String(u.id),username:u.username,bankroll:Number(u.bankroll),wins:Number(u.wins),losses:Number(u.losses),draws:Number(u.draws),net:Number(u.net),currentStreak:Number(u.current_streak||0),bestStreak:Number(u.best_streak||0),biggestPot:Number(u.biggest_pot||0),mostCardsWin:Number(u.most_cards_win||0),comebackWins:Number(u.comeback_wins||0),isSuspended:!!u.is_suspended});
function shuffled(){return createShuffledShoe(6)}
async function init(){
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE");
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS suspension_reason TEXT NOT NULL DEFAULT ''");
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ");
 await pool.query(`CREATE TABLE IF NOT EXISTS duel_admin_audit (id BIGSERIAL PRIMARY KEY, admin_action TEXT NOT NULL, target_user_id BIGINT, details JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
 const schema=await pool.query(`SELECT
  to_regclass('public.duel_users') AS users,
  to_regclass('public.duel_sessions') AS sessions,
  to_regclass('public.duel_ad_rewards') AS rewards`);
 const installed=schema.rows[0];
 if(!installed.users||!installed.sessions||!installed.rewards){
  throw new Error('Database schema is missing. Apply the ChickJack schema before starting the service.');
 }
 await pool.query('DELETE FROM duel_sessions WHERE expires_at<NOW()');
}
async function issueSession(id){const token=crypto.randomBytes(32).toString('hex');await pool.query("INSERT INTO duel_sessions VALUES($1,$2,NOW()+INTERVAL '30 days')",[hash(token),id]);return token}
async function getUser(token){if(typeof token!=='string'||token.length!==64)return null;const q=await pool.query(`SELECT u.* FROM duel_sessions s JOIN duel_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW() AND COALESCE(u.is_suspended,FALSE)=FALSE`,[hash(token)]);return q.rows[0]||null}
async function adsFor(uid){const q=await pool.query("SELECT COUNT(*) n FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[uid]);return{daily:5,left:Math.max(0,5-Number(q.rows[0].n)),chips:300}}
function sendProfile(ws){send(ws,'profile',{profile:profile(ws.user)})}
function publicRoom(r){
 return {code:r.code,phase:r.phase,pot:r.pot||0,currentUserId:r.turn,lastAction:r.lastAction||null,players:r.players.map(p=>({userId:p.uid,name:p.name,online:!!p.bot||!!p.ws,isBot:!!p.bot,cards:p.cards,total:total(p.cards),held:p.held})),result:r.result||null,lastEmote:r.lastEmote||null};
}
function broadcast(r){for(const p of r.players)send(p.ws,'room',{room:publicRoom(r)});for(const ws of (r.watchers||[]))send(ws,'room',{room:publicRoom(r),spectating:true})}
function code(){return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0,5)}
function draw(r){if(!r.deck.length)r.deck=shuffled();return r.deck.pop()}
function removeQueue(uid){for(let i=queue.length-1;i>=0;i--)if(queue[i].uid===uid){const [entry]=queue.splice(i,1);if(entry.timer)clearTimeout(entry.timer)}}
async function startMatch(r,a,b){
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const reserved=[];
  for(const p of [a,b]){
   if(p.bot){reserved.push(null);continue;}
   const q=await db.query('UPDATE duel_users SET bankroll=bankroll-150 WHERE id=$1 AND bankroll>=150 RETURNING id,username,bankroll,wins,losses,draws,net',[p.uid]);
   if(!q.rows.length)throw Error(p.name+' needs at least 150 chips for the entry and opening cards.');
   reserved.push(q.rows[0]);
  }
  await db.query('COMMIT');
  for(let i=0;i<2;i++){const p=[a,b][i];if(p.bot)continue;p.ws.user=reserved[i];send(p.ws,'profile',{profile:profile(reserved[i])});p.ws.roomCode=r.code}
  if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}r.actionBusy=false;r.deck=shuffled();a.cards=[draw(r)];b.cards=[draw(r)];a.held=false;b.held=false;a.contributed=150;b.contributed=150;a.wasBehind=false;b.wasBehind=false;r.pot=300;r.phase='play';r.lastAction={text:'Opening cards dealt',at:Date.now()};
  const at=total(a.cards),bt=total(b.cards);
  r.turn=at===21||bt===21?null:r.players[crypto.randomInt(2)].uid;
  broadcast(r);
  if(at===21||bt===21)await settle(r,at===21&&bt===21?null:at===21?a.uid:b.uid,at===21&&bt===21?'Both opened on 21.':'Natural 21 on the opening deal.');
  else scheduleBotTurn(r);
  return true;
 }catch(e){
  try{await db.query('ROLLBACK')}catch{}
  send(a.ws,'error',{message:e.message||'Unable to start match.'});
  send(b.ws,'error',{message:e.message||'Unable to start match.'});
  return false;
 }finally{db.release()}
}
async function newRoom(a,b){
 let c;do{c=code()}while(rooms.has(c));
 const r={code:c,players:[a,b],watchers:[],deck:[],turn:null,phase:'waiting',result:null,created:Date.now()};
 rooms.set(c,r);
 if(!(await startMatch(r,a,b)))rooms.delete(c);
}
function scheduleBotTurn(r){
 if(r.phase!=='play'||!r.players.some(p=>p.bot)||!r.players.some(p=>p.uid===r.turn&&p.bot))return;
 if(r.botTimer)clearTimeout(r.botTimer);
 r.botTimer=setTimeout(async()=>{
  r.botTimer=null;
  if(r.phase!=='play'||r.actionBusy)return;
  const bot=r.players.find(p=>p.bot),human=r.players.find(p=>!p.bot);
  if(!bot||r.turn!==bot.uid)return;
  r.actionBusy=true;
  try{
   const botTotal=total(bot.cards),humanTotal=total(human.cards);
   // Simple 21 duel: follow the conventional hit-under-17 / stand-on-17 rule.
   // If the human has already held, keep drawing only while behind.
   const shouldDraw=botTotal<17||(human.held&&botTotal<humanTotal&&botTotal<21);
   if(shouldDraw){
    bot.contributed=(bot.contributed||150)+100;r.pot=(r.pot||0)+100;
    bot.cards.push(draw(r));
    const t=total(bot.cards);
    if(t>21)await settle(r,human.uid,'Dealer AI busts at '+t+'.');
    else if(t===21){bot.held=true;await next(r,bot.uid)}
    else await next(r,bot.uid);
   }else{
    bot.held=true;
    await next(r,bot.uid);
   }
  }catch(e){console.error('Bot turn failed',e)}
  finally{r.actionBusy=false}
 },850);
}
function findRoom(ws){const r=ws.roomCode?rooms.get(ws.roomCode):null;return r&&r.players.some(p=>p.uid===String(ws.user.id))?r:null}
function attachRoom(ws){const r=[...rooms.values()].find(x=>x.players.some(p=>p.uid===String(ws.user.id)));if(!r)return;const p=r.players.find(x=>x.uid===String(ws.user.id));if(p.ws&&p.ws!==ws)p.ws.roomCode=null;p.ws=ws;p.name=ws.user.username;ws.roomCode=r.code;broadcast(r)}
async function settle(r,winner,reason){
 if(r.phase==='settled'||r.settling)return;
 r.settling=true;r.phase='settling';
 const byUid=new Map(r.players.map(p=>[p.uid,p]));
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  for(const p of r.players){
   if(p.bot)continue;
   const won=p.uid===winner,drawn=!winner;
   const payout=drawn?(p.contributed||0):won?(r.pot||0):0;
   const netDelta=drawn?0:payout-(p.contributed||0);
   const cardsPlayed=p.cards.length;
   await db.query(`UPDATE duel_users SET bankroll=bankroll+$1,wins=wins+$2,losses=losses+$3,draws=draws+$4,net=net+$5,current_streak=CASE WHEN $2=1 THEN current_streak+1 WHEN $3=1 THEN 0 ELSE current_streak END,best_streak=GREATEST(best_streak,CASE WHEN $2=1 THEN current_streak+1 ELSE current_streak END),biggest_pot=GREATEST(biggest_pot,$7),most_cards_win=GREATEST(most_cards_win,CASE WHEN $2=1 THEN $8 ELSE 0 END),comeback_wins=comeback_wins+CASE WHEN $2=1 AND $9 THEN 1 ELSE 0 END WHERE id=$6`,[payout,won?1:0,(!won&&!drawn)?1:0,drawn?1:0,netDelta,p.uid,won?(r.pot||0):0,Math.max(0,cardsPlayed-1),!!p.wasBehind]);
  }
  const humanIds=r.players.filter(p=>!p.bot).map(p=>p.uid);
  const q=humanIds.length?await db.query('SELECT id,username,bankroll,wins,losses,draws,net FROM duel_users WHERE id=ANY($1::bigint[])',[humanIds]):{rows:[]};
  await db.query('COMMIT');
  for(const row of q.rows){const p=byUid.get(String(row.id));if(p.ws){p.ws.user=row;send(p.ws,'profile',{profile:profile(row)})}}
  r.result={winnerId:winner,reason,deltaByUid:Object.fromEntries(r.players.map(p=>[p.uid,winner?(p.uid===winner?Number(r.pot||0)-Number(p.contributed||150):-Number(p.contributed||150)):0]))};
  r.phase='settled';r.settling=false;broadcast(r);
  const rows=await leaderboard();
  for(const p of r.players)if(p.ws)send(p.ws,'leaderboard',{rows});
 }catch(e){
  try{await db.query('ROLLBACK')}catch{}
  r.phase='play';r.settling=false;
  for(const p of r.players)send(p.ws,'error',{message:'Could not settle match. Please retry.'});
  throw e;
 }finally{db.release()}
}
async function leaderboard(){const q=await pool.query('SELECT username,bankroll,wins,losses,draws,net FROM duel_users ORDER BY bankroll DESC,net DESC LIMIT 20');return q.rows.map(x=>({...x,bankroll:Number(x.bankroll),wins:Number(x.wins),losses:Number(x.losses),draws:Number(x.draws),net:Number(x.net)}))}
async function next(r,uid){if(r.phase!=='play')return;if(r.players.every(x=>x.held)){const a=total(r.players[0].cards),b=total(r.players[1].cards);await settle(r,a===b?null:a>b?r.players[0].uid:r.players[1].uid,a===b?'Both held on '+a+'.':'Closest to 21 wins.');return}const other=r.players.find(x=>x.uid!==uid);r.turn=other.held?uid:other.uid;broadcast(r);scheduleBotTurn(r)}
async function action(ws,msg){
 const r=findRoom(ws);
 // Reactions are cosmetic and remain available while the table is waiting,
 // playing, or showing its result. They must never block the Leave action.
 if(msg.action==='emote'){
  if(!r)return;
  const p=r.players.find(x=>x.uid===String(ws.user.id));
  if(!p)return;
  const allowed=['😂','😬','😎','😭','🔥','👏','🤯','🫣','💀','🧠'];
  const quick=['Bluff','Nervous','Confident','Nice try','Your move','Feeling lucky?','I wouldn’t.'];
  if(!allowed.includes(msg.emoji)&&!quick.includes(msg.message))return;
  const now=Date.now();
  if(p.lastEmoteAt&&now-p.lastEmoteAt<3000)return;
  p.lastEmoteAt=now;r.lastEmote={userId:p.uid,emoji:allowed.includes(msg.emoji)?msg.emoji:'💬',message:quick.includes(msg.message)?msg.message:null,id:typeof msg.clientId==='string'&&/^[a-z0-9]{8,40}$/i.test(msg.clientId)?msg.clientId:crypto.randomBytes(5).toString('hex'),at:now};for(const player of r.players)send(player.ws,'emote',{emote:r.lastEmote});for(const watcher of (r.watchers||[]))send(watcher,'emote',{emote:r.lastEmote});return;
 }
 if(!r||r.phase!=='play')throw Error('No active duel.');
 const p=r.players.find(x=>x.uid===String(ws.user.id));
 // A player can send multiple WebSocket frames before the first async action
 // advances the turn. Serialize gameplay actions per room to prevent extra draws.
 if(r.actionBusy)throw Error('Your previous move is still being processed.');
 if(r.turn!==p.uid)throw Error('It is not your turn.');
 r.actionBusy=true;
 try{
  if(msg.action==='draw'){
   if(p.held)throw Error('You have already held.');
   if(!p.bot){const debit=await pool.query('UPDATE duel_users SET bankroll=bankroll-100 WHERE id=$1 AND bankroll>=100 RETURNING id,username,bankroll,wins,losses,draws,net',[p.uid]);if(!debit.rows.length)throw Error('You need 100 chips to draw. Hold instead.');p.ws.user=debit.rows[0];send(p.ws,'profile',{profile:profile(debit.rows[0])});}
   p.contributed=(p.contributed||0)+100;r.pot=(r.pot||0)+100;
   p.cards.push(draw(r));const t=total(p.cards);r.lastAction={userId:p.uid,text:p.name+' drew a card',at:Date.now()};
   const otherNow=r.players.find(x=>x.uid!==p.uid);if(total(otherNow.cards)>total(p.cards))p.wasBehind=true;else if(total(p.cards)>total(otherNow.cards))otherNow.wasBehind=true;
   if(t>21){await settle(r,r.players.find(x=>x.uid!==p.uid).uid,p.name+' busts at '+t+'.');return}
   if(t===21)p.held=true;
   await next(r,p.uid);
  }else if(msg.action==='hold'){
   if(p.held)throw Error('You have already held.');
   p.held=true;r.lastAction={userId:p.uid,text:p.name+' held',at:Date.now()};await next(r,p.uid);
  }else throw Error('Unknown action');
 }finally{
  r.actionBusy=false;
  if(r.pendingLeaveWs){
   const pending=r.pendingLeaveWs;
   r.pendingLeaveWs=null;
   await leave(pending);
  }
 }
}
async function leave(ws){
 const r=findRoom(ws);
 if(!r){ws.roomCode=null;send(ws,'left');return;}
 // If a draw/hold is currently being committed, defer the leave until that
 // action finishes so settlement and table cleanup cannot race each other.
 if(r.actionBusy){
  r.pendingLeaveWs=ws;
  send(ws,'leaving',{message:'Leaving table…'});
  return;
 }
 if(r.leaving)return;
 r.leaving=true;
 const p=r.players.find(x=>x.uid===String(ws.user.id));
 if(!p){ws.roomCode=null;send(ws,'left');return;}
 try{
  if(r.phase==='play')await settle(r,r.players.find(x=>x.uid!==p.uid).uid,p.name+' left the duel.');
  if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}
  rooms.delete(r.code);
  for(const player of r.players){
   if(player.ws){player.ws.roomCode=null;send(player.ws,'left',{reason:player.uid===p.uid?'You left the table.':p.name+' left the table.'});}
  }
  ws.roomCode=null;
 }catch(e){
  r.leaving=false;
  throw e;
 }
}
async function handle(ws,m){
 if(!m||typeof m.type!=='string')return;
 if(m.type==='register'||m.type==='login'){
  const username=safeName(m.username),password=String(m.password||'');
  if(!/^[A-Za-z0-9_]{3,18}$/.test(username)||password.length<8||password.length>128)return send(ws,'error',{message:'Use a 3–18 character username and password of at least 8 characters.'});
  if(m.type==='register'&&m.adult!==true)return send(ws,'error',{message:'Confirm that you are 18 or older.'});
  if(m.type==='register'&&m.termsAccepted!==true)return send(ws,'error',{message:'Please accept the Terms of Use and review the Privacy Notice.'});
  let u;if(m.type==='register'){try{const ph=await bcrypt.hash(password,12);const q=await pool.query('INSERT INTO duel_users(username,password_hash) VALUES($1,$2) RETURNING *',[username,ph]);u=q.rows[0]}catch(e){if(e.code==='23505')return send(ws,'error',{message:'That username is already taken.'});throw e}}
  else{const q=await pool.query('SELECT * FROM duel_users WHERE lower(username)=lower($1)',[username]);u=q.rows[0];if(!u||!(await bcrypt.compare(password,u.password_hash)))return send(ws,'error',{message:'Incorrect username or password.'});if(u.is_suspended)return send(ws,'error',{message:'This account is suspended.'})}
  const t=await issueSession(u.id);ws.user=u;send(ws,'authenticated',{token:t,profile:profile(u),ads:await adsFor(u.id)});return;
 }
 if(m.type==='auth'){const u=await getUser(m.token);if(!u)return send(ws,'error',{message:'Session expired or account suspended. Please sign in again.'});ws.user=u;send(ws,'authenticated',{profile:profile(u),ads:await adsFor(u.id)});attachRoom(ws);return}
 if(m.type==='leaderboard'){send(ws,'leaderboard',{rows:await leaderboard()});return}
 if(m.type==='spectate'){const code=String(m.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r||r.players.length!==2)return send(ws,'error',{message:'Live table not found.'});if(r.players.some(p=>p.uid===uid))return send(ws,'error',{message:'You are already playing at this table.'});r.watchers=r.watchers||[];if(!r.watchers.includes(ws))r.watchers.push(ws);ws.spectating=code;send(ws,'room',{room:publicRoom(r),spectating:true});return}
 if(!ws.user)return send(ws,'error',{message:'Sign in first.'});
 const uid=String(ws.user.id);
 if(m.type==='profile'){const q=await pool.query('SELECT * FROM duel_users WHERE id=$1',[uid]);if(q.rows[0]){ws.user=q.rows[0];sendProfile(ws)}return}
 if(m.type==='ads'){send(ws,'ads',await adsFor(uid));return}
 if(m.type==='reward'){
  if(pendingDemoRewards.has(uid))return send(ws,'reward_error',{message:'Your reward is already processing.'});
  try{
   const current=await adsFor(uid);
   if(current.left<=0)return send(ws,'reward_error',{message:'You have used all five daily rewards.'});
   const reward={ws,timer:null};pendingDemoRewards.set(uid,reward);
   send(ws,'demo_ad_started',{duration:5,chips:300});
   reward.timer=setTimeout(async()=>{
    if(pendingDemoRewards.get(uid)!==reward)return;
    let db;
    try{
     db=await pool.connect();
     await db.query('BEGIN');
     const count=await db.query("SELECT COUNT(*)::int AS n FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[uid]);
     if(Number(count.rows[0].n)>=5){await db.query('ROLLBACK');send(ws,'reward_error',{message:'You have used all five daily rewards.'});return;}
     const updated=await db.query('UPDATE duel_users SET bankroll=bankroll+300 WHERE id=$1 RETURNING *',[uid]);
     if(!updated.rows.length)throw Error('Player account not found.');
     const tid='demo-'+crypto.randomBytes(18).toString('hex');
     await db.query('INSERT INTO duel_ad_rewards(tid,user_id) VALUES($1,$2)',[tid,uid]);
     await db.query('COMMIT');
     if(ws.readyState===WebSocket.OPEN){ws.user=updated.rows[0];send(ws,'profile',{profile:profile(updated.rows[0])});send(ws,'demo_ad_complete',{chips:300});send(ws,'ads',await adsFor(uid));}
    }catch(e){
     if(db){try{await db.query('ROLLBACK')}catch{}}
     console.error('Demo reward failed',e);
     send(ws,'reward_error',{message:'The demo reward could not be credited. Please try again.'});
    }finally{
     if(db)db.release();
     if(pendingDemoRewards.get(uid)===reward)pendingDemoRewards.delete(uid);
    }
   },5000);
  }catch(e){pendingDemoRewards.delete(uid);console.error('Could not start demo reward',e);send(ws,'reward_error',{message:'The demo reward could not start. Please try again.'});}
  return;
 }
 if(m.type==='create'){
  if([...rooms.values()].some(r=>r.players.some(p=>p.uid===uid)))return send(ws,'error',{message:'Leave your current room first.'});
  const p={uid,name:ws.user.username,ws,cards:[],held:false};let c;do{c=code()}while(rooms.has(c));const r={code:c,players:[p],deck:shuffled(),phase:'waiting',turn:null};rooms.set(c,r);ws.roomCode=c;broadcast(r);return
 }
 if(m.type==='join'){
  if([...rooms.values()].some(x=>x.players.some(p=>p.uid===uid)))return send(ws,'error',{message:'Leave your current room first.'});const code=String(m.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r||r.players.length!==1||r.phase!=='waiting')return send(ws,'error',{message:'Room not found or already full.'});
  if(r.players.some(p=>p.uid===uid))return send(ws,'error',{message:'You created this room.'});
  const p={uid,name:ws.user.username,ws,cards:[],held:false};r.players.push(p);
  if(!(await startMatch(r,r.players[0],p))){r.players.pop();ws.roomCode=null;broadcast(r)}
  return
 }
 if(m.type==='quickmatch'){
  if(findRoom(ws))return send(ws,'error',{message:'Leave your current room first.'});
  if(Number(ws.user.bankroll)<150)return send(ws,'error',{message:'You need at least 150 chips for the entry and opening cards.'});
  const old=queue.findIndex(x=>x.uid===uid);if(old>=0)return send(ws,'error',{message:'Already searching.'});
  const opponent=queue.find(x=>x.ws.readyState===WebSocket.OPEN&&String(x.uid)!==uid);
  if(opponent){removeQueue(opponent.uid);const p={uid,name:ws.user.username,ws,cards:[],held:false};await newRoom(opponent,p)}
  else{const entry={uid,name:ws.user.username,ws,cards:[],held:false};queue.push(entry);send(ws,'error',{message:'Searching for an opponent… AI opponent will join if nobody is available.'});entry.timer=setTimeout(async()=>{if(!queue.includes(entry))return;removeQueue(uid);if(ws.readyState!==WebSocket.OPEN||findRoom(ws))return;const bot={uid:'bot-'+crypto.randomBytes(8).toString('hex'),name:'Dealer AI',ws:null,bot:true,cards:[],held:false};await newRoom(entry,bot)},1200)}return
 }
 if(m.type==='action'){await action(ws,m);return}
 if(m.type==='leave'){if(ws.spectating){const watched=rooms.get(ws.spectating);if(watched?.watchers)watched.watchers=watched.watchers.filter(x=>x!==ws);ws.spectating=null;send(ws,'left');return}await leave(ws);ws.roomCode=null;return}
 if(m.type==='rematch'){const r=findRoom(ws);if(!r||r.phase!=='settled')return send(ws,'error',{message:'No finished duel to rematch.'});if(r.players.length!==2||r.players.some(p=>!p.bot&&(!p.ws||p.ws.readyState!==WebSocket.OPEN)))return send(ws,'error',{message:'Both players must still be connected.'});if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}r.result=null;r.phase='waiting';const ok=await startMatch(r,r.players[0],r.players[1]);if(!ok)r.phase='settled';return}
}
wss.on('connection',ws=>{ws.on('message',raw=>{let m;try{m=JSON.parse(raw.toString())}catch{return}handle(ws,m).catch(e=>{console.error(e);send(ws,'error',{message:'Server error. Please try again.'})})});ws.on('close',()=>{if(ws.spectating){const watched=rooms.get(ws.spectating);if(watched?.watchers)watched.watchers=watched.watchers.filter(x=>x!==ws);ws.spectating=null}if(!ws.user)return;removeQueue(String(ws.user.id));const r=findRoom(ws);if(r&&r.phase==='play'){const p=r.players.find(x=>x.uid===String(ws.user.id));if(p&&p.ws===ws)p.ws=null;}else if(r){r.players=r.players.filter(p=>p.uid!==String(ws.user.id));if(!r.players.length)rooms.delete(r.code);else broadcast(r)}})});
init().then(()=>server.listen(PORT,()=>console.log('ChickJack Duel listening on '+PORT))).catch(e=>{console.error('Database initialization failed',e);process.exit(1)});
+values.length);changed[key]=n;
 }
 if(Object.prototype.hasOwnProperty.call(body,'is_suspended')){
  if(typeof body.is_suspended!=='boolean')return res.status(400).json({error:'Invalid suspension value.'});
  values.push(body.is_suspended);updates.push('is_suspended=,wss=new WebSocket.Server({server,path:'/duel/ws',maxPayload:8192});
const rooms=new Map(),queue=[],pendingDemoRewards=new Map();
const adminSessions=new Map(),adminLoginAttempts=new Map();
const {createShuffledShoe}=require('./shoe');
const hash=s=>crypto.createHmac('sha256',SESSION_SECRET).update(s).digest('hex');
const send=(ws,type,data={})=>{if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type,...data}))};
const safeName=s=>String(s||'').trim();
const total=cards=>{let n=0,a=0;for(const c of cards){n+=c.r==='A'?11:['J','Q','K'].includes(c.r)?10:Number(c.r);if(c.r==='A')a++}while(n>21&&a){n-=10;a--}return n};
const profile=u=>({id:String(u.id),username:u.username,bankroll:Number(u.bankroll),wins:Number(u.wins),losses:Number(u.losses),draws:Number(u.draws),net:Number(u.net),currentStreak:Number(u.current_streak||0),bestStreak:Number(u.best_streak||0),biggestPot:Number(u.biggest_pot||0),mostCardsWin:Number(u.most_cards_win||0),comebackWins:Number(u.comeback_wins||0),isSuspended:!!u.is_suspended});
function shuffled(){return createShuffledShoe(6)}
async function init(){
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE");
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS suspension_reason TEXT NOT NULL DEFAULT ''");
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ");
 await pool.query(`CREATE TABLE IF NOT EXISTS duel_admin_audit (id BIGSERIAL PRIMARY KEY, admin_action TEXT NOT NULL, target_user_id BIGINT, details JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
 const schema=await pool.query(`SELECT
  to_regclass('public.duel_users') AS users,
  to_regclass('public.duel_sessions') AS sessions,
  to_regclass('public.duel_ad_rewards') AS rewards`);
 const installed=schema.rows[0];
 if(!installed.users||!installed.sessions||!installed.rewards){
  throw new Error('Database schema is missing. Apply the ChickJack schema before starting the service.');
 }
 await pool.query('DELETE FROM duel_sessions WHERE expires_at<NOW()');
}
async function issueSession(id){const token=crypto.randomBytes(32).toString('hex');await pool.query("INSERT INTO duel_sessions VALUES($1,$2,NOW()+INTERVAL '30 days')",[hash(token),id]);return token}
async function getUser(token){if(typeof token!=='string'||token.length!==64)return null;const q=await pool.query(`SELECT u.* FROM duel_sessions s JOIN duel_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW() AND COALESCE(u.is_suspended,FALSE)=FALSE`,[hash(token)]);return q.rows[0]||null}
async function adsFor(uid){const q=await pool.query("SELECT COUNT(*) n FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[uid]);return{daily:5,left:Math.max(0,5-Number(q.rows[0].n)),chips:300}}
function sendProfile(ws){send(ws,'profile',{profile:profile(ws.user)})}
function publicRoom(r){
 return {code:r.code,phase:r.phase,pot:r.pot||0,currentUserId:r.turn,lastAction:r.lastAction||null,players:r.players.map(p=>({userId:p.uid,name:p.name,online:!!p.bot||!!p.ws,isBot:!!p.bot,cards:p.cards,total:total(p.cards),held:p.held})),result:r.result||null,lastEmote:r.lastEmote||null};
}
function broadcast(r){for(const p of r.players)send(p.ws,'room',{room:publicRoom(r)});for(const ws of (r.watchers||[]))send(ws,'room',{room:publicRoom(r),spectating:true})}
function code(){return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0,5)}
function draw(r){if(!r.deck.length)r.deck=shuffled();return r.deck.pop()}
function removeQueue(uid){for(let i=queue.length-1;i>=0;i--)if(queue[i].uid===uid){const [entry]=queue.splice(i,1);if(entry.timer)clearTimeout(entry.timer)}}
async function startMatch(r,a,b){
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const reserved=[];
  for(const p of [a,b]){
   if(p.bot){reserved.push(null);continue;}
   const q=await db.query('UPDATE duel_users SET bankroll=bankroll-150 WHERE id=$1 AND bankroll>=150 RETURNING id,username,bankroll,wins,losses,draws,net',[p.uid]);
   if(!q.rows.length)throw Error(p.name+' needs at least 150 chips for the entry and opening cards.');
   reserved.push(q.rows[0]);
  }
  await db.query('COMMIT');
  for(let i=0;i<2;i++){const p=[a,b][i];if(p.bot)continue;p.ws.user=reserved[i];send(p.ws,'profile',{profile:profile(reserved[i])});p.ws.roomCode=r.code}
  if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}r.actionBusy=false;r.deck=shuffled();a.cards=[draw(r)];b.cards=[draw(r)];a.held=false;b.held=false;a.contributed=150;b.contributed=150;a.wasBehind=false;b.wasBehind=false;r.pot=300;r.phase='play';r.lastAction={text:'Opening cards dealt',at:Date.now()};
  const at=total(a.cards),bt=total(b.cards);
  r.turn=at===21||bt===21?null:r.players[crypto.randomInt(2)].uid;
  broadcast(r);
  if(at===21||bt===21)await settle(r,at===21&&bt===21?null:at===21?a.uid:b.uid,at===21&&bt===21?'Both opened on 21.':'Natural 21 on the opening deal.');
  else scheduleBotTurn(r);
  return true;
 }catch(e){
  try{await db.query('ROLLBACK')}catch{}
  send(a.ws,'error',{message:e.message||'Unable to start match.'});
  send(b.ws,'error',{message:e.message||'Unable to start match.'});
  return false;
 }finally{db.release()}
}
async function newRoom(a,b){
 let c;do{c=code()}while(rooms.has(c));
 const r={code:c,players:[a,b],watchers:[],deck:[],turn:null,phase:'waiting',result:null,created:Date.now()};
 rooms.set(c,r);
 if(!(await startMatch(r,a,b)))rooms.delete(c);
}
function scheduleBotTurn(r){
 if(r.phase!=='play'||!r.players.some(p=>p.bot)||!r.players.some(p=>p.uid===r.turn&&p.bot))return;
 if(r.botTimer)clearTimeout(r.botTimer);
 r.botTimer=setTimeout(async()=>{
  r.botTimer=null;
  if(r.phase!=='play'||r.actionBusy)return;
  const bot=r.players.find(p=>p.bot),human=r.players.find(p=>!p.bot);
  if(!bot||r.turn!==bot.uid)return;
  r.actionBusy=true;
  try{
   const botTotal=total(bot.cards),humanTotal=total(human.cards);
   // Simple 21 duel: follow the conventional hit-under-17 / stand-on-17 rule.
   // If the human has already held, keep drawing only while behind.
   const shouldDraw=botTotal<17||(human.held&&botTotal<humanTotal&&botTotal<21);
   if(shouldDraw){
    bot.contributed=(bot.contributed||150)+100;r.pot=(r.pot||0)+100;
    bot.cards.push(draw(r));
    const t=total(bot.cards);
    if(t>21)await settle(r,human.uid,'Dealer AI busts at '+t+'.');
    else if(t===21){bot.held=true;await next(r,bot.uid)}
    else await next(r,bot.uid);
   }else{
    bot.held=true;
    await next(r,bot.uid);
   }
  }catch(e){console.error('Bot turn failed',e)}
  finally{r.actionBusy=false}
 },850);
}
function findRoom(ws){const r=ws.roomCode?rooms.get(ws.roomCode):null;return r&&r.players.some(p=>p.uid===String(ws.user.id))?r:null}
function attachRoom(ws){const r=[...rooms.values()].find(x=>x.players.some(p=>p.uid===String(ws.user.id)));if(!r)return;const p=r.players.find(x=>x.uid===String(ws.user.id));if(p.ws&&p.ws!==ws)p.ws.roomCode=null;p.ws=ws;p.name=ws.user.username;ws.roomCode=r.code;broadcast(r)}
async function settle(r,winner,reason){
 if(r.phase==='settled'||r.settling)return;
 r.settling=true;r.phase='settling';
 const byUid=new Map(r.players.map(p=>[p.uid,p]));
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  for(const p of r.players){
   if(p.bot)continue;
   const won=p.uid===winner,drawn=!winner;
   const payout=drawn?(p.contributed||0):won?(r.pot||0):0;
   const netDelta=drawn?0:payout-(p.contributed||0);
   const cardsPlayed=p.cards.length;
   await db.query(`UPDATE duel_users SET bankroll=bankroll+$1,wins=wins+$2,losses=losses+$3,draws=draws+$4,net=net+$5,current_streak=CASE WHEN $2=1 THEN current_streak+1 WHEN $3=1 THEN 0 ELSE current_streak END,best_streak=GREATEST(best_streak,CASE WHEN $2=1 THEN current_streak+1 ELSE current_streak END),biggest_pot=GREATEST(biggest_pot,$7),most_cards_win=GREATEST(most_cards_win,CASE WHEN $2=1 THEN $8 ELSE 0 END),comeback_wins=comeback_wins+CASE WHEN $2=1 AND $9 THEN 1 ELSE 0 END WHERE id=$6`,[payout,won?1:0,(!won&&!drawn)?1:0,drawn?1:0,netDelta,p.uid,won?(r.pot||0):0,Math.max(0,cardsPlayed-1),!!p.wasBehind]);
  }
  const humanIds=r.players.filter(p=>!p.bot).map(p=>p.uid);
  const q=humanIds.length?await db.query('SELECT id,username,bankroll,wins,losses,draws,net FROM duel_users WHERE id=ANY($1::bigint[])',[humanIds]):{rows:[]};
  await db.query('COMMIT');
  for(const row of q.rows){const p=byUid.get(String(row.id));if(p.ws){p.ws.user=row;send(p.ws,'profile',{profile:profile(row)})}}
  r.result={winnerId:winner,reason,deltaByUid:Object.fromEntries(r.players.map(p=>[p.uid,winner?(p.uid===winner?Number(r.pot||0)-Number(p.contributed||150):-Number(p.contributed||150)):0]))};
  r.phase='settled';r.settling=false;broadcast(r);
  const rows=await leaderboard();
  for(const p of r.players)if(p.ws)send(p.ws,'leaderboard',{rows});
 }catch(e){
  try{await db.query('ROLLBACK')}catch{}
  r.phase='play';r.settling=false;
  for(const p of r.players)send(p.ws,'error',{message:'Could not settle match. Please retry.'});
  throw e;
 }finally{db.release()}
}
async function leaderboard(){const q=await pool.query('SELECT username,bankroll,wins,losses,draws,net FROM duel_users ORDER BY bankroll DESC,net DESC LIMIT 20');return q.rows.map(x=>({...x,bankroll:Number(x.bankroll),wins:Number(x.wins),losses:Number(x.losses),draws:Number(x.draws),net:Number(x.net)}))}
async function next(r,uid){if(r.phase!=='play')return;if(r.players.every(x=>x.held)){const a=total(r.players[0].cards),b=total(r.players[1].cards);await settle(r,a===b?null:a>b?r.players[0].uid:r.players[1].uid,a===b?'Both held on '+a+'.':'Closest to 21 wins.');return}const other=r.players.find(x=>x.uid!==uid);r.turn=other.held?uid:other.uid;broadcast(r);scheduleBotTurn(r)}
async function action(ws,msg){
 const r=findRoom(ws);
 // Reactions are cosmetic and remain available while the table is waiting,
 // playing, or showing its result. They must never block the Leave action.
 if(msg.action==='emote'){
  if(!r)return;
  const p=r.players.find(x=>x.uid===String(ws.user.id));
  if(!p)return;
  const allowed=['😂','😬','😎','😭','🔥','👏','🤯','🫣','💀','🧠'];
  const quick=['Bluff','Nervous','Confident','Nice try','Your move','Feeling lucky?','I wouldn’t.'];
  if(!allowed.includes(msg.emoji)&&!quick.includes(msg.message))return;
  const now=Date.now();
  if(p.lastEmoteAt&&now-p.lastEmoteAt<3000)return;
  p.lastEmoteAt=now;r.lastEmote={userId:p.uid,emoji:allowed.includes(msg.emoji)?msg.emoji:'💬',message:quick.includes(msg.message)?msg.message:null,id:typeof msg.clientId==='string'&&/^[a-z0-9]{8,40}$/i.test(msg.clientId)?msg.clientId:crypto.randomBytes(5).toString('hex'),at:now};for(const player of r.players)send(player.ws,'emote',{emote:r.lastEmote});for(const watcher of (r.watchers||[]))send(watcher,'emote',{emote:r.lastEmote});return;
 }
 if(!r||r.phase!=='play')throw Error('No active duel.');
 const p=r.players.find(x=>x.uid===String(ws.user.id));
 // A player can send multiple WebSocket frames before the first async action
 // advances the turn. Serialize gameplay actions per room to prevent extra draws.
 if(r.actionBusy)throw Error('Your previous move is still being processed.');
 if(r.turn!==p.uid)throw Error('It is not your turn.');
 r.actionBusy=true;
 try{
  if(msg.action==='draw'){
   if(p.held)throw Error('You have already held.');
   if(!p.bot){const debit=await pool.query('UPDATE duel_users SET bankroll=bankroll-100 WHERE id=$1 AND bankroll>=100 RETURNING id,username,bankroll,wins,losses,draws,net',[p.uid]);if(!debit.rows.length)throw Error('You need 100 chips to draw. Hold instead.');p.ws.user=debit.rows[0];send(p.ws,'profile',{profile:profile(debit.rows[0])});}
   p.contributed=(p.contributed||0)+100;r.pot=(r.pot||0)+100;
   p.cards.push(draw(r));const t=total(p.cards);r.lastAction={userId:p.uid,text:p.name+' drew a card',at:Date.now()};
   const otherNow=r.players.find(x=>x.uid!==p.uid);if(total(otherNow.cards)>total(p.cards))p.wasBehind=true;else if(total(p.cards)>total(otherNow.cards))otherNow.wasBehind=true;
   if(t>21){await settle(r,r.players.find(x=>x.uid!==p.uid).uid,p.name+' busts at '+t+'.');return}
   if(t===21)p.held=true;
   await next(r,p.uid);
  }else if(msg.action==='hold'){
   if(p.held)throw Error('You have already held.');
   p.held=true;r.lastAction={userId:p.uid,text:p.name+' held',at:Date.now()};await next(r,p.uid);
  }else throw Error('Unknown action');
 }finally{
  r.actionBusy=false;
  if(r.pendingLeaveWs){
   const pending=r.pendingLeaveWs;
   r.pendingLeaveWs=null;
   await leave(pending);
  }
 }
}
async function leave(ws){
 const r=findRoom(ws);
 if(!r){ws.roomCode=null;send(ws,'left');return;}
 // If a draw/hold is currently being committed, defer the leave until that
 // action finishes so settlement and table cleanup cannot race each other.
 if(r.actionBusy){
  r.pendingLeaveWs=ws;
  send(ws,'leaving',{message:'Leaving table…'});
  return;
 }
 if(r.leaving)return;
 r.leaving=true;
 const p=r.players.find(x=>x.uid===String(ws.user.id));
 if(!p){ws.roomCode=null;send(ws,'left');return;}
 try{
  if(r.phase==='play')await settle(r,r.players.find(x=>x.uid!==p.uid).uid,p.name+' left the duel.');
  if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}
  rooms.delete(r.code);
  for(const player of r.players){
   if(player.ws){player.ws.roomCode=null;send(player.ws,'left',{reason:player.uid===p.uid?'You left the table.':p.name+' left the table.'});}
  }
  ws.roomCode=null;
 }catch(e){
  r.leaving=false;
  throw e;
 }
}
async function handle(ws,m){
 if(!m||typeof m.type!=='string')return;
 if(m.type==='register'||m.type==='login'){
  const username=safeName(m.username),password=String(m.password||'');
  if(!/^[A-Za-z0-9_]{3,18}$/.test(username)||password.length<8||password.length>128)return send(ws,'error',{message:'Use a 3–18 character username and password of at least 8 characters.'});
  if(m.type==='register'&&m.adult!==true)return send(ws,'error',{message:'Confirm that you are 18 or older.'});
  if(m.type==='register'&&m.termsAccepted!==true)return send(ws,'error',{message:'Please accept the Terms of Use and review the Privacy Notice.'});
  let u;if(m.type==='register'){try{const ph=await bcrypt.hash(password,12);const q=await pool.query('INSERT INTO duel_users(username,password_hash) VALUES($1,$2) RETURNING *',[username,ph]);u=q.rows[0]}catch(e){if(e.code==='23505')return send(ws,'error',{message:'That username is already taken.'});throw e}}
  else{const q=await pool.query('SELECT * FROM duel_users WHERE lower(username)=lower($1)',[username]);u=q.rows[0];if(!u||!(await bcrypt.compare(password,u.password_hash)))return send(ws,'error',{message:'Incorrect username or password.'})}
  const t=await issueSession(u.id);ws.user=u;send(ws,'authenticated',{token:t,profile:profile(u),ads:await adsFor(u.id)});return;
 }
 if(m.type==='auth'){const u=await getUser(m.token);if(!u)return send(ws,'error',{message:'Session expired. Please sign in again.'});ws.user=u;send(ws,'authenticated',{profile:profile(u),ads:await adsFor(u.id)});attachRoom(ws);return}
 if(m.type==='leaderboard'){send(ws,'leaderboard',{rows:await leaderboard()});return}
 if(m.type==='spectate'){const code=String(m.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r||r.players.length!==2)return send(ws,'error',{message:'Live table not found.'});if(r.players.some(p=>p.uid===uid))return send(ws,'error',{message:'You are already playing at this table.'});r.watchers=r.watchers||[];if(!r.watchers.includes(ws))r.watchers.push(ws);ws.spectating=code;send(ws,'room',{room:publicRoom(r),spectating:true});return}
 if(!ws.user)return send(ws,'error',{message:'Sign in first.'});
 const uid=String(ws.user.id);
 if(m.type==='profile'){const q=await pool.query('SELECT * FROM duel_users WHERE id=$1',[uid]);if(q.rows[0]){ws.user=q.rows[0];sendProfile(ws)}return}
 if(m.type==='ads'){send(ws,'ads',await adsFor(uid));return}
 if(m.type==='reward'){
  if(pendingDemoRewards.has(uid))return send(ws,'reward_error',{message:'Your reward is already processing.'});
  try{
   const current=await adsFor(uid);
   if(current.left<=0)return send(ws,'reward_error',{message:'You have used all five daily rewards.'});
   const reward={ws,timer:null};pendingDemoRewards.set(uid,reward);
   send(ws,'demo_ad_started',{duration:5,chips:300});
   reward.timer=setTimeout(async()=>{
    if(pendingDemoRewards.get(uid)!==reward)return;
    let db;
    try{
     db=await pool.connect();
     await db.query('BEGIN');
     const count=await db.query("SELECT COUNT(*)::int AS n FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[uid]);
     if(Number(count.rows[0].n)>=5){await db.query('ROLLBACK');send(ws,'reward_error',{message:'You have used all five daily rewards.'});return;}
     const updated=await db.query('UPDATE duel_users SET bankroll=bankroll+300 WHERE id=$1 RETURNING *',[uid]);
     if(!updated.rows.length)throw Error('Player account not found.');
     const tid='demo-'+crypto.randomBytes(18).toString('hex');
     await db.query('INSERT INTO duel_ad_rewards(tid,user_id) VALUES($1,$2)',[tid,uid]);
     await db.query('COMMIT');
     if(ws.readyState===WebSocket.OPEN){ws.user=updated.rows[0];send(ws,'profile',{profile:profile(updated.rows[0])});send(ws,'demo_ad_complete',{chips:300});send(ws,'ads',await adsFor(uid));}
    }catch(e){
     if(db){try{await db.query('ROLLBACK')}catch{}}
     console.error('Demo reward failed',e);
     send(ws,'reward_error',{message:'The demo reward could not be credited. Please try again.'});
    }finally{
     if(db)db.release();
     if(pendingDemoRewards.get(uid)===reward)pendingDemoRewards.delete(uid);
    }
   },5000);
  }catch(e){pendingDemoRewards.delete(uid);console.error('Could not start demo reward',e);send(ws,'reward_error',{message:'The demo reward could not start. Please try again.'});}
  return;
 }
 if(m.type==='create'){
  if([...rooms.values()].some(r=>r.players.some(p=>p.uid===uid)))return send(ws,'error',{message:'Leave your current room first.'});
  const p={uid,name:ws.user.username,ws,cards:[],held:false};let c;do{c=code()}while(rooms.has(c));const r={code:c,players:[p],deck:shuffled(),phase:'waiting',turn:null};rooms.set(c,r);ws.roomCode=c;broadcast(r);return
 }
 if(m.type==='join'){
  if([...rooms.values()].some(x=>x.players.some(p=>p.uid===uid)))return send(ws,'error',{message:'Leave your current room first.'});const code=String(m.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r||r.players.length!==1||r.phase!=='waiting')return send(ws,'error',{message:'Room not found or already full.'});
  if(r.players.some(p=>p.uid===uid))return send(ws,'error',{message:'You created this room.'});
  const p={uid,name:ws.user.username,ws,cards:[],held:false};r.players.push(p);
  if(!(await startMatch(r,r.players[0],p))){r.players.pop();ws.roomCode=null;broadcast(r)}
  return
 }
 if(m.type==='quickmatch'){
  if(findRoom(ws))return send(ws,'error',{message:'Leave your current room first.'});
  if(Number(ws.user.bankroll)<150)return send(ws,'error',{message:'You need at least 150 chips for the entry and opening cards.'});
  const old=queue.findIndex(x=>x.uid===uid);if(old>=0)return send(ws,'error',{message:'Already searching.'});
  const opponent=queue.find(x=>x.ws.readyState===WebSocket.OPEN&&String(x.uid)!==uid);
  if(opponent){removeQueue(opponent.uid);const p={uid,name:ws.user.username,ws,cards:[],held:false};await newRoom(opponent,p)}
  else{const entry={uid,name:ws.user.username,ws,cards:[],held:false};queue.push(entry);send(ws,'error',{message:'Searching for an opponent… AI opponent will join if nobody is available.'});entry.timer=setTimeout(async()=>{if(!queue.includes(entry))return;removeQueue(uid);if(ws.readyState!==WebSocket.OPEN||findRoom(ws))return;const bot={uid:'bot-'+crypto.randomBytes(8).toString('hex'),name:'Dealer AI',ws:null,bot:true,cards:[],held:false};await newRoom(entry,bot)},1200)}return
 }
 if(m.type==='action'){await action(ws,m);return}
 if(m.type==='leave'){if(ws.spectating){const watched=rooms.get(ws.spectating);if(watched?.watchers)watched.watchers=watched.watchers.filter(x=>x!==ws);ws.spectating=null;send(ws,'left');return}await leave(ws);ws.roomCode=null;return}
 if(m.type==='rematch'){const r=findRoom(ws);if(!r||r.phase!=='settled')return send(ws,'error',{message:'No finished duel to rematch.'});if(r.players.length!==2||r.players.some(p=>!p.bot&&(!p.ws||p.ws.readyState!==WebSocket.OPEN)))return send(ws,'error',{message:'Both players must still be connected.'});if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}r.result=null;r.phase='waiting';const ok=await startMatch(r,r.players[0],r.players[1]);if(!ok)r.phase='settled';return}
}
wss.on('connection',ws=>{ws.on('message',raw=>{let m;try{m=JSON.parse(raw.toString())}catch{return}handle(ws,m).catch(e=>{console.error(e);send(ws,'error',{message:'Server error. Please try again.'})})});ws.on('close',()=>{if(ws.spectating){const watched=rooms.get(ws.spectating);if(watched?.watchers)watched.watchers=watched.watchers.filter(x=>x!==ws);ws.spectating=null}if(!ws.user)return;removeQueue(String(ws.user.id));const r=findRoom(ws);if(r&&r.phase==='play'){const p=r.players.find(x=>x.uid===String(ws.user.id));if(p&&p.ws===ws)p.ws=null;}else if(r){r.players=r.players.filter(p=>p.uid!==String(ws.user.id));if(!r.players.length)rooms.delete(r.code);else broadcast(r)}})});
init().then(()=>server.listen(PORT,()=>console.log('ChickJack Duel listening on '+PORT))).catch(e=>{console.error('Database initialization failed',e);process.exit(1)});
+values.length);changed.is_suspended=body.is_suspended;
  const reason=String(body.suspension_reason||'').slice(0,500);values.push(reason);updates.push('suspension_reason=,wss=new WebSocket.Server({server,path:'/duel/ws',maxPayload:8192});
const rooms=new Map(),queue=[],pendingDemoRewards=new Map();
const adminSessions=new Map(),adminLoginAttempts=new Map();
const {createShuffledShoe}=require('./shoe');
const hash=s=>crypto.createHmac('sha256',SESSION_SECRET).update(s).digest('hex');
const send=(ws,type,data={})=>{if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type,...data}))};
const safeName=s=>String(s||'').trim();
const total=cards=>{let n=0,a=0;for(const c of cards){n+=c.r==='A'?11:['J','Q','K'].includes(c.r)?10:Number(c.r);if(c.r==='A')a++}while(n>21&&a){n-=10;a--}return n};
const profile=u=>({id:String(u.id),username:u.username,bankroll:Number(u.bankroll),wins:Number(u.wins),losses:Number(u.losses),draws:Number(u.draws),net:Number(u.net),currentStreak:Number(u.current_streak||0),bestStreak:Number(u.best_streak||0),biggestPot:Number(u.biggest_pot||0),mostCardsWin:Number(u.most_cards_win||0),comebackWins:Number(u.comeback_wins||0),isSuspended:!!u.is_suspended});
function shuffled(){return createShuffledShoe(6)}
async function init(){
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE");
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS suspension_reason TEXT NOT NULL DEFAULT ''");
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ");
 await pool.query(`CREATE TABLE IF NOT EXISTS duel_admin_audit (id BIGSERIAL PRIMARY KEY, admin_action TEXT NOT NULL, target_user_id BIGINT, details JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
 const schema=await pool.query(`SELECT
  to_regclass('public.duel_users') AS users,
  to_regclass('public.duel_sessions') AS sessions,
  to_regclass('public.duel_ad_rewards') AS rewards`);
 const installed=schema.rows[0];
 if(!installed.users||!installed.sessions||!installed.rewards){
  throw new Error('Database schema is missing. Apply the ChickJack schema before starting the service.');
 }
 await pool.query('DELETE FROM duel_sessions WHERE expires_at<NOW()');
}
async function issueSession(id){const token=crypto.randomBytes(32).toString('hex');await pool.query("INSERT INTO duel_sessions VALUES($1,$2,NOW()+INTERVAL '30 days')",[hash(token),id]);return token}
async function getUser(token){if(typeof token!=='string'||token.length!==64)return null;const q=await pool.query(`SELECT u.* FROM duel_sessions s JOIN duel_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW() AND COALESCE(u.is_suspended,FALSE)=FALSE`,[hash(token)]);return q.rows[0]||null}
async function adsFor(uid){const q=await pool.query("SELECT COUNT(*) n FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[uid]);return{daily:5,left:Math.max(0,5-Number(q.rows[0].n)),chips:300}}
function sendProfile(ws){send(ws,'profile',{profile:profile(ws.user)})}
function publicRoom(r){
 return {code:r.code,phase:r.phase,pot:r.pot||0,currentUserId:r.turn,lastAction:r.lastAction||null,players:r.players.map(p=>({userId:p.uid,name:p.name,online:!!p.bot||!!p.ws,isBot:!!p.bot,cards:p.cards,total:total(p.cards),held:p.held})),result:r.result||null,lastEmote:r.lastEmote||null};
}
function broadcast(r){for(const p of r.players)send(p.ws,'room',{room:publicRoom(r)});for(const ws of (r.watchers||[]))send(ws,'room',{room:publicRoom(r),spectating:true})}
function code(){return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0,5)}
function draw(r){if(!r.deck.length)r.deck=shuffled();return r.deck.pop()}
function removeQueue(uid){for(let i=queue.length-1;i>=0;i--)if(queue[i].uid===uid){const [entry]=queue.splice(i,1);if(entry.timer)clearTimeout(entry.timer)}}
async function startMatch(r,a,b){
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const reserved=[];
  for(const p of [a,b]){
   if(p.bot){reserved.push(null);continue;}
   const q=await db.query('UPDATE duel_users SET bankroll=bankroll-150 WHERE id=$1 AND bankroll>=150 RETURNING id,username,bankroll,wins,losses,draws,net',[p.uid]);
   if(!q.rows.length)throw Error(p.name+' needs at least 150 chips for the entry and opening cards.');
   reserved.push(q.rows[0]);
  }
  await db.query('COMMIT');
  for(let i=0;i<2;i++){const p=[a,b][i];if(p.bot)continue;p.ws.user=reserved[i];send(p.ws,'profile',{profile:profile(reserved[i])});p.ws.roomCode=r.code}
  if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}r.actionBusy=false;r.deck=shuffled();a.cards=[draw(r)];b.cards=[draw(r)];a.held=false;b.held=false;a.contributed=150;b.contributed=150;a.wasBehind=false;b.wasBehind=false;r.pot=300;r.phase='play';r.lastAction={text:'Opening cards dealt',at:Date.now()};
  const at=total(a.cards),bt=total(b.cards);
  r.turn=at===21||bt===21?null:r.players[crypto.randomInt(2)].uid;
  broadcast(r);
  if(at===21||bt===21)await settle(r,at===21&&bt===21?null:at===21?a.uid:b.uid,at===21&&bt===21?'Both opened on 21.':'Natural 21 on the opening deal.');
  else scheduleBotTurn(r);
  return true;
 }catch(e){
  try{await db.query('ROLLBACK')}catch{}
  send(a.ws,'error',{message:e.message||'Unable to start match.'});
  send(b.ws,'error',{message:e.message||'Unable to start match.'});
  return false;
 }finally{db.release()}
}
async function newRoom(a,b){
 let c;do{c=code()}while(rooms.has(c));
 const r={code:c,players:[a,b],watchers:[],deck:[],turn:null,phase:'waiting',result:null,created:Date.now()};
 rooms.set(c,r);
 if(!(await startMatch(r,a,b)))rooms.delete(c);
}
function scheduleBotTurn(r){
 if(r.phase!=='play'||!r.players.some(p=>p.bot)||!r.players.some(p=>p.uid===r.turn&&p.bot))return;
 if(r.botTimer)clearTimeout(r.botTimer);
 r.botTimer=setTimeout(async()=>{
  r.botTimer=null;
  if(r.phase!=='play'||r.actionBusy)return;
  const bot=r.players.find(p=>p.bot),human=r.players.find(p=>!p.bot);
  if(!bot||r.turn!==bot.uid)return;
  r.actionBusy=true;
  try{
   const botTotal=total(bot.cards),humanTotal=total(human.cards);
   // Simple 21 duel: follow the conventional hit-under-17 / stand-on-17 rule.
   // If the human has already held, keep drawing only while behind.
   const shouldDraw=botTotal<17||(human.held&&botTotal<humanTotal&&botTotal<21);
   if(shouldDraw){
    bot.contributed=(bot.contributed||150)+100;r.pot=(r.pot||0)+100;
    bot.cards.push(draw(r));
    const t=total(bot.cards);
    if(t>21)await settle(r,human.uid,'Dealer AI busts at '+t+'.');
    else if(t===21){bot.held=true;await next(r,bot.uid)}
    else await next(r,bot.uid);
   }else{
    bot.held=true;
    await next(r,bot.uid);
   }
  }catch(e){console.error('Bot turn failed',e)}
  finally{r.actionBusy=false}
 },850);
}
function findRoom(ws){const r=ws.roomCode?rooms.get(ws.roomCode):null;return r&&r.players.some(p=>p.uid===String(ws.user.id))?r:null}
function attachRoom(ws){const r=[...rooms.values()].find(x=>x.players.some(p=>p.uid===String(ws.user.id)));if(!r)return;const p=r.players.find(x=>x.uid===String(ws.user.id));if(p.ws&&p.ws!==ws)p.ws.roomCode=null;p.ws=ws;p.name=ws.user.username;ws.roomCode=r.code;broadcast(r)}
async function settle(r,winner,reason){
 if(r.phase==='settled'||r.settling)return;
 r.settling=true;r.phase='settling';
 const byUid=new Map(r.players.map(p=>[p.uid,p]));
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  for(const p of r.players){
   if(p.bot)continue;
   const won=p.uid===winner,drawn=!winner;
   const payout=drawn?(p.contributed||0):won?(r.pot||0):0;
   const netDelta=drawn?0:payout-(p.contributed||0);
   const cardsPlayed=p.cards.length;
   await db.query(`UPDATE duel_users SET bankroll=bankroll+$1,wins=wins+$2,losses=losses+$3,draws=draws+$4,net=net+$5,current_streak=CASE WHEN $2=1 THEN current_streak+1 WHEN $3=1 THEN 0 ELSE current_streak END,best_streak=GREATEST(best_streak,CASE WHEN $2=1 THEN current_streak+1 ELSE current_streak END),biggest_pot=GREATEST(biggest_pot,$7),most_cards_win=GREATEST(most_cards_win,CASE WHEN $2=1 THEN $8 ELSE 0 END),comeback_wins=comeback_wins+CASE WHEN $2=1 AND $9 THEN 1 ELSE 0 END WHERE id=$6`,[payout,won?1:0,(!won&&!drawn)?1:0,drawn?1:0,netDelta,p.uid,won?(r.pot||0):0,Math.max(0,cardsPlayed-1),!!p.wasBehind]);
  }
  const humanIds=r.players.filter(p=>!p.bot).map(p=>p.uid);
  const q=humanIds.length?await db.query('SELECT id,username,bankroll,wins,losses,draws,net FROM duel_users WHERE id=ANY($1::bigint[])',[humanIds]):{rows:[]};
  await db.query('COMMIT');
  for(const row of q.rows){const p=byUid.get(String(row.id));if(p.ws){p.ws.user=row;send(p.ws,'profile',{profile:profile(row)})}}
  r.result={winnerId:winner,reason,deltaByUid:Object.fromEntries(r.players.map(p=>[p.uid,winner?(p.uid===winner?Number(r.pot||0)-Number(p.contributed||150):-Number(p.contributed||150)):0]))};
  r.phase='settled';r.settling=false;broadcast(r);
  const rows=await leaderboard();
  for(const p of r.players)if(p.ws)send(p.ws,'leaderboard',{rows});
 }catch(e){
  try{await db.query('ROLLBACK')}catch{}
  r.phase='play';r.settling=false;
  for(const p of r.players)send(p.ws,'error',{message:'Could not settle match. Please retry.'});
  throw e;
 }finally{db.release()}
}
async function leaderboard(){const q=await pool.query('SELECT username,bankroll,wins,losses,draws,net FROM duel_users ORDER BY bankroll DESC,net DESC LIMIT 20');return q.rows.map(x=>({...x,bankroll:Number(x.bankroll),wins:Number(x.wins),losses:Number(x.losses),draws:Number(x.draws),net:Number(x.net)}))}
async function next(r,uid){if(r.phase!=='play')return;if(r.players.every(x=>x.held)){const a=total(r.players[0].cards),b=total(r.players[1].cards);await settle(r,a===b?null:a>b?r.players[0].uid:r.players[1].uid,a===b?'Both held on '+a+'.':'Closest to 21 wins.');return}const other=r.players.find(x=>x.uid!==uid);r.turn=other.held?uid:other.uid;broadcast(r);scheduleBotTurn(r)}
async function action(ws,msg){
 const r=findRoom(ws);
 // Reactions are cosmetic and remain available while the table is waiting,
 // playing, or showing its result. They must never block the Leave action.
 if(msg.action==='emote'){
  if(!r)return;
  const p=r.players.find(x=>x.uid===String(ws.user.id));
  if(!p)return;
  const allowed=['😂','😬','😎','😭','🔥','👏','🤯','🫣','💀','🧠'];
  const quick=['Bluff','Nervous','Confident','Nice try','Your move','Feeling lucky?','I wouldn’t.'];
  if(!allowed.includes(msg.emoji)&&!quick.includes(msg.message))return;
  const now=Date.now();
  if(p.lastEmoteAt&&now-p.lastEmoteAt<3000)return;
  p.lastEmoteAt=now;r.lastEmote={userId:p.uid,emoji:allowed.includes(msg.emoji)?msg.emoji:'💬',message:quick.includes(msg.message)?msg.message:null,id:typeof msg.clientId==='string'&&/^[a-z0-9]{8,40}$/i.test(msg.clientId)?msg.clientId:crypto.randomBytes(5).toString('hex'),at:now};for(const player of r.players)send(player.ws,'emote',{emote:r.lastEmote});for(const watcher of (r.watchers||[]))send(watcher,'emote',{emote:r.lastEmote});return;
 }
 if(!r||r.phase!=='play')throw Error('No active duel.');
 const p=r.players.find(x=>x.uid===String(ws.user.id));
 // A player can send multiple WebSocket frames before the first async action
 // advances the turn. Serialize gameplay actions per room to prevent extra draws.
 if(r.actionBusy)throw Error('Your previous move is still being processed.');
 if(r.turn!==p.uid)throw Error('It is not your turn.');
 r.actionBusy=true;
 try{
  if(msg.action==='draw'){
   if(p.held)throw Error('You have already held.');
   if(!p.bot){const debit=await pool.query('UPDATE duel_users SET bankroll=bankroll-100 WHERE id=$1 AND bankroll>=100 RETURNING id,username,bankroll,wins,losses,draws,net',[p.uid]);if(!debit.rows.length)throw Error('You need 100 chips to draw. Hold instead.');p.ws.user=debit.rows[0];send(p.ws,'profile',{profile:profile(debit.rows[0])});}
   p.contributed=(p.contributed||0)+100;r.pot=(r.pot||0)+100;
   p.cards.push(draw(r));const t=total(p.cards);r.lastAction={userId:p.uid,text:p.name+' drew a card',at:Date.now()};
   const otherNow=r.players.find(x=>x.uid!==p.uid);if(total(otherNow.cards)>total(p.cards))p.wasBehind=true;else if(total(p.cards)>total(otherNow.cards))otherNow.wasBehind=true;
   if(t>21){await settle(r,r.players.find(x=>x.uid!==p.uid).uid,p.name+' busts at '+t+'.');return}
   if(t===21)p.held=true;
   await next(r,p.uid);
  }else if(msg.action==='hold'){
   if(p.held)throw Error('You have already held.');
   p.held=true;r.lastAction={userId:p.uid,text:p.name+' held',at:Date.now()};await next(r,p.uid);
  }else throw Error('Unknown action');
 }finally{
  r.actionBusy=false;
  if(r.pendingLeaveWs){
   const pending=r.pendingLeaveWs;
   r.pendingLeaveWs=null;
   await leave(pending);
  }
 }
}
async function leave(ws){
 const r=findRoom(ws);
 if(!r){ws.roomCode=null;send(ws,'left');return;}
 // If a draw/hold is currently being committed, defer the leave until that
 // action finishes so settlement and table cleanup cannot race each other.
 if(r.actionBusy){
  r.pendingLeaveWs=ws;
  send(ws,'leaving',{message:'Leaving table…'});
  return;
 }
 if(r.leaving)return;
 r.leaving=true;
 const p=r.players.find(x=>x.uid===String(ws.user.id));
 if(!p){ws.roomCode=null;send(ws,'left');return;}
 try{
  if(r.phase==='play')await settle(r,r.players.find(x=>x.uid!==p.uid).uid,p.name+' left the duel.');
  if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}
  rooms.delete(r.code);
  for(const player of r.players){
   if(player.ws){player.ws.roomCode=null;send(player.ws,'left',{reason:player.uid===p.uid?'You left the table.':p.name+' left the table.'});}
  }
  ws.roomCode=null;
 }catch(e){
  r.leaving=false;
  throw e;
 }
}
async function handle(ws,m){
 if(!m||typeof m.type!=='string')return;
 if(m.type==='register'||m.type==='login'){
  const username=safeName(m.username),password=String(m.password||'');
  if(!/^[A-Za-z0-9_]{3,18}$/.test(username)||password.length<8||password.length>128)return send(ws,'error',{message:'Use a 3–18 character username and password of at least 8 characters.'});
  if(m.type==='register'&&m.adult!==true)return send(ws,'error',{message:'Confirm that you are 18 or older.'});
  if(m.type==='register'&&m.termsAccepted!==true)return send(ws,'error',{message:'Please accept the Terms of Use and review the Privacy Notice.'});
  let u;if(m.type==='register'){try{const ph=await bcrypt.hash(password,12);const q=await pool.query('INSERT INTO duel_users(username,password_hash) VALUES($1,$2) RETURNING *',[username,ph]);u=q.rows[0]}catch(e){if(e.code==='23505')return send(ws,'error',{message:'That username is already taken.'});throw e}}
  else{const q=await pool.query('SELECT * FROM duel_users WHERE lower(username)=lower($1)',[username]);u=q.rows[0];if(!u||!(await bcrypt.compare(password,u.password_hash)))return send(ws,'error',{message:'Incorrect username or password.'})}
  const t=await issueSession(u.id);ws.user=u;send(ws,'authenticated',{token:t,profile:profile(u),ads:await adsFor(u.id)});return;
 }
 if(m.type==='auth'){const u=await getUser(m.token);if(!u)return send(ws,'error',{message:'Session expired. Please sign in again.'});ws.user=u;send(ws,'authenticated',{profile:profile(u),ads:await adsFor(u.id)});attachRoom(ws);return}
 if(m.type==='leaderboard'){send(ws,'leaderboard',{rows:await leaderboard()});return}
 if(m.type==='spectate'){const code=String(m.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r||r.players.length!==2)return send(ws,'error',{message:'Live table not found.'});if(r.players.some(p=>p.uid===uid))return send(ws,'error',{message:'You are already playing at this table.'});r.watchers=r.watchers||[];if(!r.watchers.includes(ws))r.watchers.push(ws);ws.spectating=code;send(ws,'room',{room:publicRoom(r),spectating:true});return}
 if(!ws.user)return send(ws,'error',{message:'Sign in first.'});
 const uid=String(ws.user.id);
 if(m.type==='profile'){const q=await pool.query('SELECT * FROM duel_users WHERE id=$1',[uid]);if(q.rows[0]){ws.user=q.rows[0];sendProfile(ws)}return}
 if(m.type==='ads'){send(ws,'ads',await adsFor(uid));return}
 if(m.type==='reward'){
  if(pendingDemoRewards.has(uid))return send(ws,'reward_error',{message:'Your reward is already processing.'});
  try{
   const current=await adsFor(uid);
   if(current.left<=0)return send(ws,'reward_error',{message:'You have used all five daily rewards.'});
   const reward={ws,timer:null};pendingDemoRewards.set(uid,reward);
   send(ws,'demo_ad_started',{duration:5,chips:300});
   reward.timer=setTimeout(async()=>{
    if(pendingDemoRewards.get(uid)!==reward)return;
    let db;
    try{
     db=await pool.connect();
     await db.query('BEGIN');
     const count=await db.query("SELECT COUNT(*)::int AS n FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[uid]);
     if(Number(count.rows[0].n)>=5){await db.query('ROLLBACK');send(ws,'reward_error',{message:'You have used all five daily rewards.'});return;}
     const updated=await db.query('UPDATE duel_users SET bankroll=bankroll+300 WHERE id=$1 RETURNING *',[uid]);
     if(!updated.rows.length)throw Error('Player account not found.');
     const tid='demo-'+crypto.randomBytes(18).toString('hex');
     await db.query('INSERT INTO duel_ad_rewards(tid,user_id) VALUES($1,$2)',[tid,uid]);
     await db.query('COMMIT');
     if(ws.readyState===WebSocket.OPEN){ws.user=updated.rows[0];send(ws,'profile',{profile:profile(updated.rows[0])});send(ws,'demo_ad_complete',{chips:300});send(ws,'ads',await adsFor(uid));}
    }catch(e){
     if(db){try{await db.query('ROLLBACK')}catch{}}
     console.error('Demo reward failed',e);
     send(ws,'reward_error',{message:'The demo reward could not be credited. Please try again.'});
    }finally{
     if(db)db.release();
     if(pendingDemoRewards.get(uid)===reward)pendingDemoRewards.delete(uid);
    }
   },5000);
  }catch(e){pendingDemoRewards.delete(uid);console.error('Could not start demo reward',e);send(ws,'reward_error',{message:'The demo reward could not start. Please try again.'});}
  return;
 }
 if(m.type==='create'){
  if([...rooms.values()].some(r=>r.players.some(p=>p.uid===uid)))return send(ws,'error',{message:'Leave your current room first.'});
  const p={uid,name:ws.user.username,ws,cards:[],held:false};let c;do{c=code()}while(rooms.has(c));const r={code:c,players:[p],deck:shuffled(),phase:'waiting',turn:null};rooms.set(c,r);ws.roomCode=c;broadcast(r);return
 }
 if(m.type==='join'){
  if([...rooms.values()].some(x=>x.players.some(p=>p.uid===uid)))return send(ws,'error',{message:'Leave your current room first.'});const code=String(m.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r||r.players.length!==1||r.phase!=='waiting')return send(ws,'error',{message:'Room not found or already full.'});
  if(r.players.some(p=>p.uid===uid))return send(ws,'error',{message:'You created this room.'});
  const p={uid,name:ws.user.username,ws,cards:[],held:false};r.players.push(p);
  if(!(await startMatch(r,r.players[0],p))){r.players.pop();ws.roomCode=null;broadcast(r)}
  return
 }
 if(m.type==='quickmatch'){
  if(findRoom(ws))return send(ws,'error',{message:'Leave your current room first.'});
  if(Number(ws.user.bankroll)<150)return send(ws,'error',{message:'You need at least 150 chips for the entry and opening cards.'});
  const old=queue.findIndex(x=>x.uid===uid);if(old>=0)return send(ws,'error',{message:'Already searching.'});
  const opponent=queue.find(x=>x.ws.readyState===WebSocket.OPEN&&String(x.uid)!==uid);
  if(opponent){removeQueue(opponent.uid);const p={uid,name:ws.user.username,ws,cards:[],held:false};await newRoom(opponent,p)}
  else{const entry={uid,name:ws.user.username,ws,cards:[],held:false};queue.push(entry);send(ws,'error',{message:'Searching for an opponent… AI opponent will join if nobody is available.'});entry.timer=setTimeout(async()=>{if(!queue.includes(entry))return;removeQueue(uid);if(ws.readyState!==WebSocket.OPEN||findRoom(ws))return;const bot={uid:'bot-'+crypto.randomBytes(8).toString('hex'),name:'Dealer AI',ws:null,bot:true,cards:[],held:false};await newRoom(entry,bot)},1200)}return
 }
 if(m.type==='action'){await action(ws,m);return}
 if(m.type==='leave'){if(ws.spectating){const watched=rooms.get(ws.spectating);if(watched?.watchers)watched.watchers=watched.watchers.filter(x=>x!==ws);ws.spectating=null;send(ws,'left');return}await leave(ws);ws.roomCode=null;return}
 if(m.type==='rematch'){const r=findRoom(ws);if(!r||r.phase!=='settled')return send(ws,'error',{message:'No finished duel to rematch.'});if(r.players.length!==2||r.players.some(p=>!p.bot&&(!p.ws||p.ws.readyState!==WebSocket.OPEN)))return send(ws,'error',{message:'Both players must still be connected.'});if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}r.result=null;r.phase='waiting';const ok=await startMatch(r,r.players[0],r.players[1]);if(!ok)r.phase='settled';return}
}
wss.on('connection',ws=>{ws.on('message',raw=>{let m;try{m=JSON.parse(raw.toString())}catch{return}handle(ws,m).catch(e=>{console.error(e);send(ws,'error',{message:'Server error. Please try again.'})})});ws.on('close',()=>{if(ws.spectating){const watched=rooms.get(ws.spectating);if(watched?.watchers)watched.watchers=watched.watchers.filter(x=>x!==ws);ws.spectating=null}if(!ws.user)return;removeQueue(String(ws.user.id));const r=findRoom(ws);if(r&&r.phase==='play'){const p=r.players.find(x=>x.uid===String(ws.user.id));if(p&&p.ws===ws)p.ws=null;}else if(r){r.players=r.players.filter(p=>p.uid!==String(ws.user.id));if(!r.players.length)rooms.delete(r.code);else broadcast(r)}})});
init().then(()=>server.listen(PORT,()=>console.log('ChickJack Duel listening on '+PORT))).catch(e=>{console.error('Database initialization failed',e);process.exit(1)});
+values.length);changed.suspension_reason=reason;
  let until=null;if(body.suspended_until){const d=new Date(body.suspended_until);if(!Number.isFinite(d.getTime()))return res.status(400).json({error:'Invalid suspension expiry.'});until=d.toISOString()}
  values.push(until);updates.push('suspended_until=,wss=new WebSocket.Server({server,path:'/duel/ws',maxPayload:8192});
const rooms=new Map(),queue=[],pendingDemoRewards=new Map();
const adminSessions=new Map(),adminLoginAttempts=new Map();
const {createShuffledShoe}=require('./shoe');
const hash=s=>crypto.createHmac('sha256',SESSION_SECRET).update(s).digest('hex');
const send=(ws,type,data={})=>{if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type,...data}))};
const safeName=s=>String(s||'').trim();
const total=cards=>{let n=0,a=0;for(const c of cards){n+=c.r==='A'?11:['J','Q','K'].includes(c.r)?10:Number(c.r);if(c.r==='A')a++}while(n>21&&a){n-=10;a--}return n};
const profile=u=>({id:String(u.id),username:u.username,bankroll:Number(u.bankroll),wins:Number(u.wins),losses:Number(u.losses),draws:Number(u.draws),net:Number(u.net),currentStreak:Number(u.current_streak||0),bestStreak:Number(u.best_streak||0),biggestPot:Number(u.biggest_pot||0),mostCardsWin:Number(u.most_cards_win||0),comebackWins:Number(u.comeback_wins||0),isSuspended:!!u.is_suspended});
function shuffled(){return createShuffledShoe(6)}
async function init(){
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE");
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS suspension_reason TEXT NOT NULL DEFAULT ''");
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ");
 await pool.query(`CREATE TABLE IF NOT EXISTS duel_admin_audit (id BIGSERIAL PRIMARY KEY, admin_action TEXT NOT NULL, target_user_id BIGINT, details JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
 const schema=await pool.query(`SELECT
  to_regclass('public.duel_users') AS users,
  to_regclass('public.duel_sessions') AS sessions,
  to_regclass('public.duel_ad_rewards') AS rewards`);
 const installed=schema.rows[0];
 if(!installed.users||!installed.sessions||!installed.rewards){
  throw new Error('Database schema is missing. Apply the ChickJack schema before starting the service.');
 }
 await pool.query('DELETE FROM duel_sessions WHERE expires_at<NOW()');
}
async function issueSession(id){const token=crypto.randomBytes(32).toString('hex');await pool.query("INSERT INTO duel_sessions VALUES($1,$2,NOW()+INTERVAL '30 days')",[hash(token),id]);return token}
async function getUser(token){if(typeof token!=='string'||token.length!==64)return null;const q=await pool.query(`SELECT u.* FROM duel_sessions s JOIN duel_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW() AND COALESCE(u.is_suspended,FALSE)=FALSE`,[hash(token)]);return q.rows[0]||null}
async function adsFor(uid){const q=await pool.query("SELECT COUNT(*) n FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[uid]);return{daily:5,left:Math.max(0,5-Number(q.rows[0].n)),chips:300}}
function sendProfile(ws){send(ws,'profile',{profile:profile(ws.user)})}
function publicRoom(r){
 return {code:r.code,phase:r.phase,pot:r.pot||0,currentUserId:r.turn,lastAction:r.lastAction||null,players:r.players.map(p=>({userId:p.uid,name:p.name,online:!!p.bot||!!p.ws,isBot:!!p.bot,cards:p.cards,total:total(p.cards),held:p.held})),result:r.result||null,lastEmote:r.lastEmote||null};
}
function broadcast(r){for(const p of r.players)send(p.ws,'room',{room:publicRoom(r)});for(const ws of (r.watchers||[]))send(ws,'room',{room:publicRoom(r),spectating:true})}
function code(){return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0,5)}
function draw(r){if(!r.deck.length)r.deck=shuffled();return r.deck.pop()}
function removeQueue(uid){for(let i=queue.length-1;i>=0;i--)if(queue[i].uid===uid){const [entry]=queue.splice(i,1);if(entry.timer)clearTimeout(entry.timer)}}
async function startMatch(r,a,b){
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const reserved=[];
  for(const p of [a,b]){
   if(p.bot){reserved.push(null);continue;}
   const q=await db.query('UPDATE duel_users SET bankroll=bankroll-150 WHERE id=$1 AND bankroll>=150 RETURNING id,username,bankroll,wins,losses,draws,net',[p.uid]);
   if(!q.rows.length)throw Error(p.name+' needs at least 150 chips for the entry and opening cards.');
   reserved.push(q.rows[0]);
  }
  await db.query('COMMIT');
  for(let i=0;i<2;i++){const p=[a,b][i];if(p.bot)continue;p.ws.user=reserved[i];send(p.ws,'profile',{profile:profile(reserved[i])});p.ws.roomCode=r.code}
  if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}r.actionBusy=false;r.deck=shuffled();a.cards=[draw(r)];b.cards=[draw(r)];a.held=false;b.held=false;a.contributed=150;b.contributed=150;a.wasBehind=false;b.wasBehind=false;r.pot=300;r.phase='play';r.lastAction={text:'Opening cards dealt',at:Date.now()};
  const at=total(a.cards),bt=total(b.cards);
  r.turn=at===21||bt===21?null:r.players[crypto.randomInt(2)].uid;
  broadcast(r);
  if(at===21||bt===21)await settle(r,at===21&&bt===21?null:at===21?a.uid:b.uid,at===21&&bt===21?'Both opened on 21.':'Natural 21 on the opening deal.');
  else scheduleBotTurn(r);
  return true;
 }catch(e){
  try{await db.query('ROLLBACK')}catch{}
  send(a.ws,'error',{message:e.message||'Unable to start match.'});
  send(b.ws,'error',{message:e.message||'Unable to start match.'});
  return false;
 }finally{db.release()}
}
async function newRoom(a,b){
 let c;do{c=code()}while(rooms.has(c));
 const r={code:c,players:[a,b],watchers:[],deck:[],turn:null,phase:'waiting',result:null,created:Date.now()};
 rooms.set(c,r);
 if(!(await startMatch(r,a,b)))rooms.delete(c);
}
function scheduleBotTurn(r){
 if(r.phase!=='play'||!r.players.some(p=>p.bot)||!r.players.some(p=>p.uid===r.turn&&p.bot))return;
 if(r.botTimer)clearTimeout(r.botTimer);
 r.botTimer=setTimeout(async()=>{
  r.botTimer=null;
  if(r.phase!=='play'||r.actionBusy)return;
  const bot=r.players.find(p=>p.bot),human=r.players.find(p=>!p.bot);
  if(!bot||r.turn!==bot.uid)return;
  r.actionBusy=true;
  try{
   const botTotal=total(bot.cards),humanTotal=total(human.cards);
   // Simple 21 duel: follow the conventional hit-under-17 / stand-on-17 rule.
   // If the human has already held, keep drawing only while behind.
   const shouldDraw=botTotal<17||(human.held&&botTotal<humanTotal&&botTotal<21);
   if(shouldDraw){
    bot.contributed=(bot.contributed||150)+100;r.pot=(r.pot||0)+100;
    bot.cards.push(draw(r));
    const t=total(bot.cards);
    if(t>21)await settle(r,human.uid,'Dealer AI busts at '+t+'.');
    else if(t===21){bot.held=true;await next(r,bot.uid)}
    else await next(r,bot.uid);
   }else{
    bot.held=true;
    await next(r,bot.uid);
   }
  }catch(e){console.error('Bot turn failed',e)}
  finally{r.actionBusy=false}
 },850);
}
function findRoom(ws){const r=ws.roomCode?rooms.get(ws.roomCode):null;return r&&r.players.some(p=>p.uid===String(ws.user.id))?r:null}
function attachRoom(ws){const r=[...rooms.values()].find(x=>x.players.some(p=>p.uid===String(ws.user.id)));if(!r)return;const p=r.players.find(x=>x.uid===String(ws.user.id));if(p.ws&&p.ws!==ws)p.ws.roomCode=null;p.ws=ws;p.name=ws.user.username;ws.roomCode=r.code;broadcast(r)}
async function settle(r,winner,reason){
 if(r.phase==='settled'||r.settling)return;
 r.settling=true;r.phase='settling';
 const byUid=new Map(r.players.map(p=>[p.uid,p]));
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  for(const p of r.players){
   if(p.bot)continue;
   const won=p.uid===winner,drawn=!winner;
   const payout=drawn?(p.contributed||0):won?(r.pot||0):0;
   const netDelta=drawn?0:payout-(p.contributed||0);
   const cardsPlayed=p.cards.length;
   await db.query(`UPDATE duel_users SET bankroll=bankroll+$1,wins=wins+$2,losses=losses+$3,draws=draws+$4,net=net+$5,current_streak=CASE WHEN $2=1 THEN current_streak+1 WHEN $3=1 THEN 0 ELSE current_streak END,best_streak=GREATEST(best_streak,CASE WHEN $2=1 THEN current_streak+1 ELSE current_streak END),biggest_pot=GREATEST(biggest_pot,$7),most_cards_win=GREATEST(most_cards_win,CASE WHEN $2=1 THEN $8 ELSE 0 END),comeback_wins=comeback_wins+CASE WHEN $2=1 AND $9 THEN 1 ELSE 0 END WHERE id=$6`,[payout,won?1:0,(!won&&!drawn)?1:0,drawn?1:0,netDelta,p.uid,won?(r.pot||0):0,Math.max(0,cardsPlayed-1),!!p.wasBehind]);
  }
  const humanIds=r.players.filter(p=>!p.bot).map(p=>p.uid);
  const q=humanIds.length?await db.query('SELECT id,username,bankroll,wins,losses,draws,net FROM duel_users WHERE id=ANY($1::bigint[])',[humanIds]):{rows:[]};
  await db.query('COMMIT');
  for(const row of q.rows){const p=byUid.get(String(row.id));if(p.ws){p.ws.user=row;send(p.ws,'profile',{profile:profile(row)})}}
  r.result={winnerId:winner,reason,deltaByUid:Object.fromEntries(r.players.map(p=>[p.uid,winner?(p.uid===winner?Number(r.pot||0)-Number(p.contributed||150):-Number(p.contributed||150)):0]))};
  r.phase='settled';r.settling=false;broadcast(r);
  const rows=await leaderboard();
  for(const p of r.players)if(p.ws)send(p.ws,'leaderboard',{rows});
 }catch(e){
  try{await db.query('ROLLBACK')}catch{}
  r.phase='play';r.settling=false;
  for(const p of r.players)send(p.ws,'error',{message:'Could not settle match. Please retry.'});
  throw e;
 }finally{db.release()}
}
async function leaderboard(){const q=await pool.query('SELECT username,bankroll,wins,losses,draws,net FROM duel_users ORDER BY bankroll DESC,net DESC LIMIT 20');return q.rows.map(x=>({...x,bankroll:Number(x.bankroll),wins:Number(x.wins),losses:Number(x.losses),draws:Number(x.draws),net:Number(x.net)}))}
async function next(r,uid){if(r.phase!=='play')return;if(r.players.every(x=>x.held)){const a=total(r.players[0].cards),b=total(r.players[1].cards);await settle(r,a===b?null:a>b?r.players[0].uid:r.players[1].uid,a===b?'Both held on '+a+'.':'Closest to 21 wins.');return}const other=r.players.find(x=>x.uid!==uid);r.turn=other.held?uid:other.uid;broadcast(r);scheduleBotTurn(r)}
async function action(ws,msg){
 const r=findRoom(ws);
 // Reactions are cosmetic and remain available while the table is waiting,
 // playing, or showing its result. They must never block the Leave action.
 if(msg.action==='emote'){
  if(!r)return;
  const p=r.players.find(x=>x.uid===String(ws.user.id));
  if(!p)return;
  const allowed=['😂','😬','😎','😭','🔥','👏','🤯','🫣','💀','🧠'];
  const quick=['Bluff','Nervous','Confident','Nice try','Your move','Feeling lucky?','I wouldn’t.'];
  if(!allowed.includes(msg.emoji)&&!quick.includes(msg.message))return;
  const now=Date.now();
  if(p.lastEmoteAt&&now-p.lastEmoteAt<3000)return;
  p.lastEmoteAt=now;r.lastEmote={userId:p.uid,emoji:allowed.includes(msg.emoji)?msg.emoji:'💬',message:quick.includes(msg.message)?msg.message:null,id:typeof msg.clientId==='string'&&/^[a-z0-9]{8,40}$/i.test(msg.clientId)?msg.clientId:crypto.randomBytes(5).toString('hex'),at:now};for(const player of r.players)send(player.ws,'emote',{emote:r.lastEmote});for(const watcher of (r.watchers||[]))send(watcher,'emote',{emote:r.lastEmote});return;
 }
 if(!r||r.phase!=='play')throw Error('No active duel.');
 const p=r.players.find(x=>x.uid===String(ws.user.id));
 // A player can send multiple WebSocket frames before the first async action
 // advances the turn. Serialize gameplay actions per room to prevent extra draws.
 if(r.actionBusy)throw Error('Your previous move is still being processed.');
 if(r.turn!==p.uid)throw Error('It is not your turn.');
 r.actionBusy=true;
 try{
  if(msg.action==='draw'){
   if(p.held)throw Error('You have already held.');
   if(!p.bot){const debit=await pool.query('UPDATE duel_users SET bankroll=bankroll-100 WHERE id=$1 AND bankroll>=100 RETURNING id,username,bankroll,wins,losses,draws,net',[p.uid]);if(!debit.rows.length)throw Error('You need 100 chips to draw. Hold instead.');p.ws.user=debit.rows[0];send(p.ws,'profile',{profile:profile(debit.rows[0])});}
   p.contributed=(p.contributed||0)+100;r.pot=(r.pot||0)+100;
   p.cards.push(draw(r));const t=total(p.cards);r.lastAction={userId:p.uid,text:p.name+' drew a card',at:Date.now()};
   const otherNow=r.players.find(x=>x.uid!==p.uid);if(total(otherNow.cards)>total(p.cards))p.wasBehind=true;else if(total(p.cards)>total(otherNow.cards))otherNow.wasBehind=true;
   if(t>21){await settle(r,r.players.find(x=>x.uid!==p.uid).uid,p.name+' busts at '+t+'.');return}
   if(t===21)p.held=true;
   await next(r,p.uid);
  }else if(msg.action==='hold'){
   if(p.held)throw Error('You have already held.');
   p.held=true;r.lastAction={userId:p.uid,text:p.name+' held',at:Date.now()};await next(r,p.uid);
  }else throw Error('Unknown action');
 }finally{
  r.actionBusy=false;
  if(r.pendingLeaveWs){
   const pending=r.pendingLeaveWs;
   r.pendingLeaveWs=null;
   await leave(pending);
  }
 }
}
async function leave(ws){
 const r=findRoom(ws);
 if(!r){ws.roomCode=null;send(ws,'left');return;}
 // If a draw/hold is currently being committed, defer the leave until that
 // action finishes so settlement and table cleanup cannot race each other.
 if(r.actionBusy){
  r.pendingLeaveWs=ws;
  send(ws,'leaving',{message:'Leaving table…'});
  return;
 }
 if(r.leaving)return;
 r.leaving=true;
 const p=r.players.find(x=>x.uid===String(ws.user.id));
 if(!p){ws.roomCode=null;send(ws,'left');return;}
 try{
  if(r.phase==='play')await settle(r,r.players.find(x=>x.uid!==p.uid).uid,p.name+' left the duel.');
  if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}
  rooms.delete(r.code);
  for(const player of r.players){
   if(player.ws){player.ws.roomCode=null;send(player.ws,'left',{reason:player.uid===p.uid?'You left the table.':p.name+' left the table.'});}
  }
  ws.roomCode=null;
 }catch(e){
  r.leaving=false;
  throw e;
 }
}
async function handle(ws,m){
 if(!m||typeof m.type!=='string')return;
 if(m.type==='register'||m.type==='login'){
  const username=safeName(m.username),password=String(m.password||'');
  if(!/^[A-Za-z0-9_]{3,18}$/.test(username)||password.length<8||password.length>128)return send(ws,'error',{message:'Use a 3–18 character username and password of at least 8 characters.'});
  if(m.type==='register'&&m.adult!==true)return send(ws,'error',{message:'Confirm that you are 18 or older.'});
  if(m.type==='register'&&m.termsAccepted!==true)return send(ws,'error',{message:'Please accept the Terms of Use and review the Privacy Notice.'});
  let u;if(m.type==='register'){try{const ph=await bcrypt.hash(password,12);const q=await pool.query('INSERT INTO duel_users(username,password_hash) VALUES($1,$2) RETURNING *',[username,ph]);u=q.rows[0]}catch(e){if(e.code==='23505')return send(ws,'error',{message:'That username is already taken.'});throw e}}
  else{const q=await pool.query('SELECT * FROM duel_users WHERE lower(username)=lower($1)',[username]);u=q.rows[0];if(!u||!(await bcrypt.compare(password,u.password_hash)))return send(ws,'error',{message:'Incorrect username or password.'})}
  const t=await issueSession(u.id);ws.user=u;send(ws,'authenticated',{token:t,profile:profile(u),ads:await adsFor(u.id)});return;
 }
 if(m.type==='auth'){const u=await getUser(m.token);if(!u)return send(ws,'error',{message:'Session expired. Please sign in again.'});ws.user=u;send(ws,'authenticated',{profile:profile(u),ads:await adsFor(u.id)});attachRoom(ws);return}
 if(m.type==='leaderboard'){send(ws,'leaderboard',{rows:await leaderboard()});return}
 if(m.type==='spectate'){const code=String(m.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r||r.players.length!==2)return send(ws,'error',{message:'Live table not found.'});if(r.players.some(p=>p.uid===uid))return send(ws,'error',{message:'You are already playing at this table.'});r.watchers=r.watchers||[];if(!r.watchers.includes(ws))r.watchers.push(ws);ws.spectating=code;send(ws,'room',{room:publicRoom(r),spectating:true});return}
 if(!ws.user)return send(ws,'error',{message:'Sign in first.'});
 const uid=String(ws.user.id);
 if(m.type==='profile'){const q=await pool.query('SELECT * FROM duel_users WHERE id=$1',[uid]);if(q.rows[0]){ws.user=q.rows[0];sendProfile(ws)}return}
 if(m.type==='ads'){send(ws,'ads',await adsFor(uid));return}
 if(m.type==='reward'){
  if(pendingDemoRewards.has(uid))return send(ws,'reward_error',{message:'Your reward is already processing.'});
  try{
   const current=await adsFor(uid);
   if(current.left<=0)return send(ws,'reward_error',{message:'You have used all five daily rewards.'});
   const reward={ws,timer:null};pendingDemoRewards.set(uid,reward);
   send(ws,'demo_ad_started',{duration:5,chips:300});
   reward.timer=setTimeout(async()=>{
    if(pendingDemoRewards.get(uid)!==reward)return;
    let db;
    try{
     db=await pool.connect();
     await db.query('BEGIN');
     const count=await db.query("SELECT COUNT(*)::int AS n FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[uid]);
     if(Number(count.rows[0].n)>=5){await db.query('ROLLBACK');send(ws,'reward_error',{message:'You have used all five daily rewards.'});return;}
     const updated=await db.query('UPDATE duel_users SET bankroll=bankroll+300 WHERE id=$1 RETURNING *',[uid]);
     if(!updated.rows.length)throw Error('Player account not found.');
     const tid='demo-'+crypto.randomBytes(18).toString('hex');
     await db.query('INSERT INTO duel_ad_rewards(tid,user_id) VALUES($1,$2)',[tid,uid]);
     await db.query('COMMIT');
     if(ws.readyState===WebSocket.OPEN){ws.user=updated.rows[0];send(ws,'profile',{profile:profile(updated.rows[0])});send(ws,'demo_ad_complete',{chips:300});send(ws,'ads',await adsFor(uid));}
    }catch(e){
     if(db){try{await db.query('ROLLBACK')}catch{}}
     console.error('Demo reward failed',e);
     send(ws,'reward_error',{message:'The demo reward could not be credited. Please try again.'});
    }finally{
     if(db)db.release();
     if(pendingDemoRewards.get(uid)===reward)pendingDemoRewards.delete(uid);
    }
   },5000);
  }catch(e){pendingDemoRewards.delete(uid);console.error('Could not start demo reward',e);send(ws,'reward_error',{message:'The demo reward could not start. Please try again.'});}
  return;
 }
 if(m.type==='create'){
  if([...rooms.values()].some(r=>r.players.some(p=>p.uid===uid)))return send(ws,'error',{message:'Leave your current room first.'});
  const p={uid,name:ws.user.username,ws,cards:[],held:false};let c;do{c=code()}while(rooms.has(c));const r={code:c,players:[p],deck:shuffled(),phase:'waiting',turn:null};rooms.set(c,r);ws.roomCode=c;broadcast(r);return
 }
 if(m.type==='join'){
  if([...rooms.values()].some(x=>x.players.some(p=>p.uid===uid)))return send(ws,'error',{message:'Leave your current room first.'});const code=String(m.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r||r.players.length!==1||r.phase!=='waiting')return send(ws,'error',{message:'Room not found or already full.'});
  if(r.players.some(p=>p.uid===uid))return send(ws,'error',{message:'You created this room.'});
  const p={uid,name:ws.user.username,ws,cards:[],held:false};r.players.push(p);
  if(!(await startMatch(r,r.players[0],p))){r.players.pop();ws.roomCode=null;broadcast(r)}
  return
 }
 if(m.type==='quickmatch'){
  if(findRoom(ws))return send(ws,'error',{message:'Leave your current room first.'});
  if(Number(ws.user.bankroll)<150)return send(ws,'error',{message:'You need at least 150 chips for the entry and opening cards.'});
  const old=queue.findIndex(x=>x.uid===uid);if(old>=0)return send(ws,'error',{message:'Already searching.'});
  const opponent=queue.find(x=>x.ws.readyState===WebSocket.OPEN&&String(x.uid)!==uid);
  if(opponent){removeQueue(opponent.uid);const p={uid,name:ws.user.username,ws,cards:[],held:false};await newRoom(opponent,p)}
  else{const entry={uid,name:ws.user.username,ws,cards:[],held:false};queue.push(entry);send(ws,'error',{message:'Searching for an opponent… AI opponent will join if nobody is available.'});entry.timer=setTimeout(async()=>{if(!queue.includes(entry))return;removeQueue(uid);if(ws.readyState!==WebSocket.OPEN||findRoom(ws))return;const bot={uid:'bot-'+crypto.randomBytes(8).toString('hex'),name:'Dealer AI',ws:null,bot:true,cards:[],held:false};await newRoom(entry,bot)},1200)}return
 }
 if(m.type==='action'){await action(ws,m);return}
 if(m.type==='leave'){if(ws.spectating){const watched=rooms.get(ws.spectating);if(watched?.watchers)watched.watchers=watched.watchers.filter(x=>x!==ws);ws.spectating=null;send(ws,'left');return}await leave(ws);ws.roomCode=null;return}
 if(m.type==='rematch'){const r=findRoom(ws);if(!r||r.phase!=='settled')return send(ws,'error',{message:'No finished duel to rematch.'});if(r.players.length!==2||r.players.some(p=>!p.bot&&(!p.ws||p.ws.readyState!==WebSocket.OPEN)))return send(ws,'error',{message:'Both players must still be connected.'});if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}r.result=null;r.phase='waiting';const ok=await startMatch(r,r.players[0],r.players[1]);if(!ok)r.phase='settled';return}
}
wss.on('connection',ws=>{ws.on('message',raw=>{let m;try{m=JSON.parse(raw.toString())}catch{return}handle(ws,m).catch(e=>{console.error(e);send(ws,'error',{message:'Server error. Please try again.'})})});ws.on('close',()=>{if(ws.spectating){const watched=rooms.get(ws.spectating);if(watched?.watchers)watched.watchers=watched.watchers.filter(x=>x!==ws);ws.spectating=null}if(!ws.user)return;removeQueue(String(ws.user.id));const r=findRoom(ws);if(r&&r.phase==='play'){const p=r.players.find(x=>x.uid===String(ws.user.id));if(p&&p.ws===ws)p.ws=null;}else if(r){r.players=r.players.filter(p=>p.uid!==String(ws.user.id));if(!r.players.length)rooms.delete(r.code);else broadcast(r)}})});
init().then(()=>server.listen(PORT,()=>console.log('ChickJack Duel listening on '+PORT))).catch(e=>{console.error('Database initialization failed',e);process.exit(1)});
+values.length);changed.suspended_until=until;
 }
 if(!updates.length)return res.status(400).json({error:'No editable fields supplied.'});
 try{
  const q=await pool.query('UPDATE duel_users SET '+updates.join(',')+' WHERE id=$1 RETURNING id,username,bankroll,wins,losses,draws,net,current_streak,best_streak,biggest_pot,most_cards_win,comeback_wins,is_suspended,suspension_reason,suspended_until,created_at',values);
  if(!q.rows.length)return res.status(404).json({error:'User not found.'});
  await pool.query('INSERT INTO duel_admin_audit(admin_action,target_user_id,details) VALUES($1,$2,$3::jsonb)',['update_user',id,JSON.stringify(changed)]);
  if(changed.is_suspended===true){for(const client of wss.clients){if(client.user&&String(client.user.id)===String(id)){send(client,'error',{message:'This account has been suspended.'});client.close(4003,'Account suspended')}}}
  res.json({user:{...q.rows[0],id:String(q.rows[0].id)}});
 }catch(e){console.error('Admin update failed',e);res.status(500).json({error:'Could not update user.'})}
});
app.post('/admin/api/users/:id/reset-rewards',adminAuth,async(req,res)=>{
 try{
  const exists=await pool.query('SELECT id FROM duel_users WHERE id=$1',[req.params.id]);if(!exists.rows.length)return res.status(404).json({error:'User not found.'});
  const q=await pool.query('DELETE FROM duel_ad_rewards WHERE user_id=$1',[req.params.id]);
  await pool.query('INSERT INTO duel_admin_audit(admin_action,target_user_id,details) VALUES($1,$2,$3::jsonb)',['reset_reward_capacity',req.params.id,JSON.stringify({deleted:Number(q.rowCount||0)})]);
  res.json({ok:true,deleted:Number(q.rowCount||0)});
 }catch(e){console.error('Admin reward reset failed',e);res.status(500).json({error:'Could not reset reward capacity.'})}
});
app.get('/admin/api/audit',adminAuth,async(_req,res)=>{
 try{const q=await pool.query('SELECT a.id,a.admin_action,a.target_user_id,a.details,a.created_at,u.username FROM duel_admin_audit a LEFT JOIN duel_users u ON u.id=a.target_user_id ORDER BY a.created_at DESC LIMIT 40');res.json({events:q.rows.map(x=>({...x,id:String(x.id),target_user_id:x.target_user_id?String(x.target_user_id):null}))})}
 catch(e){res.status(500).json({error:'Could not load audit log.'})}
});
app.post('/admin/api/logout',adminAuth,(req,res)=>{const token=String(req.headers.authorization||'').replace(/^Bearer /i,'');adminSessions.delete(token);res.json({ok:true})});

const server=http.createServer(app),wss=new WebSocket.Server({server,path:'/duel/ws',maxPayload:8192});
const rooms=new Map(),queue=[],pendingDemoRewards=new Map();
const adminSessions=new Map(),adminLoginAttempts=new Map();
const {createShuffledShoe}=require('./shoe');
const hash=s=>crypto.createHmac('sha256',SESSION_SECRET).update(s).digest('hex');
const send=(ws,type,data={})=>{if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type,...data}))};
const safeName=s=>String(s||'').trim();
const total=cards=>{let n=0,a=0;for(const c of cards){n+=c.r==='A'?11:['J','Q','K'].includes(c.r)?10:Number(c.r);if(c.r==='A')a++}while(n>21&&a){n-=10;a--}return n};
const profile=u=>({id:String(u.id),username:u.username,bankroll:Number(u.bankroll),wins:Number(u.wins),losses:Number(u.losses),draws:Number(u.draws),net:Number(u.net),currentStreak:Number(u.current_streak||0),bestStreak:Number(u.best_streak||0),biggestPot:Number(u.biggest_pot||0),mostCardsWin:Number(u.most_cards_win||0),comebackWins:Number(u.comeback_wins||0),isSuspended:!!u.is_suspended});
function shuffled(){return createShuffledShoe(6)}
async function init(){
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE");
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS suspension_reason TEXT NOT NULL DEFAULT ''");
 await pool.query("ALTER TABLE duel_users ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ");
 await pool.query(`CREATE TABLE IF NOT EXISTS duel_admin_audit (id BIGSERIAL PRIMARY KEY, admin_action TEXT NOT NULL, target_user_id BIGINT, details JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
 const schema=await pool.query(`SELECT
  to_regclass('public.duel_users') AS users,
  to_regclass('public.duel_sessions') AS sessions,
  to_regclass('public.duel_ad_rewards') AS rewards`);
 const installed=schema.rows[0];
 if(!installed.users||!installed.sessions||!installed.rewards){
  throw new Error('Database schema is missing. Apply the ChickJack schema before starting the service.');
 }
 await pool.query('DELETE FROM duel_sessions WHERE expires_at<NOW()');
}
async function issueSession(id){const token=crypto.randomBytes(32).toString('hex');await pool.query("INSERT INTO duel_sessions VALUES($1,$2,NOW()+INTERVAL '30 days')",[hash(token),id]);return token}
async function getUser(token){if(typeof token!=='string'||token.length!==64)return null;const q=await pool.query(`SELECT u.* FROM duel_sessions s JOIN duel_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW() AND COALESCE(u.is_suspended,FALSE)=FALSE`,[hash(token)]);return q.rows[0]||null}
async function adsFor(uid){const q=await pool.query("SELECT COUNT(*) n FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[uid]);return{daily:5,left:Math.max(0,5-Number(q.rows[0].n)),chips:300}}
function sendProfile(ws){send(ws,'profile',{profile:profile(ws.user)})}
function publicRoom(r){
 return {code:r.code,phase:r.phase,pot:r.pot||0,currentUserId:r.turn,lastAction:r.lastAction||null,players:r.players.map(p=>({userId:p.uid,name:p.name,online:!!p.bot||!!p.ws,isBot:!!p.bot,cards:p.cards,total:total(p.cards),held:p.held})),result:r.result||null,lastEmote:r.lastEmote||null};
}
function broadcast(r){for(const p of r.players)send(p.ws,'room',{room:publicRoom(r)});for(const ws of (r.watchers||[]))send(ws,'room',{room:publicRoom(r),spectating:true})}
function code(){return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0,5)}
function draw(r){if(!r.deck.length)r.deck=shuffled();return r.deck.pop()}
function removeQueue(uid){for(let i=queue.length-1;i>=0;i--)if(queue[i].uid===uid){const [entry]=queue.splice(i,1);if(entry.timer)clearTimeout(entry.timer)}}
async function startMatch(r,a,b){
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const reserved=[];
  for(const p of [a,b]){
   if(p.bot){reserved.push(null);continue;}
   const q=await db.query('UPDATE duel_users SET bankroll=bankroll-150 WHERE id=$1 AND bankroll>=150 RETURNING id,username,bankroll,wins,losses,draws,net',[p.uid]);
   if(!q.rows.length)throw Error(p.name+' needs at least 150 chips for the entry and opening cards.');
   reserved.push(q.rows[0]);
  }
  await db.query('COMMIT');
  for(let i=0;i<2;i++){const p=[a,b][i];if(p.bot)continue;p.ws.user=reserved[i];send(p.ws,'profile',{profile:profile(reserved[i])});p.ws.roomCode=r.code}
  if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}r.actionBusy=false;r.deck=shuffled();a.cards=[draw(r)];b.cards=[draw(r)];a.held=false;b.held=false;a.contributed=150;b.contributed=150;a.wasBehind=false;b.wasBehind=false;r.pot=300;r.phase='play';r.lastAction={text:'Opening cards dealt',at:Date.now()};
  const at=total(a.cards),bt=total(b.cards);
  r.turn=at===21||bt===21?null:r.players[crypto.randomInt(2)].uid;
  broadcast(r);
  if(at===21||bt===21)await settle(r,at===21&&bt===21?null:at===21?a.uid:b.uid,at===21&&bt===21?'Both opened on 21.':'Natural 21 on the opening deal.');
  else scheduleBotTurn(r);
  return true;
 }catch(e){
  try{await db.query('ROLLBACK')}catch{}
  send(a.ws,'error',{message:e.message||'Unable to start match.'});
  send(b.ws,'error',{message:e.message||'Unable to start match.'});
  return false;
 }finally{db.release()}
}
async function newRoom(a,b){
 let c;do{c=code()}while(rooms.has(c));
 const r={code:c,players:[a,b],watchers:[],deck:[],turn:null,phase:'waiting',result:null,created:Date.now()};
 rooms.set(c,r);
 if(!(await startMatch(r,a,b)))rooms.delete(c);
}
function scheduleBotTurn(r){
 if(r.phase!=='play'||!r.players.some(p=>p.bot)||!r.players.some(p=>p.uid===r.turn&&p.bot))return;
 if(r.botTimer)clearTimeout(r.botTimer);
 r.botTimer=setTimeout(async()=>{
  r.botTimer=null;
  if(r.phase!=='play'||r.actionBusy)return;
  const bot=r.players.find(p=>p.bot),human=r.players.find(p=>!p.bot);
  if(!bot||r.turn!==bot.uid)return;
  r.actionBusy=true;
  try{
   const botTotal=total(bot.cards),humanTotal=total(human.cards);
   // Simple 21 duel: follow the conventional hit-under-17 / stand-on-17 rule.
   // If the human has already held, keep drawing only while behind.
   const shouldDraw=botTotal<17||(human.held&&botTotal<humanTotal&&botTotal<21);
   if(shouldDraw){
    bot.contributed=(bot.contributed||150)+100;r.pot=(r.pot||0)+100;
    bot.cards.push(draw(r));
    const t=total(bot.cards);
    if(t>21)await settle(r,human.uid,'Dealer AI busts at '+t+'.');
    else if(t===21){bot.held=true;await next(r,bot.uid)}
    else await next(r,bot.uid);
   }else{
    bot.held=true;
    await next(r,bot.uid);
   }
  }catch(e){console.error('Bot turn failed',e)}
  finally{r.actionBusy=false}
 },850);
}
function findRoom(ws){const r=ws.roomCode?rooms.get(ws.roomCode):null;return r&&r.players.some(p=>p.uid===String(ws.user.id))?r:null}
function attachRoom(ws){const r=[...rooms.values()].find(x=>x.players.some(p=>p.uid===String(ws.user.id)));if(!r)return;const p=r.players.find(x=>x.uid===String(ws.user.id));if(p.ws&&p.ws!==ws)p.ws.roomCode=null;p.ws=ws;p.name=ws.user.username;ws.roomCode=r.code;broadcast(r)}
async function settle(r,winner,reason){
 if(r.phase==='settled'||r.settling)return;
 r.settling=true;r.phase='settling';
 const byUid=new Map(r.players.map(p=>[p.uid,p]));
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  for(const p of r.players){
   if(p.bot)continue;
   const won=p.uid===winner,drawn=!winner;
   const payout=drawn?(p.contributed||0):won?(r.pot||0):0;
   const netDelta=drawn?0:payout-(p.contributed||0);
   const cardsPlayed=p.cards.length;
   await db.query(`UPDATE duel_users SET bankroll=bankroll+$1,wins=wins+$2,losses=losses+$3,draws=draws+$4,net=net+$5,current_streak=CASE WHEN $2=1 THEN current_streak+1 WHEN $3=1 THEN 0 ELSE current_streak END,best_streak=GREATEST(best_streak,CASE WHEN $2=1 THEN current_streak+1 ELSE current_streak END),biggest_pot=GREATEST(biggest_pot,$7),most_cards_win=GREATEST(most_cards_win,CASE WHEN $2=1 THEN $8 ELSE 0 END),comeback_wins=comeback_wins+CASE WHEN $2=1 AND $9 THEN 1 ELSE 0 END WHERE id=$6`,[payout,won?1:0,(!won&&!drawn)?1:0,drawn?1:0,netDelta,p.uid,won?(r.pot||0):0,Math.max(0,cardsPlayed-1),!!p.wasBehind]);
  }
  const humanIds=r.players.filter(p=>!p.bot).map(p=>p.uid);
  const q=humanIds.length?await db.query('SELECT id,username,bankroll,wins,losses,draws,net FROM duel_users WHERE id=ANY($1::bigint[])',[humanIds]):{rows:[]};
  await db.query('COMMIT');
  for(const row of q.rows){const p=byUid.get(String(row.id));if(p.ws){p.ws.user=row;send(p.ws,'profile',{profile:profile(row)})}}
  r.result={winnerId:winner,reason,deltaByUid:Object.fromEntries(r.players.map(p=>[p.uid,winner?(p.uid===winner?Number(r.pot||0)-Number(p.contributed||150):-Number(p.contributed||150)):0]))};
  r.phase='settled';r.settling=false;broadcast(r);
  const rows=await leaderboard();
  for(const p of r.players)if(p.ws)send(p.ws,'leaderboard',{rows});
 }catch(e){
  try{await db.query('ROLLBACK')}catch{}
  r.phase='play';r.settling=false;
  for(const p of r.players)send(p.ws,'error',{message:'Could not settle match. Please retry.'});
  throw e;
 }finally{db.release()}
}
async function leaderboard(){const q=await pool.query('SELECT username,bankroll,wins,losses,draws,net FROM duel_users ORDER BY bankroll DESC,net DESC LIMIT 20');return q.rows.map(x=>({...x,bankroll:Number(x.bankroll),wins:Number(x.wins),losses:Number(x.losses),draws:Number(x.draws),net:Number(x.net)}))}
async function next(r,uid){if(r.phase!=='play')return;if(r.players.every(x=>x.held)){const a=total(r.players[0].cards),b=total(r.players[1].cards);await settle(r,a===b?null:a>b?r.players[0].uid:r.players[1].uid,a===b?'Both held on '+a+'.':'Closest to 21 wins.');return}const other=r.players.find(x=>x.uid!==uid);r.turn=other.held?uid:other.uid;broadcast(r);scheduleBotTurn(r)}
async function action(ws,msg){
 const r=findRoom(ws);
 // Reactions are cosmetic and remain available while the table is waiting,
 // playing, or showing its result. They must never block the Leave action.
 if(msg.action==='emote'){
  if(!r)return;
  const p=r.players.find(x=>x.uid===String(ws.user.id));
  if(!p)return;
  const allowed=['😂','😬','😎','😭','🔥','👏','🤯','🫣','💀','🧠'];
  const quick=['Bluff','Nervous','Confident','Nice try','Your move','Feeling lucky?','I wouldn’t.'];
  if(!allowed.includes(msg.emoji)&&!quick.includes(msg.message))return;
  const now=Date.now();
  if(p.lastEmoteAt&&now-p.lastEmoteAt<3000)return;
  p.lastEmoteAt=now;r.lastEmote={userId:p.uid,emoji:allowed.includes(msg.emoji)?msg.emoji:'💬',message:quick.includes(msg.message)?msg.message:null,id:typeof msg.clientId==='string'&&/^[a-z0-9]{8,40}$/i.test(msg.clientId)?msg.clientId:crypto.randomBytes(5).toString('hex'),at:now};for(const player of r.players)send(player.ws,'emote',{emote:r.lastEmote});for(const watcher of (r.watchers||[]))send(watcher,'emote',{emote:r.lastEmote});return;
 }
 if(!r||r.phase!=='play')throw Error('No active duel.');
 const p=r.players.find(x=>x.uid===String(ws.user.id));
 // A player can send multiple WebSocket frames before the first async action
 // advances the turn. Serialize gameplay actions per room to prevent extra draws.
 if(r.actionBusy)throw Error('Your previous move is still being processed.');
 if(r.turn!==p.uid)throw Error('It is not your turn.');
 r.actionBusy=true;
 try{
  if(msg.action==='draw'){
   if(p.held)throw Error('You have already held.');
   if(!p.bot){const debit=await pool.query('UPDATE duel_users SET bankroll=bankroll-100 WHERE id=$1 AND bankroll>=100 RETURNING id,username,bankroll,wins,losses,draws,net',[p.uid]);if(!debit.rows.length)throw Error('You need 100 chips to draw. Hold instead.');p.ws.user=debit.rows[0];send(p.ws,'profile',{profile:profile(debit.rows[0])});}
   p.contributed=(p.contributed||0)+100;r.pot=(r.pot||0)+100;
   p.cards.push(draw(r));const t=total(p.cards);r.lastAction={userId:p.uid,text:p.name+' drew a card',at:Date.now()};
   const otherNow=r.players.find(x=>x.uid!==p.uid);if(total(otherNow.cards)>total(p.cards))p.wasBehind=true;else if(total(p.cards)>total(otherNow.cards))otherNow.wasBehind=true;
   if(t>21){await settle(r,r.players.find(x=>x.uid!==p.uid).uid,p.name+' busts at '+t+'.');return}
   if(t===21)p.held=true;
   await next(r,p.uid);
  }else if(msg.action==='hold'){
   if(p.held)throw Error('You have already held.');
   p.held=true;r.lastAction={userId:p.uid,text:p.name+' held',at:Date.now()};await next(r,p.uid);
  }else throw Error('Unknown action');
 }finally{
  r.actionBusy=false;
  if(r.pendingLeaveWs){
   const pending=r.pendingLeaveWs;
   r.pendingLeaveWs=null;
   await leave(pending);
  }
 }
}
async function leave(ws){
 const r=findRoom(ws);
 if(!r){ws.roomCode=null;send(ws,'left');return;}
 // If a draw/hold is currently being committed, defer the leave until that
 // action finishes so settlement and table cleanup cannot race each other.
 if(r.actionBusy){
  r.pendingLeaveWs=ws;
  send(ws,'leaving',{message:'Leaving table…'});
  return;
 }
 if(r.leaving)return;
 r.leaving=true;
 const p=r.players.find(x=>x.uid===String(ws.user.id));
 if(!p){ws.roomCode=null;send(ws,'left');return;}
 try{
  if(r.phase==='play')await settle(r,r.players.find(x=>x.uid!==p.uid).uid,p.name+' left the duel.');
  if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}
  rooms.delete(r.code);
  for(const player of r.players){
   if(player.ws){player.ws.roomCode=null;send(player.ws,'left',{reason:player.uid===p.uid?'You left the table.':p.name+' left the table.'});}
  }
  ws.roomCode=null;
 }catch(e){
  r.leaving=false;
  throw e;
 }
}
async function handle(ws,m){
 if(!m||typeof m.type!=='string')return;
 if(m.type==='register'||m.type==='login'){
  const username=safeName(m.username),password=String(m.password||'');
  if(!/^[A-Za-z0-9_]{3,18}$/.test(username)||password.length<8||password.length>128)return send(ws,'error',{message:'Use a 3–18 character username and password of at least 8 characters.'});
  if(m.type==='register'&&m.adult!==true)return send(ws,'error',{message:'Confirm that you are 18 or older.'});
  if(m.type==='register'&&m.termsAccepted!==true)return send(ws,'error',{message:'Please accept the Terms of Use and review the Privacy Notice.'});
  let u;if(m.type==='register'){try{const ph=await bcrypt.hash(password,12);const q=await pool.query('INSERT INTO duel_users(username,password_hash) VALUES($1,$2) RETURNING *',[username,ph]);u=q.rows[0]}catch(e){if(e.code==='23505')return send(ws,'error',{message:'That username is already taken.'});throw e}}
  else{const q=await pool.query('SELECT * FROM duel_users WHERE lower(username)=lower($1)',[username]);u=q.rows[0];if(!u||!(await bcrypt.compare(password,u.password_hash)))return send(ws,'error',{message:'Incorrect username or password.'})}
  const t=await issueSession(u.id);ws.user=u;send(ws,'authenticated',{token:t,profile:profile(u),ads:await adsFor(u.id)});return;
 }
 if(m.type==='auth'){const u=await getUser(m.token);if(!u)return send(ws,'error',{message:'Session expired. Please sign in again.'});ws.user=u;send(ws,'authenticated',{profile:profile(u),ads:await adsFor(u.id)});attachRoom(ws);return}
 if(m.type==='leaderboard'){send(ws,'leaderboard',{rows:await leaderboard()});return}
 if(m.type==='spectate'){const code=String(m.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r||r.players.length!==2)return send(ws,'error',{message:'Live table not found.'});if(r.players.some(p=>p.uid===uid))return send(ws,'error',{message:'You are already playing at this table.'});r.watchers=r.watchers||[];if(!r.watchers.includes(ws))r.watchers.push(ws);ws.spectating=code;send(ws,'room',{room:publicRoom(r),spectating:true});return}
 if(!ws.user)return send(ws,'error',{message:'Sign in first.'});
 const uid=String(ws.user.id);
 if(m.type==='profile'){const q=await pool.query('SELECT * FROM duel_users WHERE id=$1',[uid]);if(q.rows[0]){ws.user=q.rows[0];sendProfile(ws)}return}
 if(m.type==='ads'){send(ws,'ads',await adsFor(uid));return}
 if(m.type==='reward'){
  if(pendingDemoRewards.has(uid))return send(ws,'reward_error',{message:'Your reward is already processing.'});
  try{
   const current=await adsFor(uid);
   if(current.left<=0)return send(ws,'reward_error',{message:'You have used all five daily rewards.'});
   const reward={ws,timer:null};pendingDemoRewards.set(uid,reward);
   send(ws,'demo_ad_started',{duration:5,chips:300});
   reward.timer=setTimeout(async()=>{
    if(pendingDemoRewards.get(uid)!==reward)return;
    let db;
    try{
     db=await pool.connect();
     await db.query('BEGIN');
     const count=await db.query("SELECT COUNT(*)::int AS n FROM duel_ad_rewards WHERE user_id=$1 AND created_at>NOW()-INTERVAL '24 hours'",[uid]);
     if(Number(count.rows[0].n)>=5){await db.query('ROLLBACK');send(ws,'reward_error',{message:'You have used all five daily rewards.'});return;}
     const updated=await db.query('UPDATE duel_users SET bankroll=bankroll+300 WHERE id=$1 RETURNING *',[uid]);
     if(!updated.rows.length)throw Error('Player account not found.');
     const tid='demo-'+crypto.randomBytes(18).toString('hex');
     await db.query('INSERT INTO duel_ad_rewards(tid,user_id) VALUES($1,$2)',[tid,uid]);
     await db.query('COMMIT');
     if(ws.readyState===WebSocket.OPEN){ws.user=updated.rows[0];send(ws,'profile',{profile:profile(updated.rows[0])});send(ws,'demo_ad_complete',{chips:300});send(ws,'ads',await adsFor(uid));}
    }catch(e){
     if(db){try{await db.query('ROLLBACK')}catch{}}
     console.error('Demo reward failed',e);
     send(ws,'reward_error',{message:'The demo reward could not be credited. Please try again.'});
    }finally{
     if(db)db.release();
     if(pendingDemoRewards.get(uid)===reward)pendingDemoRewards.delete(uid);
    }
   },5000);
  }catch(e){pendingDemoRewards.delete(uid);console.error('Could not start demo reward',e);send(ws,'reward_error',{message:'The demo reward could not start. Please try again.'});}
  return;
 }
 if(m.type==='create'){
  if([...rooms.values()].some(r=>r.players.some(p=>p.uid===uid)))return send(ws,'error',{message:'Leave your current room first.'});
  const p={uid,name:ws.user.username,ws,cards:[],held:false};let c;do{c=code()}while(rooms.has(c));const r={code:c,players:[p],deck:shuffled(),phase:'waiting',turn:null};rooms.set(c,r);ws.roomCode=c;broadcast(r);return
 }
 if(m.type==='join'){
  if([...rooms.values()].some(x=>x.players.some(p=>p.uid===uid)))return send(ws,'error',{message:'Leave your current room first.'});const code=String(m.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);if(!r||r.players.length!==1||r.phase!=='waiting')return send(ws,'error',{message:'Room not found or already full.'});
  if(r.players.some(p=>p.uid===uid))return send(ws,'error',{message:'You created this room.'});
  const p={uid,name:ws.user.username,ws,cards:[],held:false};r.players.push(p);
  if(!(await startMatch(r,r.players[0],p))){r.players.pop();ws.roomCode=null;broadcast(r)}
  return
 }
 if(m.type==='quickmatch'){
  if(findRoom(ws))return send(ws,'error',{message:'Leave your current room first.'});
  if(Number(ws.user.bankroll)<150)return send(ws,'error',{message:'You need at least 150 chips for the entry and opening cards.'});
  const old=queue.findIndex(x=>x.uid===uid);if(old>=0)return send(ws,'error',{message:'Already searching.'});
  const opponent=queue.find(x=>x.ws.readyState===WebSocket.OPEN&&String(x.uid)!==uid);
  if(opponent){removeQueue(opponent.uid);const p={uid,name:ws.user.username,ws,cards:[],held:false};await newRoom(opponent,p)}
  else{const entry={uid,name:ws.user.username,ws,cards:[],held:false};queue.push(entry);send(ws,'error',{message:'Searching for an opponent… AI opponent will join if nobody is available.'});entry.timer=setTimeout(async()=>{if(!queue.includes(entry))return;removeQueue(uid);if(ws.readyState!==WebSocket.OPEN||findRoom(ws))return;const bot={uid:'bot-'+crypto.randomBytes(8).toString('hex'),name:'Dealer AI',ws:null,bot:true,cards:[],held:false};await newRoom(entry,bot)},1200)}return
 }
 if(m.type==='action'){await action(ws,m);return}
 if(m.type==='leave'){if(ws.spectating){const watched=rooms.get(ws.spectating);if(watched?.watchers)watched.watchers=watched.watchers.filter(x=>x!==ws);ws.spectating=null;send(ws,'left');return}await leave(ws);ws.roomCode=null;return}
 if(m.type==='rematch'){const r=findRoom(ws);if(!r||r.phase!=='settled')return send(ws,'error',{message:'No finished duel to rematch.'});if(r.players.length!==2||r.players.some(p=>!p.bot&&(!p.ws||p.ws.readyState!==WebSocket.OPEN)))return send(ws,'error',{message:'Both players must still be connected.'});if(r.botTimer){clearTimeout(r.botTimer);r.botTimer=null;}r.result=null;r.phase='waiting';const ok=await startMatch(r,r.players[0],r.players[1]);if(!ok)r.phase='settled';return}
}
wss.on('connection',ws=>{ws.on('message',raw=>{let m;try{m=JSON.parse(raw.toString())}catch{return}handle(ws,m).catch(e=>{console.error(e);send(ws,'error',{message:'Server error. Please try again.'})})});ws.on('close',()=>{if(ws.spectating){const watched=rooms.get(ws.spectating);if(watched?.watchers)watched.watchers=watched.watchers.filter(x=>x!==ws);ws.spectating=null}if(!ws.user)return;removeQueue(String(ws.user.id));const r=findRoom(ws);if(r&&r.phase==='play'){const p=r.players.find(x=>x.uid===String(ws.user.id));if(p&&p.ws===ws)p.ws=null;}else if(r){r.players=r.players.filter(p=>p.uid!==String(ws.user.id));if(!r.players.length)rooms.delete(r.code);else broadcast(r)}})});
init().then(()=>server.listen(PORT,()=>console.log('ChickJack Duel listening on '+PORT))).catch(e=>{console.error('Database initialization failed',e);process.exit(1)});
