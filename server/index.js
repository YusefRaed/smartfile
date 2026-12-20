import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { rateLimit } from 'express-rate-limit';
import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { historyFor, FAILED_HOURS, EDITOR, editorUnlimited } from './limits.js';
import { validateEmail, validatePassword, validateJob, safeEqual, checkSecrets, setupLimit, FEEDBACK_CATEGORIES } from './validators.js';

const { Pool } = pg;
const cfg = checkSecrets(process.env);
cfg.warnings.forEach(w => console.warn('WARNING:', w));
if (cfg.fatal.length) { cfg.fatal.forEach(m => console.error(m)); process.exit(1); }
const MAX_SETUP = setupLimit(process.env);
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }, max: 10, idleTimeoutMillis: 30000, connectionTimeoutMillis: 20000 });
// Neon closes idle connections and scales to zero; without this handler an idle drop would crash the process.
pool.on('error', (err) => console.error('PostgreSQL pool error (connection will be replaced):', err.message));
const app = express();
app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' }, contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", "'wasm-unsafe-eval'"], workerSrc: ["'self'", 'blob:'], imgSrc: ["'self'", 'data:', 'blob:'], styleSrc: ["'self'", "'unsafe-inline'"], connectSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"], frameAncestors: ["'none'"] } } }));
// Smaller downloads: gzip/brotli for text files. Optional, so the site still starts if the package is not installed yet.
try { const { default: compression } = await import('compression'); app.use(compression()); } catch { console.log('Tip: run "npm install" to turn on response compression (faster page loads).'); }
if (process.env.CORS_ORIGIN) app.use(cors({ origin: process.env.CORS_ORIGIN.split(',').map(x=>x.trim()) }));
app.use(express.json({ limit: '35mb' }));
app.use('/api', rateLimit({ windowMs: 60*1000, limit: 300, standardHeaders: true, legacyHeaders: false }));
app.use('/api/auth', rateLimit({ windowMs: 15*60*1000, limit: 30, standardHeaders: true, legacyHeaders: false }));
const q = (sql, params=[]) => pool.query(sql, params);
const now = () => new Date().toISOString();
const cleanUser = ({password_hash, ...u}) => u;
const fail = (res, status, message) => res.status(status).json({error: message});
const asyncRoute = fn => (req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
async function audit(action, actor, type=null, id=null, detail=null) { await q('INSERT INTO audit_logs(actor_id,actor_email,action,target_type,target_id,detail) VALUES($1,$2,$3,$4,$5,$6)',[actor?.id??null,actor?.email??null,action,type,id,detail?String(detail).slice(0,500):null]); }
async function activeSub(userId) {
 const r=await q(`SELECT s.*, row_to_json(p) AS plan FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.user_id=$1 AND s.status IN ('active','cancelled') AND s.expires_at>NOW() ORDER BY s.expires_at DESC LIMIT 1`,[userId]); return r.rows[0]||null;
}
async function refreshRole(user) {
 if(user.role==='admin') return user;
 const sub=await activeSub(user.id); const role=sub?'vip':'user';
 if(user.role!==role) { const r=await q('UPDATE users SET role=$1 WHERE id=$2 RETURNING *',[role,user.id]); user=r.rows[0]; }
 return user;
}
async function auth(req,res,next) {
 try {
  const token=(req.headers.authorization||'').replace(/^Bearer\s+/i,''); if(!token) return fail(res,401,'Authentication required.');
  const p=jwt.verify(token,process.env.JWT_SECRET); if(p.type!=='access') return fail(res,401,'Invalid access token.');
  const session=await q('SELECT id FROM auth_sessions WHERE refresh_jti=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>NOW()',[p.sid,p.sub]); if(!session.rowCount) return fail(res,401,'Session expired. Please log in again.');
  const r=await q('SELECT * FROM users WHERE id=$1 AND is_active=TRUE',[p.sub]); if(!r.rowCount) return fail(res,401,'Account not found or disabled.');
  req.user=await refreshRole(r.rows[0]); next();
 } catch { return fail(res,401,'Session expired. Please log in again.'); }
}
const admin=(req,res,next)=>req.user?.role==='admin'?next():fail(res,403,'Admin permission required.');
function tokenPair(user) {
 const jti=crypto.randomUUID();
 const access=jwt.sign({sub:String(user.id),type:'access',sid:jti},process.env.JWT_SECRET,{expiresIn:'30m'}); const refresh=jwt.sign({sub:String(user.id),type:'refresh',jti},process.env.JWT_SECRET,{expiresIn:'7d'});
 return {access,refresh,jti};
}
async function sessionFor(user) { const t=tokenPair(user); await q('INSERT INTO auth_sessions(user_id,refresh_jti,expires_at) VALUES($1,$2,NOW()+INTERVAL \'7 days\')',[user.id,t.jti]); return {access:t.access,refresh:t.refresh}; }
async function requireAuth(req,res,next){return auth(req,res,next)}
app.get('/api/health',asyncRoute(async(req,res)=>{await q('SELECT 1');res.json({ok:true,database:'connected'});}));
app.post('/api/auth/register',asyncRoute(async(req,res)=>{
 const ev=validateEmail(req.body.email), pv=validatePassword(req.body.password);
 if(ev.error) return fail(res,400,ev.error); if(pv.error) return fail(res,400,pv.error);
 const email=ev.value, password=pv.value;
 try { const hash=await bcrypt.hash(password,12); const r=await q('INSERT INTO users(email,password_hash) VALUES($1,$2) RETURNING *',[email,hash]); const u=r.rows[0]; await audit('auth.register',u,'user',u.id); res.status(201).json({user:cleanUser(u),tokens:await sessionFor(u)}); }
 catch(e){if(e.code==='23505')return fail(res,409,'That email is already registered.');throw e;}
}));
app.post('/api/auth/login',asyncRoute(async(req,res)=>{
 const email=String(req.body.email||'').trim().toLowerCase(), password=String(req.body.password||'');
 const r=await q('SELECT * FROM users WHERE email=$1',[email]); const u=r.rows[0]; const valid=await bcrypt.compare(password,u?.password_hash||'$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinvalid');
 if(!u||!valid){await audit('auth.login_failed',null,'user',null,'email='+email.slice(0,100));return fail(res,401,'Invalid email or password.');}
 if(!u.is_active)return fail(res,403,'This account has been disabled.');
 u.last_login_at=now(); const saved=await q('UPDATE users SET last_login_at=NOW() WHERE id=$1 RETURNING *',[u.id]); const user=await refreshRole(saved.rows[0]); await audit('auth.login',user,'user',user.id); res.json({user:cleanUser(user),tokens:await sessionFor(user)});
}));
app.post('/api/auth/refresh',asyncRoute(async(req,res)=>{
 try {const p=jwt.verify(String(req.body.refresh||''),process.env.JWT_SECRET); if(p.type!=='refresh')return fail(res,401,'Invalid refresh token.'); const s=await q('SELECT * FROM auth_sessions WHERE refresh_jti=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>NOW()',[p.jti,p.sub]); if(!s.rowCount)return fail(res,401,'Session expired.'); const u=(await q('SELECT * FROM users WHERE id=$1 AND is_active=TRUE',[p.sub])).rows[0]; if(!u)return fail(res,401,'Account disabled.'); await q('UPDATE auth_sessions SET revoked_at=NOW() WHERE id=$1',[s.rows[0].id]); res.json({tokens:await sessionFor(await refreshRole(u))});}catch{return fail(res,401,'Session expired.');}
}));
app.post('/api/auth/logout',auth,asyncRoute(async(req,res)=>{const t=String(req.body.refresh||'');try{const p=jwt.verify(t,process.env.JWT_SECRET);if(p.jti)await q('UPDATE auth_sessions SET revoked_at=NOW() WHERE refresh_jti=$1 AND user_id=$2',[p.jti,req.user.id]);}catch{} await audit('auth.logout',req.user,'user',req.user.id);res.json({ok:true});}));
app.get('/api/auth/me',auth,asyncRoute(async(req,res)=>{const sub=await activeSub(req.user.id);const role=await refreshRole(req.user);const limits=role.role==='vip'||role.role==='admin'?{max_mb:25,history_limit:50,history_hours:null,ocr_pages:50}:{max_mb:10,history_limit:2,history_hours:48,ocr_pages:10};res.json({user:cleanUser(role),limits,subscription:sub});}));
app.get('/api/auth/admin-count',asyncRoute(async(req,res)=>{const r=await q("SELECT COUNT(*)::int AS count FROM users WHERE role='admin' AND is_active=TRUE");res.json({count:r.rows[0].count,max:MAX_SETUP,setup_enabled:!!process.env.SETUP_KEY});}));
app.post('/api/auth/setup-admin',asyncRoute(async(req,res)=>{
 if(!process.env.SETUP_KEY)return fail(res,503,'Admin setup is disabled. Set SETUP_KEY in the server environment and restart.');
 const c=await q("SELECT COUNT(*)::int AS count FROM users WHERE role='admin' AND is_active=TRUE");if(c.rows[0].count>=MAX_SETUP)return fail(res,403,'Setup is locked.');
 if(!safeEqual(req.body.setup_key,process.env.SETUP_KEY)){await audit('setup.bad_key',null,'user',null,'ip='+req.ip);return fail(res,403,'Invalid setup key.');}
 const ev=validateEmail(req.body.email),pv=validatePassword(req.body.password);if(ev.error)return fail(res,400,ev.error);if(pv.error)return fail(res,400,pv.error);
 try{const r=await q("INSERT INTO users(email,password_hash,role) VALUES($1,$2,'admin') RETURNING *",[ev.value,await bcrypt.hash(pv.value,12)]);await audit('setup.create_admin',r.rows[0],'user',r.rows[0].id);res.status(201).json({user:cleanUser(r.rows[0])});}catch(e){if(e.code==='23505')return fail(res,409,'That email is already registered.');throw e;}
}));
app.get('/api/plans',asyncRoute(async(req,res)=>{res.json((await q('SELECT * FROM plans WHERE is_active=TRUE ORDER BY price_cents')).rows);}));
app.get('/api/billing',auth,asyncRoute(async(req,res)=>{const sub=await activeSub(req.user.id);const payments=await q('SELECT * FROM payments WHERE user_id=$1 ORDER BY id DESC LIMIT 10',[req.user.id]);res.json({subscription:sub,payments:payments.rows});}));
app.post('/api/billing/checkout',auth,asyncRoute(async(req,res)=>{const p=(await q('SELECT * FROM plans WHERE code=$1 AND is_active=TRUE',[req.body.code])).rows[0];if(!p)return fail(res,400,'Unknown plan.');const c=await activeSub(req.user.id);const start=c&&new Date(c.expires_at)>new Date()?new Date(c.expires_at):new Date();const expires=new Date(start.getTime()+p.duration_days*86400000);const s=await q("INSERT INTO subscriptions(user_id,plan_id,status,started_at,expires_at) VALUES($1,$2,'active',NOW(),$3) RETURNING *",[req.user.id,p.id,expires]);const sub=s.rows[0];await q("INSERT INTO payments(user_id,subscription_id,amount_cents,currency,status,provider,provider_ref) VALUES($1,$2,$3,$4,'succeeded','demo',$5)",[req.user.id,sub.id,p.price_cents,p.currency,'DEMO-'+crypto.randomUUID().slice(0,12)]);await audit('billing.checkout',req.user,'subscription',sub.id,'plan='+p.code);const user=await refreshRole(req.user);res.json({subscription:{...sub,plan:p},role:user.role});}));
app.post('/api/billing/cancel',auth,asyncRoute(async(req,res)=>{const r=await q("UPDATE subscriptions SET status='cancelled',cancelled_at=NOW() WHERE user_id=$1 AND status='active' RETURNING id",[req.user.id]);if(!r.rowCount)return fail(res,400,'No active subscription to cancel.');await audit('billing.cancel',req.user,'subscription',r.rows[0].id);res.json({message:'Subscription cancelled. VIP stays active until it expires.',subscription:await activeSub(req.user.id)});}));
// ----- History rules: free = last 2 files for 48 hours, VIP/admin = last 50 files (see server/limits.js) -----
async function enforceHistory(userId,role){
 const {files,hours}=historyFor(role);
 if(hours)await q('UPDATE jobs SET file_available=FALSE,output_data=NULL WHERE user_id=$1 AND file_available AND created_at<NOW()-make_interval(hours=>$2::int)',[userId,hours]);
 const old=await q('SELECT id FROM jobs WHERE user_id=$1 AND file_available ORDER BY id DESC OFFSET $2',[userId,files]);
 if(old.rowCount)await q('UPDATE jobs SET file_available=FALSE,output_data=NULL WHERE id=ANY($1::bigint[])',[old.rows.map(x=>x.id)]);
}
// Deletes the stored files of free users once they are older than 48 hours, even if the owner never comes back.
async function purgeExpiredFiles(){
 const r=await q("UPDATE jobs j SET file_available=FALSE,output_data=NULL FROM users u WHERE u.id=j.user_id AND u.role NOT IN ('vip','admin') AND j.file_available AND j.created_at<NOW()-make_interval(hours=>$1::int)",[historyFor('user').hours]);
 if(r.rowCount)console.log(`History cleanup: removed ${r.rowCount} expired file(s).`);
}
// ----- PDF Editor: free "Edit text" allowance (30 characters per period), kept per account so a reload cannot reset it -----
const FRESH="(edit_chars_since IS NULL"+(EDITOR.resetHours?" OR edit_chars_since<NOW()-make_interval(hours=>"+Number(EDITOR.resetHours)+")":"")+")";
async function editBudget(user){
 if(editorUnlimited(user.role))return {unlimited:true,limit:null,used:0,left:null,resets_at:null};
 const r=await q(`SELECT CASE WHEN ${FRESH} THEN 0 ELSE edit_chars_used END AS used, edit_chars_since FROM users WHERE id=$1`,[user.id]);
 const used=r.rows[0]?.used||0,since=r.rows[0]?.edit_chars_since;
 const resets=EDITOR.resetHours&&since&&used>0?new Date(new Date(since).getTime()+EDITOR.resetHours*3600000).toISOString():null;
 return {unlimited:false,limit:EDITOR.freeChars,used,left:Math.max(0,EDITOR.freeChars-used),resets_at:resets};
}
app.get('/api/editor/budget',auth,asyncRoute(async(req,res)=>res.json(await editBudget(req.user))));
app.post('/api/editor/budget',auth,asyncRoute(async(req,res)=>{
 if(editorUnlimited(req.user.role))return res.json(await editBudget(req.user));
 const n=Math.floor(Number(req.body?.chars));
 if(!(n>=1&&n<=500))return fail(res,400,'Invalid character count.');
 const r=await q(`UPDATE users SET edit_chars_used=(CASE WHEN ${FRESH} THEN 0 ELSE edit_chars_used END)+$1, edit_chars_since=CASE WHEN ${FRESH} THEN NOW() ELSE edit_chars_since END WHERE id=$2 AND (CASE WHEN ${FRESH} THEN 0 ELSE edit_chars_used END)+$1<=$3 RETURNING id`,[n,req.user.id,EDITOR.freeChars]);
 if(!r.rowCount)return res.status(409).json({error:'The free editing allowance is used up. VIP has no limit.',...await editBudget(req.user)});
 res.json(await editBudget(req.user));
}));
app.post('/api/jobs',auth,asyncRoute(async(req,res)=>{
 const {file_name,format,size_bytes,operation,options={},output_base64,output_format,download_name,error_message}=req.body;
 const vip=['vip','admin'].includes(req.user.role), max=vip?25:10;
 const bad=validateJob({operation,format,options,size_bytes},max);if(bad)return fail(res,bad.status,bad.message);
 const recent=await q("SELECT COUNT(*)::int AS n FROM jobs WHERE user_id=$1 AND created_at>NOW()-INTERVAL '1 hour'",[req.user.id]);if(recent.rows[0].n>=120)return fail(res,429,'Too many operations this hour.');
 const u=await q('INSERT INTO uploaded_files(user_id,original_name,format,size_bytes) VALUES($1,$2,$3,$4) RETURNING id',[req.user.id,String(file_name||'file').slice(0,200),format,size_bytes]);
 const output=output_base64?Buffer.from(output_base64,'base64'):null; const status=error_message?'failed':'completed';
 const j=await q(`INSERT INTO jobs(user_id,uploaded_file_id,operation,options,input_format,output_format,input_size,output_size,download_name,status,error_message,file_available,output_data,completed_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW()) RETURNING id, user_id, uploaded_file_id, operation, options, input_format, output_format, input_size, output_size, download_name, status, error_message, file_available, created_at, completed_at`,[req.user.id,u.rows[0].id,operation,options,format,output_format||format,size_bytes,output?.length||null,download_name||null,status,error_message?String(error_message).slice(0,300):null,!!output,output]);
 await enforceHistory(req.user.id,req.user.role);
 res.status(201).json({job:{...j.rows[0],file_name},message:error_message?null:'File processed successfully.',error:error_message||null});
}));
app.get('/api/jobs',auth,asyncRoute(async(req,res)=>{const page=Math.max(1,Number(req.query.page)||1),per=Math.min(50,Math.max(1,Number(req.query.perPage)||10));const vals=[req.user.id];let where='j.user_id=$1';{const {files,hours}=historyFor(req.user.role);where+=` AND (j.id IN (SELECT id FROM jobs WHERE user_id=$1 AND status='completed'${hours?` AND created_at>NOW()-INTERVAL '${Number(hours)} hours'`:''} ORDER BY id DESC LIMIT ${Number(files)}) OR (j.status<>'completed' AND j.created_at>NOW()-INTERVAL '${Number(FAILED_HOURS)} hours'))`;}if(req.query.q){vals.push('%'+String(req.query.q).slice(0,100)+'%');where+=` AND f.original_name ILIKE $${vals.length}`;}if(req.query.operation){vals.push(req.query.operation);where+=` AND j.operation=$${vals.length}`;}if(req.query.status){vals.push(req.query.status);where+=` AND j.status=$${vals.length}`;}if(req.query.date_from){vals.push(req.query.date_from);where+=` AND j.created_at >= $${vals.length}::date`;}if(req.query.date_to){vals.push(req.query.date_to);where+=` AND j.created_at < ($${vals.length}::date + INTERVAL '1 day')`;}const sort={oldest:'j.id ASC',largest:'j.input_size DESC',smallest:'j.input_size ASC'}[req.query.sort]||'j.id DESC';const count=await q(`SELECT COUNT(*)::int AS total FROM jobs j LEFT JOIN uploaded_files f ON f.id=j.uploaded_file_id WHERE ${where}`,vals);const data=await q(`SELECT j.id,j.user_id,j.uploaded_file_id,j.operation,j.options,j.input_format,j.output_format,j.input_size,j.output_size,j.download_name,j.status,j.error_message,j.file_available,j.created_at,j.completed_at,f.original_name AS file_name FROM jobs j LEFT JOIN uploaded_files f ON f.id=j.uploaded_file_id WHERE ${where} ORDER BY ${sort} LIMIT $${vals.length+1} OFFSET $${vals.length+2}`,[...vals,per,(page-1)*per]);res.json({items:data.rows,total:count.rows[0].total,page,perPage:per,totalPages:Math.ceil(count.rows[0].total/per)});}));
app.get('/api/jobs/:id/download',auth,asyncRoute(async(req,res)=>{const r=await q('SELECT output_data,download_name,output_format,file_available,status,created_at FROM jobs WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);const j=r.rows[0];if(!j||j.status!=='completed')return fail(res,404,'File not found.');{const {hours}=historyFor(req.user.role);if(hours&&Date.now()-new Date(j.created_at).getTime()>hours*3600000)return fail(res,410,`This file was deleted automatically after ${hours} hours. VIP keeps your last 50 files.`);}if(!j.file_available||!j.output_data)return fail(res,410,'This file is no longer available.');const mime={pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',zip:'application/zip',png:'image/png',jpg:'image/jpeg'}[j.output_format]||'application/octet-stream';res.setHeader('Content-Type',mime);res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(j.download_name||'download')}`);res.send(j.output_data);}));
app.delete('/api/jobs/:id',auth,asyncRoute(async(req,res)=>{const r=await q('DELETE FROM jobs WHERE id=$1 AND user_id=$2 RETURNING uploaded_file_id',[req.params.id,req.user.id]);if(!r.rowCount)return fail(res,404,'Not found.');if(r.rows[0].uploaded_file_id)await q('DELETE FROM uploaded_files WHERE id=$1',[r.rows[0].uploaded_file_id]);res.json({ok:true});}));
app.post('/api/feedback',auth,asyncRoute(async(req,res)=>{const category=String(req.body.category||''),message=String(req.body.message||'').trim();if(!FEEDBACK_CATEGORIES.includes(category))return fail(res,400,'Choose a category.');if(message.length<10||message.length>2000)return fail(res,400,'Message must be 10 to 2000 characters.');const c=await q("SELECT COUNT(*)::int AS n FROM feedback WHERE user_id=$1 AND created_at>NOW()-INTERVAL '1 hour'",[req.user.id]);if(c.rows[0].n>=5)return fail(res,429,'You sent several messages recently.');const r=await q('INSERT INTO feedback(user_id,category,message) VALUES($1,$2,$3) RETURNING id',[req.user.id,category,message]);await audit('feedback.create',req.user,'feedback',r.rows[0].id);res.status(201).json({message:'Thanks, your message was sent to the admins.'});}));
app.get('/api/admin/feedback',auth,admin,asyncRoute(async(req,res)=>{const page=Math.max(1,Number(req.query.page)||1),per=10,vals=[];let w='TRUE';for(const [k,col] of [['q','(f.message ILIKE ? OR u.email ILIKE ?)'],['category','f.category=?'],['status','f.status=?']])if(req.query[k]){if(k==='q'){vals.push('%'+req.query.q+'%','%'+req.query.q+'%');w+=` AND (f.message ILIKE $${vals.length-1} OR u.email ILIKE $${vals.length})`;}else{vals.push(req.query[k]);w+=` AND ${col.split('=')[0]}=$${vals.length}`;}}const order=req.query.sort==='oldest'?'ASC':'DESC';const count=await q(`SELECT COUNT(*)::int AS total FROM feedback f JOIN users u ON u.id=f.user_id WHERE ${w}`,vals);const data=await q(`SELECT f.*,u.email AS user_email,ru.email AS resolved_by FROM feedback f JOIN users u ON u.id=f.user_id LEFT JOIN users ru ON ru.id=f.resolved_by_id WHERE ${w} ORDER BY f.id ${order} LIMIT ${per} OFFSET ${(page-1)*per}`,vals);res.json({items:data.rows,total:count.rows[0].total,page,perPage:per,totalPages:Math.ceil(count.rows[0].total/per)});}));
app.patch('/api/admin/feedback/:id',auth,admin,asyncRoute(async(req,res)=>{const old=(await q('SELECT * FROM feedback WHERE id=$1',[req.params.id])).rows[0];if(!old)return fail(res,404,'Not found.');const {status,admin_note}=req.body;if(status!==undefined){const allowed={open:['in_progress','resolved'],in_progress:['open','resolved'],resolved:['open']};if(status!==old.status&&!(allowed[old.status]||[]).includes(status))return fail(res,400,`Cannot change status from ${old.status} to ${status}.`);}if(admin_note!==undefined&&String(admin_note).length>1000)return fail(res,400,'Note is too long (max 1000).');const r=await q('UPDATE feedback SET status=COALESCE($1,status),admin_note=CASE WHEN $2 THEN $3 ELSE admin_note END,resolved_by_id=CASE WHEN $1=\'resolved\' THEN $4 WHEN $1 IS NOT NULL THEN NULL ELSE resolved_by_id END,updated_at=NOW() WHERE id=$5 RETURNING *',[status??null,admin_note!==undefined,admin_note?String(admin_note).trim()||null:null,req.user.id,req.params.id]);if(status!==undefined)await audit('feedback.status',req.user,'feedback',req.params.id,'status='+status);if(admin_note!==undefined)await audit('feedback.note',req.user,'feedback',req.params.id);const row=r.rows[0];const u=await q('SELECT email FROM users WHERE id=$1',[row.user_id]);const ru=row.resolved_by_id?await q('SELECT email FROM users WHERE id=$1',[row.resolved_by_id]):{rows:[]};res.json({...row,user_email:u.rows[0]?.email,resolved_by:ru.rows[0]?.email||null});}));
app.delete('/api/admin/feedback/:id',auth,admin,asyncRoute(async(req,res)=>{const r=await q('DELETE FROM feedback WHERE id=$1 RETURNING id',[req.params.id]);if(!r.rowCount)return fail(res,404,'Not found.');await audit('feedback.delete',req.user,'feedback',req.params.id);res.json({ok:true});}));
app.get('/api/admin/users',auth,admin,asyncRoute(async(req,res)=>{const page=Math.max(1,Number(req.query.page)||1),per=10,vals=[];let w='TRUE';if(req.query.q){vals.push('%'+req.query.q+'%');w+=` AND email ILIKE $${vals.length}`;}if(req.query.role){vals.push(req.query.role);w+=` AND role=$${vals.length}`;}if(['true','false'].includes(req.query.active)){vals.push(req.query.active==='true');w+=` AND is_active=$${vals.length}`;}const c=await q(`SELECT COUNT(*)::int AS total FROM users WHERE ${w}`,vals);const r=await q(`SELECT id,email,role,is_active,created_at,last_login_at FROM users WHERE ${w} ORDER BY id DESC LIMIT ${per} OFFSET ${(page-1)*per}`,vals);res.json({items:r.rows,total:c.rows[0].total,page,perPage:per,totalPages:Math.ceil(c.rows[0].total/per)});}));
app.patch('/api/admin/users/:id',auth,admin,asyncRoute(async(req,res)=>{const id=Number(req.params.id);if(id===req.user.id)return fail(res,400,'You cannot change your own account here.');const t=(await q('SELECT * FROM users WHERE id=$1',[id])).rows[0];if(!t)return fail(res,404,'Not found.');const {role,is_active}=req.body;if(role!==undefined&&!['user','admin'].includes(role))return fail(res,400,'Role can only be user or admin. VIP comes from a subscription.');if(is_active!==undefined&&typeof is_active!=='boolean')return fail(res,400,'is_active must be true or false.');if(t.role==='admin'&&t.is_active&&(role==='user'||is_active===false)){const c=await q("SELECT COUNT(*)::int AS n FROM users WHERE role='admin' AND is_active=TRUE");if(c.rows[0].n<=1)return fail(res,400,'At least one active admin is required.');}const r=await q('UPDATE users SET role=COALESCE($1,role),is_active=COALESCE($2,is_active) WHERE id=$3 RETURNING id,email,role,is_active,created_at,last_login_at',[role??null,is_active??null,id]);await audit('admin.user_update',req.user,'user',id,JSON.stringify(req.body));res.json(r.rows[0]);}));
app.get('/api/admin/audit',auth,admin,asyncRoute(async(req,res)=>{const page=Math.max(1,Number(req.query.page)||1),per=15,vals=[];let w='TRUE';if(req.query.q){vals.push('%'+req.query.q+'%');w+=` AND (action ILIKE $1 OR actor_email ILIKE $1)`;}const c=await q(`SELECT COUNT(*)::int AS total FROM audit_logs WHERE ${w}`,vals);const r=await q(`SELECT * FROM audit_logs WHERE ${w} ORDER BY id DESC LIMIT ${per} OFFSET ${(page-1)*per}`,vals);res.json({items:r.rows,total:c.rows[0].total,page,perPage:per,totalPages:Math.ceil(c.rows[0].total/per)});}));
app.get('/api/stats/user',auth,asyncRoute(async(req,res)=>{const r=await q('SELECT operation,status,input_size,output_size,created_at FROM jobs WHERE user_id=$1',[req.user.id]);const rows=r.rows, tally=k=>Object.entries(rows.reduce((a,x)=>(a[x[k]]=(a[x[k]]||0)+1,a),{})).map(([key,count])=>({[k]:key,count}));const days={};for(const x of rows){const d=new Date(x.created_at).toISOString().slice(0,10);days[d]=(days[d]||0)+1;}const per_day=[];for(let i=13;i>=0;i--){const d=new Date(Date.now()-i*86400000).toISOString().slice(0,10);per_day.push({date:d,count:days[d]||0});}res.json({totals:{jobs:rows.length,completed:rows.filter(x=>x.status==='completed').length,failed:rows.filter(x=>x.status==='failed').length,bytes_saved:rows.filter(x=>x.operation==='compress'&&x.status==='completed').reduce((s,x)=>s+Math.max(0,Number(x.input_size)-Number(x.output_size||x.input_size)),0),bytes_processed:rows.reduce((s,x)=>s+Number(x.input_size),0)},by_operation:tally('operation'),per_day});}));
app.get('/api/stats/admin',auth,admin,asyncRoute(async(req,res)=>{
 // Aggregates are computed in SQL so large tables (and stored file data) are never loaded into memory.
 const perDay=t=>q(`SELECT to_char(d::date,'YYYY-MM-DD') AS date, COALESCE(c.n,0)::int AS count FROM generate_series(CURRENT_DATE-13,CURRENT_DATE,'1 day') d LEFT JOIN (SELECT created_at::date AS day, COUNT(*) AS n FROM ${t} WHERE created_at>=CURRENT_DATE-13 GROUP BY 1) c ON c.day=d::date ORDER BY d`);
 const group=(t,col)=>q(`SELECT ${col} AS ${col}, COUNT(*)::int AS count FROM ${t} GROUP BY ${col} ORDER BY ${col}`);
 const [tot,roles,ops,fb,su,ju]=await Promise.all([
  q(`SELECT (SELECT COUNT(*) FROM users)::int AS users,(SELECT COUNT(*) FROM subscriptions WHERE status IN ('active','cancelled') AND expires_at>NOW())::int AS active_subscriptions,(SELECT COUNT(*) FROM jobs)::int AS jobs,(SELECT COUNT(*) FROM jobs WHERE status='completed')::int AS completed,(SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE status='succeeded')::int AS revenue_cents,(SELECT COUNT(*) FROM feedback WHERE status IN ('open','in_progress'))::int AS open_feedback`),
  group('users','role'),group('jobs','operation'),group('feedback','status'),perDay('users'),perDay('jobs')]);
 const t=tot.rows[0];
 res.json({totals:{users:t.users,active_subscriptions:t.active_subscriptions,jobs:t.jobs,success_rate:t.jobs?Math.round(t.completed*100/t.jobs):null,revenue_cents:t.revenue_cents,open_feedback:t.open_feedback},users_by_role:roles.rows,jobs_by_operation:ops.rows,feedback_by_status:fb.rows,signups_per_day:su.rows,jobs_per_day:ju.rows});
}));
const __dirname=path.dirname(fileURLToPath(import.meta.url));const root=path.resolve(__dirname,'..');
app.use(['/server','/tests','/docs','/node_modules','/README.md','/package.json','/package-lock.json','/render.yaml'], (req,res)=>res.sendStatus(404));
// Caching: the big libraries (pdf.js, OCR, zip, Excel) change rarely, so browsers keep them for a week. Pages always revalidate.
app.use(express.static(root,{extensions:['html'], dotfiles:'deny', index:'index.html', setHeaders:(res,file)=>{ const f=file.replace(/\\/g,'/'); if(f.includes('/libs/')) res.setHeader('Cache-Control','public, max-age=604800'); else if(f.endsWith('.html')) res.setHeader('Cache-Control','no-cache'); }}));
app.use((err,req,res,next)=>{console.error(err);if(res.headersSent)return next(err);res.status(500).json({error:process.env.NODE_ENV==='production'?'Server error.':err.message||'Server error.'});});
const port=Number(process.env.PORT)||3000;
async function startDb(){
 // Neon computes scale to zero, so the first connection after idle time can fail or be slow: retry a few times.
 for(let attempt=1;;attempt++){try{await q('SELECT 1');return;}catch(e){if(attempt>=4)throw e;console.warn(`Database not ready (attempt ${attempt}): ${e.message}. Retrying...`);await new Promise(r=>setTimeout(r,2500*attempt));}}
}
try { await startDb(); const schema=await fs.readFile(path.join(__dirname,'schema.sql'),'utf8'); await pool.query(schema); await purgeExpiredFiles().catch(e=>console.warn('History cleanup failed:',e.message)); setInterval(()=>purgeExpiredFiles().catch(e=>console.warn('History cleanup failed:',e.message)),10*60*1000).unref(); app.listen(port,()=>console.log(`SmartFile running on port ${port}`)); }
catch(e){console.error('Database startup failed:',e.message);process.exit(1);}
