const express=require('express');
const session=require('express-session');
const SQLiteStore=require('connect-sqlite3')(session);
const Database=require('better-sqlite3');
const bcrypt=require('bcryptjs');
const helmet=require('helmet');
const rateLimit=require('express-rate-limit');
const path=require('path');
const {YoutubeTranscript}=require('youtube-transcript');
const fs=require('fs');
require('dotenv').config();
const app=express();
const PORT=Number(process.env.PORT||3000);
if(process.env.NODE_ENV==='production'&&(!process.env.SESSION_SECRET||process.env.SESSION_SECRET.length<32)){throw new Error('Set a unique SESSION_SECRET of at least 32 characters in production.');}
const dataDir=process.env.DATA_DIR||path.join(__dirname,'..','tubenotes-ai-data');fs.mkdirSync(dataDir,{recursive:true});
const db=new Database(path.join(dataDir,'tubenotes.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
const insertUser=db.prepare('INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)');
if(process.env.DEVELOPER_EMAIL&&process.env.DEVELOPER_PASSWORD){const email=process.env.DEVELOPER_EMAIL.trim().toLowerCase();const exists=db.prepare('SELECT id FROM users WHERE email=?').get(email);if(!exists){const hash=bcrypt.hashSync(process.env.DEVELOPER_PASSWORD,12);insertUser.run('TubeNotes Developer',email,hash,'developer');console.log('Provisioned initial developer account:',email);}}
app.disable('x-powered-by');app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'","'unsafe-inline'","https://fonts.googleapis.com"],fontSrc:["'self'","https://fonts.gstatic.com"],imgSrc:["'self'","data:","https://img.youtube.com"],connectSrc:["'self'"],objectSrc:["'none'"],upgradeInsecureRequests:process.env.NODE_ENV==='production'?[]:null}}}));
app.use(express.json({limit:'20kb'}));
app.use(session({store:new SQLiteStore({db:'sessions.sqlite',dir:dataDir}),secret:process.env.SESSION_SECRET||'development-only-change-this-secret',resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',maxAge:1000*60*60*8}}));
const authLimiter=rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:'draft-7',legacyHeaders:false,message:{error:'Too many attempts. Please wait 15 minutes and try again.'}});
const normalizeEmail=e=>String(e||'').trim().toLowerCase();
const publicUser=u=>({id:u.id,name:u.name,email:u.email,role:u.role,createdAt:u.created_at});
const requireAuth=(req,res,next)=>req.session.user?next():res.status(401).json({error:'Please sign in to continue.'});
const requireDeveloper=(req,res,next)=>{if(!req.session.user)return res.status(401).json({error:'Please sign in.'});if(req.session.user.role!=='developer')return res.status(403).json({error:'Developer access required.'});next();};
function validPassword(p){return typeof p==='string'&&p.length>=10&&p.length<=128&&/[a-z]/.test(p)&&/[A-Z]/.test(p)&&/\d/.test(p);}
app.post('/api/auth/register',authLimiter,async(req,res)=>{const name=String(req.body.name||'').trim(),email=normalizeEmail(req.body.email),password=req.body.password;if(name.length<2||name.length>80)return res.status(400).json({error:'Please enter a name between 2 and 80 characters.'});if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254)return res.status(400).json({error:'Please enter a valid email address.'});if(!validPassword(password))return res.status(400).json({error:'Password must be 10–128 characters and include uppercase, lowercase and a number.'});try{const hash=await bcrypt.hash(password,12);const result=insertUser.run(name,email,hash,'user');const user=db.prepare('SELECT * FROM users WHERE id=?').get(result.lastInsertRowid);req.session.regenerate(err=>{if(err)return res.status(500).json({error:'Could not create a secure session.'});req.session.user=publicUser(user);req.session.save(err2=>{if(err2)return res.status(500).json({error:'Could not save session.'});res.status(201).json({user:req.session.user});});});}catch(e){if(String(e.code)==='SQLITE_CONSTRAINT_UNIQUE')return res.status(409).json({error:'An account with this email already exists.'});res.status(500).json({error:'Registration failed.'});}});
async function login(req,res,role){const email=normalizeEmail(req.body.email),password=req.body.password;if(!email||typeof password!=='string')return res.status(400).json({error:'Enter your email and password.'});const user=db.prepare('SELECT * FROM users WHERE email=?').get(email);const ok=user&&user.role===role&&await bcrypt.compare(password,user.password_hash);if(!ok)return res.status(401).json({error:'Invalid email or password.'});req.session.regenerate(err=>{if(err)return res.status(500).json({error:'Could not create a secure session.'});req.session.user=publicUser(user);req.session.save(err2=>{if(err2)return res.status(500).json({error:'Could not save session.'});res.json({user:req.session.user});});});}
app.post('/api/auth/login',authLimiter,(req,res)=>login(req,res,'user'));
app.post('/api/auth/developer-login',authLimiter,(req,res)=>login(req,res,'developer'));
app.get('/api/auth/me',requireAuth,(req,res)=>res.json({user:req.session.user}));
app.post('/api/auth/logout',(req,res)=>{if(!req.session)return res.json({ok:true});req.session.destroy(()=>{res.clearCookie('connect.sid',{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production'});res.json({ok:true});});});
app.post('/api/notes/generate',requireAuth,async(req,res)=>{
  try{
    if(!process.env.GEMINI_API_KEY)return res.status(503).json({error:'Gemini API key is missing. Add GEMINI_API_KEY to your .env file and restart the server.'});
    const videoId=String(req.body.videoId||'').trim();
    const language=String(req.body.language||'English');
    const style=String(req.body.style||'Detailed notes');
    const includeQuiz=req.body.includeQuiz!==false;
    const includeGlossary=req.body.includeGlossary!==false;
    if(!/^[A-Za-z0-9_-]{11}$/.test(videoId))return res.status(400).json({error:'Please provide a valid YouTube video URL.'});
    if(!['English','Hinglish','Hindi'].includes(language))return res.status(400).json({error:'Unsupported notes language.'});
    if(!['Detailed notes','Quick revision'].includes(style))return res.status(400).json({error:'Unsupported notes style.'});
    let segments;
    try{segments=await YoutubeTranscript.fetchTranscript(videoId);}
    catch(e){return res.status(422).json({error:'Could not retrieve captions for this video. It may have captions disabled, be private/restricted, or YouTube may be limiting transcript access. Try another public video with captions.'});}
    if(!Array.isArray(segments)||!segments.length)return res.status(422).json({error:'No captions were found for this video. Try a public video with captions enabled.'});
    const transcript=segments.map(x=>`[${Math.floor((x.offset||0)/1000)}s] ${x.text||''}`).join('\n').slice(0,100000);
    const prompt=`You are TubeNotes AI, an accurate study-notes assistant. Use only the transcript below; do not invent details or timestamps. Generate ${style} in ${language}. Return ONLY valid JSON with this schema: {"title":string,"overview":string,"sections":[{"heading":string,"content":string,"bullets":[string],"timestampSeconds":number|null}],"keyTakeaways":[string],"timestamps":[{"time":"MM:SS","label":string,"seconds":number}],"quiz":[{"question":string,"options":[string,string,string,string],"answerIndex":number,"explanation":string}],"glossary":[{"term":string,"definition":string}]}. Include 5-10 sections where transcript allows, meaningful timestamp chapters based on supplied second markers, 5-10 takeaways, ${includeQuiz?'exactly 10 quiz questions':'an empty quiz array'}, and ${includeGlossary?'useful glossary terms':'an empty glossary array'}. Keep answers grounded in transcript. If information is absent, say it is not specified.\n\nTRANSCRIPT:\n${transcript}`;
    const model=process.env.GEMINI_MODEL||'gemini-3.5-flash-lite';
    const gemini=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{temperature:0.3,responseMimeType:'application/json',maxOutputTokens:8192}})});
    const payload=await gemini.json();
    if(!gemini.ok){console.error('Gemini API error:',payload.error?.message||gemini.status);return res.status(502).json({error:payload.error?.message||'Gemini could not generate notes. Check your API key, model access and quota.'});}
    const raw=payload.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join('')||'';
    let notes;try{notes=JSON.parse(raw.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));}catch{return res.status(502).json({error:'Gemini returned an unreadable response. Please try generating notes again.'});}
    res.json({videoId,language,style,transcriptSegments:segments.length,notes});
  }catch(e){console.error('Notes generation failed:',e);res.status(500).json({error:'Notes generation failed. Please try again.'});}
});
app.get('/api/developer/overview',requireDeveloper,(req,res)=>{const stats={total:db.prepare('SELECT COUNT(*) n FROM users').get().n,users:db.prepare("SELECT COUNT(*) n FROM users WHERE role='user'").get().n,developers:db.prepare("SELECT COUNT(*) n FROM users WHERE role='developer'").get().n};const users=db.prepare('SELECT id,name,email,role,created_at FROM users ORDER BY created_at DESC LIMIT 200').all().map(u=>({id:u.id,name:u.name,email:u.email,role:u.role,createdAt:u.created_at}));res.json({stats,users});});
app.use(express.static(__dirname));
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'index.html')));
app.listen(PORT,()=>console.log(`TubeNotes AI running at http://localhost:${PORT}`));
