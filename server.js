require("dotenv").config();
const express = require("express");
const { Pool } = require("pg");
const session = require("express-session"); const pgSession = require("connect-pg-simple")(session);
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const https = require("https"); const cloudinary = require("cloudinary").v2; cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
const app = express();
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

async function initDB() {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, email VARCHAR(255) UNIQUE NOT NULL, password_hash VARCHAR(255) NOT NULL, first_name VARCHAR(100), last_name VARCHAR(100), state VARCHAR(100) DEFAULT 'Nigeria', profile_pic_url VARCHAR(255), is_admin BOOLEAN DEFAULT FALSE);
            ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name VARCHAR(100);
            ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name VARCHAR(100);
            ALTER TABLE users ADD COLUMN IF NOT EXISTS state VARCHAR(100) DEFAULT 'Nigeria';
            ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_pic_url VARCHAR(255);
            ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN DEFAULT FALSE; ALTER TABLE users ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN DEFAULT FALSE; ALTER TABLE users ADD COLUMN IF NOT EXISTS school_name VARCHAR(200) DEFAULT 'General'; ALTER TABLE users ADD COLUMN IF NOT EXISTS paystack_subaccount VARCHAR(100); ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by VARCHAR(50); ALTER TABLE users ADD COLUMN IF NOT EXISTS school_scout_code VARCHAR(50); ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by VARCHAR(50); ALTER TABLE users ADD COLUMN IF NOT EXISTS school_scout_code VARCHAR(50); UPDATE users SET is_super_admin = TRUE WHERE email = 'admin@school.com';
            ALTER TABLE IF EXISTS subscriptions ADD COLUMN IF NOT EXISTS academic_class VARCHAR(255);
            CREATE TABLE IF NOT EXISTS subscriptions (id SERIAL PRIMARY KEY, user_id INT REFERENCES users(id) ON DELETE CASCADE, academic_class VARCHAR(255));
            CREATE TABLE IF NOT EXISTS student_results (id SERIAL PRIMARY KEY, user_id INT REFERENCES users(id) ON DELETE CASCADE, academic_class VARCHAR(255), term_number VARCHAR(50), file_name VARCHAR(255));
            CREATE TABLE IF NOT EXISTS grant_winners (id SERIAL PRIMARY KEY, user_id INT REFERENCES users(id) ON DELETE CASCADE, display_name VARCHAR(150), full_name VARCHAR(200), email VARCHAR(255), state VARCHAR(100), level VARCHAR(100), award VARCHAR(200), claim_code VARCHAR(50));
        `);
        await pool.query("INSERT INTO users (email, password_hash, first_name, last_name, state, school_name, is_admin) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (email) DO NOTHING", ["admin@school.com", "admin123", "Principal", "Alimi", "Delta State", true]);
        console.log("Cloud database tables verified!");
    } catch (err) { console.error("DB init:", err.message); }
}
initDB();
app.use(express.urlencoded({ extended: true }));app.use(express.json());
app.set("view engine", "ejs");
app.use("/download", express.static(path.join(__dirname, "uploads")));
app.use(session({ store: new pgSession({ pool: pool, createTableIfMissing: true }), secret: process.env.SESSION_SECRET || "eduvault_production_secret_2026", resave: false, saveUninitialized: false, cookie: { maxAge: 30 * 24 * 60 * 60 * 1000 } }));
const storage = multer.diskStorage({
    destination: (req, file, cb) => { if (!fs.existsSync("./uploads")) fs.mkdirSync("./uploads"); cb(null, "./uploads"); },
    filename: (req, file, cb) => cb(null, Date.now() + "-" + file.originalname)
});
const upload = multer({ storage });

async function unlockStudentTerm(uid, cid, term) {
    if (!uid || !cid || !term) return;
    const raw = String(cid).toUpperCase().trim();
    const keys = [`${raw}_TERM_${String(term).trim()}`, `${raw.replace(/_/g, " ")}_TERM_${String(term).trim()}`, `${raw.replace(/\s+/g, "_")}_TERM_${String(term).trim()}`];
    for (const k of [...new Set(keys)]) {
        const ex = await pool.query("SELECT id FROM subscriptions WHERE user_id = $1 AND academic_class = $2", [uid, k]);
        if (ex.rows.length === 0) await pool.query("INSERT INTO subscriptions (user_id, academic_class) VALUES ($1, $2)", [uid, k]);
    }
}

async function syncPaystackPaymentsForEmail(uid, email) {
    if (!uid || !email) return;
    return new Promise((resolve) => {
        const req = https.request({ hostname: "api.paystack.co", port: 443, path: "/transaction?status=success&perPage=20", method: "GET", headers: { "Authorization": "Bearer " + String(process.env.PAYSTACK_SECRET_KEY || "").trim() } }, (res) => {
            let chunks = []; res.on("data", c => chunks.push(c));
            res.on("end", async () => {
                try {
                    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                    if (data.status && Array.isArray(data.data)) {
                        for (const tx of data.data) {
                            if (String(tx.customer && tx.customer.email || "").toLowerCase().trim() === String(email).toLowerCase().trim()) {
                                const m = tx.metadata || {};// WALLET_START
          if (m.purpose === "wallet_topup" && uid) {
            const paidNaira = Math.round(Number(d.data.amount || 0) / 100);
            if (paidNaira >= 100) {
              try {
                await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS wallet_balance INTEGER DEFAULT 0");
                await pool.query("CREATE TABLE IF NOT EXISTS wallet_ledger (id SERIAL PRIMARY KEY, user_id INTEGER, reference TEXT UNIQUE, amount INTEGER, kind TEXT, note TEXT, created_at TIMESTAMP DEFAULT NOW())");
                const ins = await pool.query("INSERT INTO wallet_ledger (user_id, reference, amount, kind, note) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (reference) DO NOTHING RETURNING id", [uid, ref, paidNaira, "TOPUP", "Installment top-up via Paystack"]);
                if (ins.rows && ins.rows.length > 0) await pool.query("UPDATE users SET wallet_balance = COALESCE(wallet_balance, 0) + $1 WHERE id = $2", [paidNaira, uid]);
              } catch (we) {}
            }
            return req.session.save(() => res.redirect("/dashboard?wmsg=credited"));
          }
          // WALLET_END
          await unlockStudentTerm(uid, m.class_id || "PRIMARY_1", m.term_number || "1");
                            }
                        }
                    }
                } catch (e) {} resolve();
            });
        });
        req.on("error", () => resolve()); req.end();
    });
}
app.get("/", async (req, res) => {
    try {
        const wRes = await pool.query("SELECT * FROM grant_winners ORDER BY id DESC");
        res.render("index", { user: req.session.user || null, isAdmin: req.session.isAdmin || false, winners: wRes.rows.map(w => ({ id: w.id, userId: w.user_id, displayName: w.display_name, state: w.state, level: w.level, award: w.award })) });
    } catch (e) { res.render("index", { user: req.session.user || null, isAdmin: req.session.isAdmin || false, winners: [] }); }
});
app.get("/contact", (req, res) => res.render("contact", { sent: false }));
app.post("/contact", async (req, res) => { try { await pool.query("CREATE TABLE IF NOT EXISTS contact_inquiries (id SERIAL PRIMARY KEY, name VARCHAR(150), contact_info VARCHAR(150), topic VARCHAR(120), message TEXT, created_at TIMESTAMP DEFAULT NOW())"); await pool.query("INSERT INTO contact_inquiries (name, contact_info, topic, message) VALUES ($1,$2,$3,$4)", [String(req.body.name||req.body.fullName||"").trim(), String(req.body.phone||req.body.email||"").trim(), String(req.body.topic||req.body.subject||"General").trim(), String(req.body.message||req.body.msg||"").trim()]); } catch(e) {}
    const cName = String(req.body.name || "").trim();
    const cPhone = String(req.body.phone || "").trim();
    const cTopic = String(req.body.topic || "General").trim();
    const cMsg = String(req.body.message || "").trim();
    try {
        await pool.query("CREATE TABLE IF NOT EXISTS contact_messages (id SERIAL PRIMARY KEY, name VARCHAR(150), phone VARCHAR(100), topic VARCHAR(150), message TEXT, created_at TIMESTAMP DEFAULT NOW())");
        await pool.query("INSERT INTO contact_messages (name, phone, topic, message) VALUES ($1,$2,$3,$4)", [cName, cPhone, cTopic, cMsg]);
    } catch (e) { console.error("Contact DB err:", e.message); }

    const apiKey = (process.env.RESEND_API_KEY || "").trim();
    if (apiKey) {
        try {
            const mailRes = await fetch("https://resend.com", {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${apiKey}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    from: "Result Vault <onboarding@resend.dev>",
                    to: ["info@nigeriapryandsecresultvaults.com"],
                    subject: `Website Inquiry: ${cTopic} — ${cName}`,
                    html: `<h3>New Contact Us Message</h3>
                           <p><strong>Name:</strong> ${cName}</p>
                           <p><strong>Phone / Email:</strong> ${cPhone}</p>
                           <p><strong>Topic:</strong> ${cTopic}</p>
                           <p><strong>Message:</strong><br>${cMsg}</p>`
                })
            });
            const mailData = await mailRes.json();
            console.log("Resend API response:", mailRes.status, JSON.stringify(mailData));
        } catch (mailErr) {
            console.error("Resend fetch err:", mailErr.message);
        }
    }
    return res.render("contact", { sent: true });
});
app.post("/contact", async (req, res) => { try { await pool.query("CREATE TABLE IF NOT EXISTS contact_inquiries (id SERIAL PRIMARY KEY, name VARCHAR(150), contact_info VARCHAR(150), topic VARCHAR(120), message TEXT, created_at TIMESTAMP DEFAULT NOW())"); await pool.query("INSERT INTO contact_inquiries (name, contact_info, topic, message) VALUES ($1,$2,$3,$4)", [String(req.body.name||req.body.fullName||"").trim(), String(req.body.phone||req.body.email||"").trim(), String(req.body.topic||req.body.subject||"General").trim(), String(req.body.message||req.body.msg||"").trim()]); } catch(e) {}
    const cName = String(req.body.name || "").trim();
    const cPhone = String(req.body.phone || "").trim();
    const cTopic = String(req.body.topic || "General").trim();
    const cMsg = String(req.body.message || "").trim();
    try {
        await pool.query("CREATE TABLE IF NOT EXISTS contact_messages (id SERIAL PRIMARY KEY, name VARCHAR(150), phone VARCHAR(100), topic VARCHAR(150), message TEXT, created_at TIMESTAMP DEFAULT NOW())");
        await pool.query("INSERT INTO contact_messages (name, phone, topic, message) VALUES ($1,$2,$3,$4)", [cName, cPhone, cTopic, cMsg]);
    } catch (e) { console.error("Contact DB err:", e.message); }

    const apiKey = (process.env.RESEND_API_KEY || "").trim();
    console.log("CONTACT HIT -> RESEND_API_KEY present:", Boolean(apiKey));
    if (apiKey) {
        try {
            const mailRes = await fetch("https://resend.com", {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${apiKey}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    from: "Result Vault <onboarding@resend.dev>",
                    to: ["info@nigeriapryandsecresultvaults.com"],
                    subject: `Website Inquiry: ${cTopic} — ${cName}`,
                    html: `<h3>New Contact Us Message</h3>
                           <p><strong>Name:</strong> ${cName}</p>
                           <p><strong>Phone / Email:</strong> ${cPhone}</p>
                           <p><strong>Topic:</strong> ${cTopic}</p>
                           <p><strong>Message:</strong><br>${cMsg}</p>`
                })
            });
            const mailData = await mailRes.json();
            console.log("Resend API status:", mailRes.status, JSON.stringify(mailData));
        } catch (mailErr) {
            console.error("Resend fetch err:", mailErr.message);
        }
    }
    return res.render("contact", { sent: true });
});

app.get("/login", (req, res) => res.render("login"));
app.get("/admin", (req, res) => res.redirect("/admin/dashboard"));
app.post("/login", async (req, res) => {
    try {
        const r = await pool.query("SELECT * FROM users WHERE email = $1", [String(req.body.email || "").toLowerCase().trim()]);
        if (r.rows.length > 0 && req.body.password === r.rows[0].password_hash) {
            const u = r.rows[0]; req.session.userId = u.id; req.session.isAdmin = u.is_admin || false; req.session.isSuperAdmin = u.is_super_admin || (u.email === 'admin@school.com'); req.session.schoolName = u.school_name || 'General';
            req.session.user = { id: u.id, firstName: u.first_name, lastName: u.last_name, email: u.email, profilePicUrl: u.profile_pic_url || "" };
            return res.redirect(req.session.isAdmin ? "/admin/dashboard" : "/dashboard");
        }
        res.send("<h2>Invalid credentials. <a href='/login'>Try again</a>.</h2>");
    } catch (err) { res.status(500).send("Database error."); }
});
function makeSchoolSlug(name) {
    return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

app.get("/school/:slug", async (req, res) => {
    const slug = makeSchoolSlug(req.params.slug);
    try {
        const schRes = await pool.query("SELECT DISTINCT school_name FROM users WHERE is_admin = TRUE AND school_name IS NOT NULL AND school_name != 'General' ORDER BY school_name ASC");
        const starterSchools = [
            "Auntie Azuk's Schools, Sapele",
            "Chude Girls Model Secondary School, Sapele",
            "Eagles International Academy, Sapele",
            "Gloryland International Secondary School, Sapele",
            "Mona School, Sapele",
            "Obule Integrated Schools, Sapele",
            "Okotie-Eboh Grammar School, Sapele",
            "Okpe Grammar School, Sapele",
            "St. Louis College, Sapele",
            "Ufuoma Mixed Secondary School, Sapele"
        ];
        const allSchools = [...new Set([...schRes.rows.map(r => r.school_name), ...starterSchools])].sort();
        const matched = allSchools.find(s => makeSchoolSlug(s) === slug) || null;
        return res.render("register", { schools: allSchools, selectedSchool: matched });
    } catch (e) {
        return res.redirect("/register");
    }
});

app.get("/ref/:code", (req, res) => {
    const code = String(req.params.code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
    if (code) req.session.refCode = code;
    res.redirect("/register" + (code ? "?ref=" + encodeURIComponent(code) : ""));
});

app.post("/contact", async (req, res) => { try { await pool.query("CREATE TABLE IF NOT EXISTS contact_inquiries (id SERIAL PRIMARY KEY, name VARCHAR(150), contact_info VARCHAR(150), topic VARCHAR(120), message TEXT, created_at TIMESTAMP DEFAULT NOW())"); await pool.query("INSERT INTO contact_inquiries (name, contact_info, topic, message) VALUES ($1,$2,$3,$4)", [String(req.body.name||req.body.fullName||"").trim(), String(req.body.phone||req.body.email||"").trim(), String(req.body.topic||req.body.subject||"General").trim(), String(req.body.message||req.body.msg||"").trim()]); } catch(e) {} const cName = String(req.body.name || "").trim(); const cPhone = String(req.body.phone || "").trim(); const cTopic = String(req.body.topic || "General").trim(); const cMsg = String(req.body.message || "").trim(); try { await pool.query("CREATE TABLE IF NOT EXISTS contact_messages (id SERIAL PRIMARY KEY, name VARCHAR(150), phone VARCHAR(100), topic VARCHAR(150), message TEXT, created_at TIMESTAMP DEFAULT NOW())"); await pool.query("INSERT INTO contact_messages (name, phone, topic, message) VALUES ($1,$2,$3,$4)", [cName, cPhone, cTopic, cMsg]); } catch (e) {} const apiKey = (process.env.RESEND_API_KEY || "").trim(); console.log("CONTACT FORM -> RESEND_API_KEY set:", Boolean(apiKey)); if (apiKey) { for (const toAddr of ["info@nigeriapryandsecresultvaults.com", "ogodoafure@gmail.com"]) { try { const r = await fetch("https://resend.com", { method: "POST", headers: { "Authorization": "Bearer " + apiKey, "Content-Type": "application/json" }, body: JSON.stringify({ from: "Result Vault <onboarding@resend.dev>", to: [toAddr], subject: "Website Inquiry: " + cTopic + " - " + cName, html: "<h3>New Contact Us Message</h3><p><b>Name:</b> " + cName + "</p><p><b>Phone/Email:</b> " + cPhone + "</p><p><b>Topic:</b> " + cTopic + "</p><p><b>Message:</b><br>" + cMsg + "</p>" }) }); const d = await r.json(); console.log("Resend ->", toAddr, r.status, JSON.stringify(d)); } catch (err) { console.error("Resend err:", err.message); } } } return res.render("contact", { sent: true }); }); app.use(async (req, res, next) => { if (req.method === "POST" && req.path.toLowerCase().includes("contact")) { const cName = String(req.body.name || req.body.fullName || "").trim(); const cPhone = String(req.body.phone || req.body.email || "").trim(); const cTopic = String(req.body.topic || req.body.subject || "General").trim(); const cMsg = String(req.body.message || req.body.msg || "").trim(); const apiKey = (process.env.RESEND_API_KEY || "").trim(); console.log("GLOBAL_CONTACT_MAILER HIT | key:", Boolean(apiKey), "| from:", cName); if (apiKey) { const atSign = String.fromCharCode(64); const sender = "Result Vault <onboarding" + atSign + "resend.dev>"; const url = "https://resend.com"; for (const toAddr of ["info" + atSign + "nigeriapryandsecresultvaults.com", "ogodoafure" + atSign + "gmail.com"]) { try { const r = await fetch(url, { method: "POST", headers: { "Authorization": "Bearer " + apiKey, "Content-Type": "application/json" }, body: JSON.stringify({ from: sender, to: [toAddr], subject: "Website Inquiry: " + cTopic + " - " + cName, html: "<h3>New Contact Us Message</h3><p><b>Name:</b> " + cName + "</p><p><b>Phone/Email:</b> " + cPhone + "</p><p><b>Topic:</b> " + cTopic + "</p><p><b>Message:</b><br>" + cMsg + "</p>" }) }); const d = await r.json(); console.log("Resend ->", toAddr, r.status, JSON.stringify(d)); } catch (err) { console.error("Resend err:", err.message); } } } } next(); }); app.use(async(req,res,next)=>{if(req.method==="POST"&&req.path==="/register"){const em=String(req.body.email||"").trim().toLowerCase(),g=String(req.body.gender||"").trim(),cc=String(req.body.currentClass||"").trim(),sa=String(req.body.schoolAddress||"").trim(),st=String(req.body.schoolType||"private").trim().toLowerCase()==="public"?"public":"private",rawSch=String(req.body.schoolSelect==="OTHER"?(req.body.customSchoolName||""):(req.body.schoolSelect||req.body.schoolName||"")).trim();res.on("finish",async()=>{if(em){try{await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS gender VARCHAR(20)");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS current_class VARCHAR(40)");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS school_address TEXT");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS school_type VARCHAR(30) DEFAULT 'private'");await pool.query("UPDATE users SET school_name=COALESCE(NULLIF($6,''),school_name),school_type=$5,gender=COALESCE(NULLIF($1,''),gender),current_class=COALESCE(NULLIF($2,''),current_class),school_address=COALESCE(NULLIF($3,''),school_address) WHERE LOWER(TRIM(email))=$4",[g,cc,sa,em,st,rawSch]);}catch(e){}}});}if(req.method==="GET"&&req.path==="/dashboard"&&req.session&&req.session.userId){try{await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS gender VARCHAR(20)");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS current_class VARCHAR(40)");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS school_address TEXT");const pr=await pool.query("SELECT id,first_name,last_name,email,school_name,state,gender,current_class,school_address FROM users WHERE id=$1",[req.session.userId]);if(pr.rows&&pr.rows.length>0)res.locals.studentProfile=pr.rows[0];}catch(e){}}next();});app.post("/profile/update",async(req,res)=>{if(!req.session||!req.session.userId)return res.redirect("/login");try{await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS gender VARCHAR(20)");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS current_class VARCHAR(40)");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS school_address TEXT");await pool.query("UPDATE users SET school_name=COALESCE(NULLIF($5,''),school_name),gender=$1,current_class=$2,school_address=$3 WHERE id=$4",[String(req.body.gender||"").trim(),String(req.body.currentClass||"").trim(),String(req.body.schoolAddress||"").trim(),req.session.userId,String(req.body.schoolName||"").trim()]);}catch(e){}return res.redirect("/dashboard");});
// REF_CAPTURE_START
app.use(async (req, res, next) => {
  if (req.method === "POST" && req.path === "/register") {
    const cleanRef = String(req.body.refCode || req.session.refCode || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 30);
    if (cleanRef) {
      req.session.refCode = cleanRef;
      const em = String(req.body.email || "").trim().toLowerCase();
      res.on("finish", async () => {
        if (em) {
          try {
            await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by VARCHAR(50)");
            await pool.query("UPDATE users SET referred_by = $1 WHERE LOWER(TRIM(email)) = $2 AND (referred_by IS NULL OR referred_by = '')", [cleanRef, em]);
          } catch (e) {}
        }
      });
    }
  }
  next();
});
// REF_CAPTURE_END
app.get("/refer", async (req, res) => {
    const lookup = String(req.query.code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
    let stats = null;
    if (lookup) {
        try {
            await pool.query("CREATE TABLE IF NOT EXISTS referrers (id SERIAL PRIMARY KEY, ref_code VARCHAR(50) UNIQUE, full_name VARCHAR(150), phone VARCHAR(60), bank_name VARCHAR(120), account_number VARCHAR(30), account_name VARCHAR(150), created_at TIMESTAMP DEFAULT NOW())");
            await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by VARCHAR(50)");
            await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS school_scout_code VARCHAR(50)");
            await pool.query("ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS ref_settled BOOLEAN DEFAULT FALSE");
            const rInfo = await pool.query("SELECT * FROM referrers WHERE ref_code = $1", [lookup]);
            if (rInfo.rows.length > 0) {
                const subRows = await pool.query(`
                    SELECT s.id, COALESCE(s.ref_settled, FALSE) AS ref_settled,
                           CASE WHEN TRIM(LOWER(u.school_name)) IN (SELECT DISTINCT TRIM(LOWER(school_name)) FROM users WHERE is_admin = TRUE AND email != 'admin@school.com' AND school_name IS NOT NULL AND TRIM(LOWER(school_name)) != 'general') THEN 500 ELSE 1000 END AS comm
                    FROM subscriptions s
                    JOIN users u ON s.user_id = u.id
                    LEFT JOIN users sa ON sa.is_admin = TRUE AND TRIM(LOWER(sa.school_name)) = TRIM(LOWER(u.school_name))
                    WHERE u.is_admin = FALSE AND (UPPER(COALESCE(u.referred_by,'')) = $1 OR UPPER(COALESCE(sa.school_scout_code,'')) = $1)
                `, [lookup]);
                const totalEarned = subRows.rows.reduce((sum, x) => sum + Number(x.comm || 0), 0);
                const totalPaid = subRows.rows.filter(x => x.ref_settled).reduce((sum, x) => sum + Number(x.comm || 0), 0);
                stats = { profile: rInfo.rows, paidTerms: subRows.rows.length, totalEarned, totalPaid, pending: totalEarned - totalPaid };
            }
        } catch (e) { console.error("Refer lookup err:", e.message); }
    }
    res.render("refer", { created: req.query.created || null, lookup, stats, host: req.get("host"), protocol: req.protocol });
});

app.post("/refer/create", async (req, res) => {
    const fullName = String(req.body.fullName || "").trim();
    const phone = String(req.body.phone || "").trim();
    const bankName = String(req.body.bankName || "").trim();
    const accountNumber = String(req.body.accountNumber || "").trim();
    const accountName = String(req.body.accountName || "").trim();
    let rawCode = String(req.body.customCode || fullName.split(/\s+/)[0] || "REF").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
    if (rawCode.length < 3) rawCode = "REF" + Math.floor(100 + Math.random() * 900);
    try {
        await pool.query("CREATE TABLE IF NOT EXISTS referrers (id SERIAL PRIMARY KEY, ref_code VARCHAR(50) UNIQUE, full_name VARCHAR(150), phone VARCHAR(60), bank_name VARCHAR(120), account_number VARCHAR(30), account_name VARCHAR(150), created_at TIMESTAMP DEFAULT NOW())");
        const exists = await pool.query("SELECT ref_code FROM referrers WHERE ref_code = $1", [rawCode]);
        if (exists.rows.length > 0) rawCode = rawCode + Math.floor(10 + Math.random() * 89);
        await pool.query("INSERT INTO referrers (ref_code, full_name, phone, bank_name, account_number, account_name) VALUES ($1,$2,$3,$4,$5,$6)", [rawCode, fullName, phone, bankName, accountNumber, accountName]);
        return res.redirect("/refer?created=" + encodeURIComponent(rawCode) + "&code=" + encodeURIComponent(rawCode));
    } catch (e) {
        console.error("Create ref err:", e.message);
        return res.redirect("/refer");
    }
});

app.post("/admin/settle-ref-commission", async (req, res) => {
    if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login");
    const isSuper = req.session.isSuperAdmin || (req.session.user && req.session.user.email === "admin@school.com");
    if (!isSuper) return res.status(403).send("Unauthorized");
    const subId = Number(req.body.subId);
    if (subId) {
        try {
            await pool.query("ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS ref_settled BOOLEAN DEFAULT FALSE");
            await pool.query("UPDATE subscriptions SET ref_settled = TRUE WHERE id = $1", [subId]);
        } catch (e) {}
    }
    res.redirect("/admin/dashboard");
});

app.post("/admin/update-school-scout", async (req, res) => {
    if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login");
    const isSuper = req.session.isSuperAdmin || (req.session.user && req.session.user.email === "admin@school.com");
    if (!isSuper) return res.status(403).send("Unauthorized");
    const adminId = Number(req.body.adminId);
    const scoutCode = String(req.body.schoolScoutCode || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
    if (adminId) {
        try {
            await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS school_scout_code VARCHAR(50)");
            await pool.query("UPDATE users SET school_scout_code = $1 WHERE id = $2", [scoutCode, adminId]);
        } catch (e) {}
    }
    res.redirect("/admin/dashboard");
});

app.get("/register", (req, res) => res.render("register"));app.post("/register", async (req, res) => {
    const { email, password, firstName, lastName, role, state, schoolName } = req.body;
    try {
        await pool.query("INSERT INTO users (email, password_hash, first_name, last_name, state, school_name, is_admin) VALUES ($1,$2,$3,$4,$5,$6,$7)", [email.toLowerCase().trim(), password, firstName.trim(), lastName.trim(), state || "Nigeria", (schoolName || "General").trim(), role === "registry" || role === "admin"]);
        res.redirect("/login");
    } catch (err) { console.error('Register err:', err.message); res.send('<h2>Registration error: ' + err.message + ' <a href="/register">Try again</a>.</h2>'); }
});
app.get("/classmates", async (req, res) => { if (!req.session.userId) return res.redirect("/login"); try { await pool.query("CREATE TABLE IF NOT EXISTS peer_connections (id SERIAL PRIMARY KEY, sender_id INT, receiver_id INT, status VARCHAR(20) DEFAULT 'pending', created_at TIMESTAMP DEFAULT NOW())"); await pool.query("CREATE TABLE IF NOT EXISTS peer_messages (id SERIAL PRIMARY KEY, sender_id INT, receiver_id INT, body TEXT, created_at TIMESTAMP DEFAULT NOW())"); await pool.query("CREATE TABLE IF NOT EXISTS school_memories (id SERIAL PRIMARY KEY, school_name VARCHAR(200), author_id INT, author_name VARCHAR(150), class_tag VARCHAR(80), memory_text TEXT, created_at TIMESTAMP DEFAULT NOW())"); const meRes = await pool.query("SELECT id, first_name, last_name, school_name, state FROM users WHERE id = $1", [req.session.userId]); const me = meRes.rows; if (!me) return res.redirect("/login"); const q = String(req.query.q || "").trim(); const chatWith = Number(req.query.chat || 0); const peersRes = q ? await pool.query("SELECT id, first_name, last_name, school_name, state FROM users WHERE is_admin = FALSE AND id != $1 AND (LOWER(first_name || ' ' || last_name) LIKE LOWER($2) OR LOWER(COALESCE(school_name, '')) LIKE LOWER($2) OR LOWER(COALESCE(state, '')) LIKE LOWER($2)) ORDER BY id DESC LIMIT 30", [me.id, "%" + q + "%"]) : await pool.query("SELECT id, first_name, last_name, school_name, state FROM users WHERE is_admin = FALSE AND id != $1 ORDER BY (CASE WHEN LOWER(TRIM(COALESCE(school_name, ''))) = LOWER(TRIM(COALESCE($2, ''))) THEN 0 ELSE 1 END), id DESC LIMIT 30", [me.id, me.school_name || ""]); const connsRes = await pool.query("SELECT * FROM peer_connections WHERE sender_id = $1 OR receiver_id = $1 ORDER BY id DESC", [me.id]); const incomingRes = await pool.query("SELECT pc.id AS conn_id, u.id AS user_id, u.first_name, u.last_name, u.school_name, u.state FROM peer_connections pc JOIN users u ON pc.sender_id = u.id WHERE pc.receiver_id = $1 AND pc.status = 'pending' ORDER BY pc.id DESC", [me.id]); const friendsRes = await pool.query("SELECT u.id, u.first_name, u.last_name, u.school_name, u.state FROM peer_connections pc JOIN users u ON (CASE WHEN pc.sender_id = $1 THEN pc.receiver_id ELSE pc.sender_id END) = u.id WHERE (pc.sender_id = $1 OR pc.receiver_id = $1) AND pc.status = 'accepted'", [me.id]); const memRes = await pool.query("SELECT * FROM school_memories WHERE LOWER(TRIM(COALESCE(school_name, ''))) = LOWER(TRIM(COALESCE($1, ''))) ORDER BY id DESC LIMIT 25", [me.school_name || "General"]); let activeFriend = null, messages = []; if (chatWith) { const isFriend = friendsRes.rows.find(f => f.id === chatWith); if (isFriend) { activeFriend = isFriend; const msgRes = await pool.query("SELECT * FROM peer_messages WHERE (sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1) ORDER BY id ASC LIMIT 60", [me.id, chatWith]); messages = msgRes.rows; } } res.render("classmates", { me, q, peers: peersRes.rows, conns: connsRes.rows, incoming: incomingRes.rows, friends: friendsRes.rows, memories: memRes.rows, activeFriend, messages }); } catch (e) { console.error("Classmates err:", e.message); res.redirect("/dashboard"); } }); app.post("/classmates/connect", async (req, res) => { if (!req.session.userId) return res.redirect("/login"); const targetId = Number(req.body.targetId); if (targetId && targetId !== req.session.userId) { try { const ex = await pool.query("SELECT id FROM peer_connections WHERE (sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1)", [req.session.userId, targetId]); if (ex.rows.length === 0) await pool.query("INSERT INTO peer_connections (sender_id, receiver_id, status) VALUES ($1, $2, 'pending')", [req.session.userId, targetId]); } catch (e) {} } res.redirect("/classmates"); }); app.post("/classmates/respond", async (req, res) => { if (!req.session.userId) return res.redirect("/login"); const connId = Number(req.body.connId); const action = req.body.action === "accept" ? "accepted" : "blocked"; if (connId) { try { await pool.query("UPDATE peer_connections SET status = $1 WHERE id = $2 AND receiver_id = $3", [action, connId, req.session.userId]); } catch (e) {} } res.redirect("/classmates"); }); app.post("/classmates/send", async (req, res) => { if (!req.session.userId) return res.redirect("/login"); const receiverId = Number(req.body.receiverId); const body = String(req.body.body || "").trim().slice(0, 600); if (receiverId && body) { try { const ok = await pool.query("SELECT id FROM peer_connections WHERE ((sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1)) AND status = 'accepted'", [req.session.userId, receiverId]); if (ok.rows.length > 0) await pool.query("INSERT INTO peer_messages (sender_id, receiver_id, body) VALUES ($1, $2, $3)", [req.session.userId, receiverId, body]); } catch (e) {} } res.redirect("/classmates?chat=" + receiverId); }); app.post("/classmates/memory", async (req, res) => { if (!req.session.userId) return res.redirect("/login"); const classTag = String(req.body.classTag || "Alumni").trim().slice(0, 60); const memoryText = String(req.body.memoryText || "").trim().slice(0, 500); if (memoryText) { try { const u = await pool.query("SELECT first_name, last_name, school_name FROM users WHERE id = $1", [req.session.userId]); if (u.rows.length > 0) await pool.query("INSERT INTO school_memories (school_name, author_id, author_name, class_tag, memory_text) VALUES ($1, $2, $3, $4, $5)", [u.rows.school_name || "General", req.session.userId, u.rows.first_name + " " + u.rows.last_name, classTag, memoryText]); } catch (e) {} } res.redirect("/classmates"); });// GOV_TIER_MW_START
app.use(["/dashboard","/admin/dashboard"],async(req,res,next)=>{res.locals.schoolTermFee=6000;try{await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS term_fee_naira INTEGER DEFAULT 6000");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS school_split_naira INTEGER DEFAULT 1000");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS school_type VARCHAR(30) DEFAULT 'private'");if(req.session&&req.session.userId){const uQ=await pool.query("SELECT school_name, COALESCE(school_type,'private') AS school_type FROM users WHERE id=$1",[req.session.userId]);const uRow0=(uQ.rows&&uQ.rows[0])||{};const sn=String(uRow0.school_name||"").trim();if(String(uRow0.school_type||"").toLowerCase()==="public")res.locals.schoolTermFee=3500;if(sn&&sn!=="General"){const sQ=await pool.query("SELECT COALESCE(term_fee_naira,6000) AS fee FROM users WHERE is_admin=TRUE AND LOWER(TRIM(school_name))=LOWER(TRIM($1)) LIMIT 1",[sn]);if(sQ.rows&&sQ.rows[0]&&Number(sQ.rows[0].fee)===3500)res.locals.schoolTermFee=3500;}}}catch(e){}next();});
// GOV_TIER_MW_END
// MULTI_ACCT_START
app.use(async(req,res,next)=>{try{if(req.session&&req.session.userId){if(!Array.isArray(req.session.savedAccounts))req.session.savedAccounts=[];const uQ=await pool.query("SELECT id,email,first_name,last_name,school_name,is_admin,COALESCE(is_super_admin,FALSE) AS is_super_admin FROM users WHERE id=$1",[req.session.userId]);const cur=uQ.rows&&uQ.rows[0];if(cur){req.session.user=cur;req.session.isAdmin=Boolean(cur.is_admin);req.session.isSuperAdmin=Boolean(cur.is_super_admin||cur.email==="admin@school.com");const idx=req.session.savedAccounts.findIndex(a=>Number(a.id)===Number(cur.id));const item={id:cur.id,email:cur.email,name:((cur.first_name||"")+" "+(cur.last_name||"")).trim()||cur.email,school:cur.school_name||"General",isAdmin:Boolean(cur.is_admin)};if(idx>=0)req.session.savedAccounts[idx]=item;else req.session.savedAccounts.push(item);}res.locals.savedAccounts=req.session.savedAccounts;res.locals.activeAccountId=req.session.userId;}else{res.locals.savedAccounts=(req.session&&req.session.savedAccounts)||[];res.locals.activeAccountId=null;}}catch(e){res.locals.savedAccounts=[];res.locals.activeAccountId=null;}next();});
app.get("/switch-account/:id",(req,res)=>{const tid=Number(req.params.id||0);const list=(req.session&&req.session.savedAccounts)||[];const found=list.find(a=>Number(a.id)===tid);if(!found)return res.redirect("/login");req.session.userId=found.id;req.session.isAdmin=Boolean(found.isAdmin);req.session.save(()=>res.redirect(found.isAdmin?"/admin/dashboard":"/dashboard"));});
// MULTI_ACCT_END
// FORGOT_PW_START
app.get("/forgot-password",(req,res)=>{const ok=req.query.sent==="1",err=req.query.err==="1";res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reset Password - Result Vault</title><style>body{font-family:system-ui,sans-serif;background:#f1f5f9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:1rem;}.card{background:#fff;max-width:420px;width:100%;padding:2rem;border-radius:1rem;box-shadow:0 10px 25px rgba(0,0,0,.08);}h2{margin:0 0 .5rem;color:#1e3a8a;}p{color:#475569;font-size:.92rem;}input{width:100%;padding:.75rem;margin:.6rem 0 1rem;border:1px solid #cbd5e1;border-radius:.5rem;box-sizing:border-box;}button{width:100%;padding:.8rem;background:#1e3a8a;color:#fff;border:none;border-radius:.5rem;font-weight:700;cursor:pointer;}</style></head><body><div class="card"><h2>🔑 Reset Your Password</h2>${ok?`<div style="background:#dcfce7;color:#166534;padding:.85rem;border-radius:.5rem;margin-bottom:1rem;font-weight:600;">✅ Password reset instructions have been sent if that email is registered. Check your inbox (and spam folder).</div>`:""}${err?`<div style="background:#fee2e2;color:#991b1b;padding:.85rem;border-radius:.5rem;margin-bottom:1rem;font-weight:600;">⚠️ Please enter a valid registered email address.</div>`:""}<p>Enter the email address you used to register your Student or School Admin account.</p><form method="POST" action="/forgot-password"><input type="email" name="email" placeholder="you@example.com" required><button type="submit">Send Password Reset Link</button></form><p style="margin-top:1rem;text-align:center;"><a href="/login" style="color:#1e3a8a;font-weight:700;text-decoration:none;">← Back to Log In</a></p></div></body></html>`);});
app.post("/forgot-password",async(req,res)=>{const em=String(req.body.email||"").trim().toLowerCase();if(!em)return res.redirect("/forgot-password?err=1");try{const uQ=await pool.query("SELECT id,first_name,email FROM users WHERE LOWER(TRIM(email))=$1 LIMIT 1",[em]);const usr=uQ.rows&&uQ.rows[0];if(usr){const tok=Math.random().toString(36).slice(2)+Date.now().toString(36);await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_token VARCHAR(120)");await pool.query("UPDATE users SET reset_token=$1 WHERE id=$2",[tok,usr.id]);const host=req.get("host");const proto=req.headers["x-forwarded-proto"]||req.protocol;const link=`${proto}://${host}/reset-password?token=${encodeURIComponent(tok)}`;const apiKey=(process.env.RESEND_API_KEY||"").trim();if(apiKey){const sender="Result Vault <onboarding"+String.fromCharCode(64)+"resend.dev>";await fetch("https://resend.com",{method:"POST",headers:{"Authorization":"Bearer "+apiKey,"Content-Type":"application/json"},body:JSON.stringify({from:sender,to:[usr.email],subject:"Reset Your Result Vault Password",html:`<p>Hello ${usr.first_name||"User"},</p><p>Click the link below to set a new password for your Nigeria Primary & Secondary Result Vault account:</p><p><a href="${link}" style="display:inline-block;padding:10px 18px;background:#1e3a8a;color:#fff;border-radius:6px;text-decoration:none;font-weight:bold;">Reset My Password</a></p><p>If you did not request this, you can safely ignore this email.</p>`})}).catch(()=>{});}}}catch(e){}return res.redirect("/forgot-password?sent=1");});
app.get("/reset-password",(req,res)=>{const tok=String(req.query.token||"").trim();if(!tok)return res.redirect("/forgot-password");res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Set New Password</title><style>body{font-family:system-ui,sans-serif;background:#f1f5f9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:1rem;}.card{background:#fff;max-width:420px;width:100%;padding:2rem;border-radius:1rem;box-shadow:0 10px 25px rgba(0,0,0,.08);}input{width:100%;padding:.75rem;margin:.6rem 0 1rem;border:1px solid #cbd5e1;border-radius:.5rem;box-sizing:border-box;}button{width:100%;padding:.8rem;background:#059669;color:#fff;border:none;border-radius:.5rem;font-weight:700;cursor:pointer;}</style></head><body><div class="card"><h2 style="margin-top:0;color:#1e3a8a;">🔒 Create New Password</h2><form method="POST" action="/reset-password"><input type="hidden" name="token" value="${tok.replace(/"/g,"")}"><input type="password" name="newPassword" minlength="6" placeholder="Enter new password (min 6 characters)" required><button type="submit">Save New Password &amp; Log In</button></form></div></body></html>`);});
app.post("/reset-password",async(req,res)=>{const tok=String(req.body.token||"").trim(),pw=String(req.body.newPassword||"").trim();if(!tok||pw.length<6)return res.redirect("/forgot-password");try{await pool.query("UPDATE users SET password_hash=$1,reset_token=NULL WHERE reset_token=$2",[pw,tok]);}catch(e){}return res.redirect("/login");});
// FORGOT_PW_END
app.get("/dashboard", async (req, res) => {
    if (!req.session.userId || req.session.isAdmin) return res.redirect("/login");
    try {
        await syncPaystackPaymentsForEmail(req.session.userId, req.session.user && req.session.user.email);
        const subRes = await pool.query("SELECT academic_class FROM subscriptions WHERE user_id = $1", [req.session.userId]);
        const resQuery = await pool.query("SELECT academic_class, term_number, file_name FROM student_results WHERE user_id = $1", [req.session.userId]);
        const savedResults = {}; resQuery.rows.forEach(r => { savedResults[r.academic_class + "_TERM_" + r.term_number] = r.file_name; });
        const winQuery = await pool.query("SELECT * FROM grant_winners WHERE user_id = $1 LIMIT 1", [req.session.userId]);
        const myWin = winQuery.rows.length > 0 ? { award: winQuery.rows[0].award, level: winQuery.rows[0].level, claimCode: winQuery.rows[0].claim_code } : null;// WALLET_START
    let walletBalance = 0, walletLedger = [];
    try {
      await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS wallet_balance INTEGER DEFAULT 0");
      await pool.query("CREATE TABLE IF NOT EXISTS wallet_ledger (id SERIAL PRIMARY KEY, user_id INTEGER, reference TEXT UNIQUE, amount INTEGER, kind TEXT, note TEXT, created_at TIMESTAMP DEFAULT NOW())");
      const uEmail = String(req.session.user && req.session.user.email || "").trim().toLowerCase();
      if (uEmail && process.env.PAYSTACK_SECRET_KEY) {
        const psList = await new Promise((resolve) => {
          const r = https.request({ hostname: "api.paystack.co", port: 443, path: "/transaction?perPage=30&status=success", method: "GET", headers: { Authorization: "Bearer " + String(process.env.PAYSTACK_SECRET_KEY).trim() } }, res2 => {
            let b = []; res2.on("data", c => b.push(c));
            res2.on("end", () => { try { resolve(JSON.parse(Buffer.concat(b).toString()).data || []); } catch (e) { resolve([]); } });
          });
          r.on("error", () => resolve([])); r.end();
        });
        for (const tx of psList) {
          const meta = tx.metadata || {};
          const custEmail = String(tx.customer && tx.customer.email || "").trim().toLowerCase();
          if (meta.purpose === "wallet_topup" && (Number(meta.user_id) === Number(req.session.userId) || custEmail === uEmail)) {
            const paidNaira = Math.round(Number(tx.amount || 0) / 100);
            if (paidNaira >= 100 && tx.reference) {
              const ins = await pool.query("INSERT INTO wallet_ledger (user_id, reference, amount, kind, note) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (reference) DO NOTHING RETURNING id", [req.session.userId, tx.reference, paidNaira, "TOPUP", "Installment top-up via Paystack"]);
              if (ins.rows && ins.rows.length > 0) {
                await pool.query("UPDATE users SET wallet_balance = COALESCE(wallet_balance, 0) + $1 WHERE id = $2", [paidNaira, req.session.userId]);
              }
            }
          }
        }
      }
      const wb = await pool.query("SELECT COALESCE(wallet_balance, 0) AS wb FROM users WHERE id = $1", [req.session.userId]);
      if (wb.rows && wb.rows.length > 0) walletBalance = Number(wb.rows[0].wb || 0);
      walletLedger = (await pool.query("SELECT amount, note FROM wallet_ledger WHERE user_id = $1 ORDER BY id DESC LIMIT 5", [req.session.userId])).rows || [];
    } catch (we) { console.error("Wallet sync err:", we.message); }
    // WALLET_END
    res.render("dashboard", { user: req.session.user, unlockedClasses: subRes.rows.map(r => r.academic_class), savedResults, publicKey: (process.env.PAYSTACK_PUBLIC_KEY || "").trim(), myWin, walletBalance, walletLedger, walletMsg: req.query.wmsg || "" });
    } catch (err) { res.status(500).send("Error loading dashboard."); }
});
app.post("/admin/seed-10-schools", async (req, res) => { if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login"); const isSuper = req.session.isSuperAdmin || (req.session.user && req.session.user.email === "admin@school.com"); if (!isSuper) return res.status(403).send("Unauthorized"); const schools = [["Okpe Grammar School, Sapele","admin@okpegrammar.edu.ng","OkpeAdmin2026","Delta State"],["St. Louis College, Sapele","admin@stlouissapele.edu.ng","StLouisAdmin2026","Delta State"],["Obule Integrated Schools, Sapele","admin@obuleschools.edu.ng","ObuleAdmin2026","Delta State"],["Gloryland International Secondary School, Sapele","admin@glorylandsapele.edu.ng","GloryAdmin2026","Delta State"],["Zik Grammar School, Sapele","admin@zikgrammar.edu.ng","ZikAdmin2026","Delta State"],["Hussey College, Warri","admin@husseywarri.edu.ng","HusseyAdmin2026","Delta State"],["Ikeja High School, Ikeja Lagos","admin@ikejahigh.edu.ng","IkejaAdmin2026","Lagos State"],["Vivian Fowler Memorial College, Lagos","admin@vivianfowler.edu.ng","VivianAdmin2026","Lagos State"],["Garki Model Secondary School, Abuja","admin@garkimodel.edu.ng","GarkiAdmin2026","FCT Abuja"],["Funtaj International School, Abuja","admin@funtajabuja.edu.ng","FuntajAdmin2026","FCT Abuja"],["St. Patrick\u0027s College, Asaba","admin@stpatricksasaba.edu.ng","StPatrickAdmin2026","Delta State"],["Federal Government Girls\u0027 College, Ibusa-Asaba","admin@fggcasaba.edu.ng","FggcAsabaAdmin2026","Delta State"],["Graceland International School, Asaba","admin@gracelandasaba.edu.ng","GracelandAdmin2026","Delta State"],["Dennis Memorial Model College, Asaba","admin@dennisasaba.edu.ng","DennisAdmin2026","Delta State"],["Master Care International School, Asaba","admin@mastercareasaba.edu.ng","MasterCareAdmin2026","Delta State"],["Federal Government College, Warri","admin@fgcwarri.edu.ng","FgcWarriAdmin2026","Delta State"],["Our Lady\u0027s High School, Effurun-Warri","admin@ourladyswarri.edu.ng","OurLadyAdmin2026","Delta State"],["DSC Technical High School, Aladja-Warri","admin@dsctechwarri.edu.ng","DscTechAdmin2026","Delta State"],["Urhobo College, Effurun-Warri","admin@urhobocollege.edu.ng","UrhoboAdmin2026","Delta State"],["Hilltop International Academy, Warri","admin@hilltopwarri.edu.ng","HilltopAdmin2026","Delta State"],["Edo College, Benin City","admin@edocollegebenin.edu.ng","EdoCollegeAdmin2026","Edo State"],["Idia College, Benin City","admin@idiacollegebenin.edu.ng","IdiaAdmin2026","Edo State"],["Lumen Christi International High School, Benin","admin@lumenbenin.edu.ng","LumenAdmin2026","Edo State"],["Igbinedion Education Centre, Benin City","admin@igbinedionbenin.edu.ng","IgbinedionAdmin2026","Edo State"],["Word of Faith Group of Schools, Benin City","admin@wordoffaithbenin.edu.ng","WordFaithAdmin2026","Edo State"]]; for (const [sName, sEmail, sPass, sState] of schools) { try { await pool.query("INSERT INTO users (email, password_hash, first_name, last_name, state, school_name, is_admin) VALUES ($1,$2,$3,$4,$5,$6,TRUE) ON CONFLICT (email) DO NOTHING", [sEmail, sPass, "School", "Admin", sState, sName]); } catch (e) {} } res.redirect("/admin/dashboard"); }); app.post("/admin/confirm-bonafide", async (req, res) => { if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login"); const studentId = Number(req.body.studentId); if (studentId) { try { await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_bonafide BOOLEAN DEFAULT FALSE"); const isSuper = req.session.isSuperAdmin || (req.session.user && req.session.user.email === "admin@school.com"); if (isSuper) { await pool.query("UPDATE users SET is_bonafide = NOT COALESCE(is_bonafide, FALSE) WHERE id = $1 AND is_admin = FALSE", [studentId]); } else { const me = await pool.query("SELECT school_name FROM users WHERE id = $1", [req.session.userId]); const mySchool = (me.rows[0] && me.rows[0].school_name) ? me.rows[0].school_name.trim().toLowerCase() : ""; await pool.query("UPDATE users SET is_bonafide = NOT COALESCE(is_bonafide, FALSE) WHERE id = $1 AND is_admin = FALSE AND TRIM(LOWER(COALESCE(school_name, ''))) = $2", [studentId, mySchool]); } } catch (e) { console.error("Bonafide err:", e.message); } } res.redirect("/admin/dashboard"); }); // REF_SUB_START
app.use("/admin/dashboard",async(req,res,next)=>{try{await pool.query("CREATE TABLE IF NOT EXISTS referrers (id SERIAL PRIMARY KEY, ref_code VARCHAR(50) UNIQUE, full_name VARCHAR(150), phone VARCHAR(60), bank_name VARCHAR(120), account_number VARCHAR(30), account_name VARCHAR(150), created_at TIMESTAMP DEFAULT NOW())");await pool.query("ALTER TABLE referrers ADD COLUMN IF NOT EXISTS paystack_subaccount VARCHAR(80)");await pool.query("ALTER TABLE referrers ADD COLUMN IF NOT EXISTS commission_naira INTEGER DEFAULT 1000");await pool.query("ALTER TABLE referrers ADD COLUMN IF NOT EXISTS is_verified BOOLEAN DEFAULT FALSE");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by VARCHAR(50)");const rQ=await pool.query("SELECT r.*, (SELECT COUNT(*) FROM users u WHERE UPPER(TRIM(u.referred_by)) = UPPER(TRIM(r.ref_code))) AS total_referred FROM referrers r ORDER BY r.created_at DESC");res.locals.allReferrers=rQ.rows||[];}catch(e){console.error("REF_LOAD_ERR:",e.message);res.locals.allReferrers=[];}next();});
app.post("/admin/verify-referrer",async(req,res)=>{const u=req.session.user;if(!u||u.email!=="admin@school.com")return res.redirect("/login");const id=Number(req.body.refId||0),sub=String(req.body.paystackSubaccount||"").trim(),cm=Number(req.body.commissionNaira||1000)===500?500:1000;if(id)await pool.query("UPDATE referrers SET paystack_subaccount=$1,commission_naira=$2,is_verified=TRUE WHERE id=$3",[sub||null,cm,id]);res.redirect("/admin/dashboard");});
// REF_SUB_END
// SCH_SCOUT_START
app.use(["/admin/dashboard","/school-partner"],async(req,res,next)=>{try{await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS school_scout_code VARCHAR(50)");await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by_school VARCHAR(50)");const admins=await pool.query("SELECT id,school_name,school_scout_code FROM users WHERE is_admin=TRUE");for(const a of (admins.rows||[])){if(!a.school_scout_code){const code="SCH"+a.id+String(a.school_name||"VAULT").toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,5);await pool.query("UPDATE users SET school_scout_code=$1 WHERE id=$2",[code,a.id]);}}if(req.session&&req.session.userId){const meQ=await pool.query("SELECT school_scout_code FROM users WHERE id=$1",[req.session.userId]);const myCode=(meQ.rows&&meQ.rows[0]&&meQ.rows[0].school_scout_code)||"";res.locals.mySchoolScoutCode=myCode;if(myCode){const refSch=await pool.query("SELECT id,school_name,email,state FROM users WHERE is_admin=TRUE AND UPPER(TRIM(COALESCE(referred_by_school,'')))=UPPER(TRIM($1))",[myCode]);res.locals.referredSchools=refSch.rows||[];const cntQ=await pool.query("SELECT COUNT(*) AS c FROM subscriptions s JOIN users u ON s.user_id=u.id WHERE LOWER(TRIM(COALESCE(u.school_name,''))) IN (SELECT LOWER(TRIM(school_name)) FROM users WHERE is_admin=TRUE AND UPPER(TRIM(COALESCE(referred_by_school,'')))=UPPER(TRIM($1)))",[myCode]);res.locals.referredSchoolTerms=Number((cntQ.rows&&cntQ.rows[0]&&cntQ.rows[0].c)||0);}else{res.locals.referredSchools=[];res.locals.referredSchoolTerms=0;}}}catch(e){res.locals.referredSchools=[];res.locals.referredSchoolTerms=0;}next();});
app.get("/school-partner/:code",async(req,res)=>{const code=String(req.params.code||"").trim().toUpperCase().replace(/[^A-Z0-9_-]/g,"");const ok=req.query.ok==="1";let refBy="Partner School";try{const r=await pool.query("SELECT school_name FROM users WHERE is_admin=TRUE AND UPPER(TRIM(school_scout_code))=$1 LIMIT 1",[code]);if(r.rows&&r.rows[0])refBy=r.rows[0].school_name;}catch(e){}res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Partner School Onboarding</title><style>body{font-family:system-ui,sans-serif;background:#f1f5f9;margin:0;padding:1.5rem;}.box{max-width:520px;margin:0 auto;background:#fff;padding:1.75rem;border-radius:1rem;box-shadow:0 10px 25px rgba(0,0,0,.08);}input{width:100%;padding:.72rem;margin:.4rem 0 .85rem;border:1px solid #cbd5e1;border-radius:.5rem;box-sizing:border-box;}button{width:100%;padding:.85rem;background:#1e3a8a;color:#fde047;border:none;border-radius:.5rem;font-weight:800;cursor:pointer;}</style></head><body><div class="box"><h2 style="margin-top:0;color:#1e3a8a;">🏫 Onboard Your School at ₦0 Cost</h2><p style="color:#475569;font-size:.9rem;">Invited by: <strong>${refBy}</strong> (Code: <code>${code}</code>)</p>${ok?`<div style="background:#dcfce7;color:#166534;padding:.85rem;border-radius:.5rem;margin-bottom:1rem;font-weight:700;">✅ School Partner Application Submitted! Our onboarding team will activate your School Admin portal shortly.</div>`:""}<form method="POST" action="/school-partner"><input type="hidden" name="scoutCode" value="${code}"><input name="schoolName" placeholder="Official School Name & City" required><input name="principalName" placeholder="Proprietor / Principal Full Name" required><input type="email" name="email" placeholder="Official School Email" required><input name="phone" placeholder="WhatsApp Phone Number" required><input name="state" placeholder="State (e.g. Delta State)" required><button type="submit">Register Our School at ₦0 Cost</button></form></div></body></html>`);});
app.post("/school-partner",async(req,res)=>{const code=String(req.body.scoutCode||"").trim().toUpperCase(),sn=String(req.body.schoolName||"").trim(),pn=String(req.body.principalName||"").trim(),em=String(req.body.email||"").trim().toLowerCase(),ph=String(req.body.phone||"").trim(),st=String(req.body.state||"Delta State").trim();if(sn&&em){try{await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by_school VARCHAR(50)");const pw="Sch"+Math.floor(100000+Math.random()*900000);await pool.query("INSERT INTO users (email,password_hash,first_name,last_name,state,school_name,is_admin,is_super_admin,referred_by_school) VALUES ($1,$2,$3,$4,$5,$6,TRUE,FALSE,$7) ON CONFLICT (email) DO UPDATE SET referred_by_school=EXCLUDED.referred_by_school",[em,pw,pn||"Principal",ph||"Admin",st,sn,code||null]);}catch(e){}}return res.redirect("/school-partner/"+encodeURIComponent(code)+"?ok=1");});
// SCH_SCOUT_END
app.get("/admin/dashboard", async (req, res) => {
    if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login");
    try {
        const isSuper = req.session.isSuperAdmin || (req.session.user && req.session.user.email === "admin@school.com");
        const sch = req.session.schoolName || "General";
        await pool.query("ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS commission_settled BOOLEAN DEFAULT FALSE");
        await pool.query("CREATE TABLE IF NOT EXISTS school_reports (id SERIAL PRIMARY KEY, school_name VARCHAR(200), sender_email VARCHAR(200), subscribed_count INT, student_names TEXT, note TEXT, created_at TIMESTAMP DEFAULT NOW())");
        const resQuery = isSuper
            ? await pool.query("SELECT r.file_name, r.academic_class, r.term_number, u.first_name, u.last_name, u.email, u.school_name FROM student_results r JOIN users u ON r.user_id = u.id ORDER BY u.school_name ASC, u.last_name ASC")
            : await pool.query("SELECT r.file_name, r.academic_class, r.term_number, u.first_name, u.last_name, u.email, u.school_name FROM student_results r JOIN users u ON r.user_id = u.id WHERE TRIM(LOWER(u.school_name)) = TRIM(LOWER($1)) ORDER BY u.last_name ASC", [sch]);
        const stuQuery = isSuper
            ? await pool.query("SELECT u.id, u.first_name, u.last_name, u.email, u.school_name, COUNT(s.id) AS paid_count, COUNT(CASE WHEN s.commission_settled = TRUE THEN 1 END) AS settled_count FROM users u LEFT JOIN subscriptions s ON u.id = s.user_id WHERE u.is_admin = FALSE GROUP BY u.id, u.first_name, u.last_name, u.email, u.school_name ORDER BY u.first_name ASC")
            : await pool.query("SELECT u.id, u.first_name, u.last_name, u.email, u.school_name, COUNT(s.id) AS paid_count, COUNT(CASE WHEN s.commission_settled = TRUE THEN 1 END) AS settled_count FROM users u LEFT JOIN subscriptions s ON u.id = s.user_id WHERE u.is_admin = FALSE AND TRIM(LOWER(u.school_name)) = TRIM(LOWER($1)) GROUP BY u.id, u.first_name, u.last_name, u.email, u.school_name ORDER BY u.first_name ASC", [sch]);
        const admQuery = isSuper
            ? await pool.query("SELECT id, first_name, last_name, email, school_name, paystack_subaccount, school_scout_code FROM users WHERE is_admin = TRUE AND email != 'admin@school.com' ORDER BY school_name ASC")
            : { rows: [] };
        await pool.query("CREATE TABLE IF NOT EXISTS contact_messages (id SERIAL PRIMARY KEY, name VARCHAR(150), phone VARCHAR(100), topic VARCHAR(150), message TEXT, created_at TIMESTAMP DEFAULT NOW())");
        const repQuery = isSuper
            ? await pool.query("SELECT * FROM school_reports ORDER BY id DESC")
            : { rows: [] };
        const msgQuery = isSuper
            ? await pool.query("SELECT * FROM contact_messages ORDER BY id DESC")
            : { rows: [] };
        await pool.query("CREATE TABLE IF NOT EXISTS site_reviews (id SERIAL PRIMARY KEY, author_name VARCHAR(120), role_label VARCHAR(120), state_name VARCHAR(80), rating INT DEFAULT 5, comment TEXT, approved BOOLEAN DEFAULT FALSE, created_at TIMESTAMP DEFAULT NOW())");
        const allRevQuery = isSuper
            ? await pool.query("SELECT * FROM site_reviews ORDER BY id DESC")
            : { rows: [] };
                await pool.query("CREATE TABLE IF NOT EXISTS referrers (id SERIAL PRIMARY KEY, ref_code VARCHAR(50) UNIQUE, full_name VARCHAR(150), phone VARCHAR(60), bank_name VARCHAR(120), account_number VARCHAR(30), account_name VARCHAR(150), created_at TIMESTAMP DEFAULT NOW())");
        await pool.query("ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS ref_settled BOOLEAN DEFAULT FALSE");
        const refLedgerQuery = isSuper ? await pool.query(`
            SELECT s.id AS sub_id, COALESCE(to_jsonb(s)->>'academic_class', to_jsonb(s)->>'class_level', '') AS academic_class, COALESCE(to_jsonb(s)->>'term_number', to_jsonb(s)->>'term', '') AS term_number, COALESCE(s.ref_settled, FALSE) AS ref_settled,
                   u.first_name, u.last_name, u.school_name,
                   COALESCE(NULLIF(UPPER(u.referred_by),''), UPPER(sa.school_scout_code)) AS active_code,
                   r.full_name AS ref_name, r.phone AS ref_phone, r.bank_name, r.account_number, r.account_name,
                   CASE WHEN TRIM(LOWER(u.school_name)) IN (SELECT DISTINCT TRIM(LOWER(school_name)) FROM users WHERE is_admin = TRUE AND email != 'admin@school.com' AND school_name IS NOT NULL AND TRIM(LOWER(school_name)) != 'general') THEN 500 ELSE 1000 END AS comm_amount
            FROM subscriptions s
            JOIN users u ON s.user_id = u.id
            LEFT JOIN users sa ON sa.is_admin = TRUE AND TRIM(LOWER(sa.school_name)) = TRIM(LOWER(u.school_name))
            LEFT JOIN referrers r ON r.ref_code = COALESCE(NULLIF(UPPER(u.referred_by),''), UPPER(sa.school_scout_code))
            WHERE u.is_admin = FALSE AND COALESCE(NULLIF(UPPER(u.referred_by),''), UPPER(sa.school_scout_code)) IS NOT NULL AND COALESCE(NULLIF(UPPER(u.referred_by),''), UPPER(sa.school_scout_code)) != ''
            ORDER BY s.id DESC
        `) : { rows: [] };
                await pool.query("CREATE TABLE IF NOT EXISTS referrers (id SERIAL PRIMARY KEY, ref_code VARCHAR(50) UNIQUE, full_name VARCHAR(150), phone VARCHAR(60), bank_name VARCHAR(120), account_number VARCHAR(30), account_name VARCHAR(150), created_at TIMESTAMP DEFAULT NOW())");
        await pool.query("ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS ref_settled BOOLEAN DEFAULT FALSE");
        const winQuery = await pool.query("SELECT * FROM grant_winners ORDER BY id DESC");
        res.render("admin-dashboard", {
            user: req.session.user,
            isSuper,
            schoolName: sch,
            schoolAdmins: admQuery.rows, partnerSchoolNames: admQuery.rows.map(a => String(a.school_name || "").trim().toLowerCase()),
            schoolReports: repQuery.rows, contactMessages: msgQuery.rows, allReviews: allRevQuery.rows,
            uploadedResults: resQuery.rows,
            students: stuQuery.rows,
            winners: winQuery.rows.map(w => ({ id: w.id, displayName: w.display_name, fullName: w.full_name, email: w.email, state: w.state, level: w.level, award: w.award, claimCode: w.claim_code }))
        });
    } catch (err) {
        console.error("Admin dashboard error:", err.message);
        res.status(500).send("Admin dashboard error: " + err.message);
    }
});
app.post("/admin/submit-subscription-report", async (req, res) => {
    if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login");
    try {
        const sch = req.session.schoolName || "General";
        const paidRes = await pool.query("SELECT DISTINCT u.first_name, u.last_name, u.email FROM users u JOIN subscriptions s ON u.id = s.user_id WHERE u.is_admin = FALSE AND TRIM(LOWER(u.school_name)) = TRIM(LOWER($1)) ORDER BY u.last_name ASC", [sch]);
        const namesList = paidRes.rows.map(r => `${r.first_name} ${r.last_name} (${r.email})`).join(", ") || "No paid students yet";
        await pool.query("ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS commission_settled BOOLEAN DEFAULT FALSE");
        await pool.query("CREATE TABLE IF NOT EXISTS school_reports (id SERIAL PRIMARY KEY, school_name VARCHAR(200), sender_email VARCHAR(200), subscribed_count INT, student_names TEXT, note TEXT, created_at TIMESTAMP DEFAULT NOW())");
        await pool.query("INSERT INTO school_reports (school_name, sender_email, subscribed_count, student_names, note) VALUES ($1,$2,$3,$4,$5)", [sch, req.session.user.email, paidRes.rows.length, namesList, req.body.note || "Subscription verification & commission report"]);
    } catch (e) { console.error("Report err:", e.message); }
    res.redirect("/admin/dashboard?reported=1");
});

app.post("/admin/settle-student-commission", async (req, res) => {
    if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login");
    const isSuper = req.session.isSuperAdmin || (req.session.user && req.session.user.email === "admin@school.com");
    if (!isSuper) return res.status(403).send("Unauthorized");
    const targetId = Number(req.body.targetUserId);
    if (targetId) {
        try {
            await pool.query("ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS commission_settled BOOLEAN DEFAULT FALSE");
            await pool.query("UPDATE subscriptions SET commission_settled = TRUE WHERE user_id = $1", [targetId]);
        } catch (e) { console.error("Settle err:", e.message); }
    }
    res.redirect("/admin/dashboard");
});

app.post("/admin/reset-user-password", async (req, res) => {
    if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login");
    const targetId = Number(req.body.targetUserId);
    const newPass = String(req.body.newPassword || "").trim();
    if (!targetId || newPass.length < 4) return res.redirect("/admin/dashboard");
    try {
        const isSuper = req.session.isSuperAdmin || (req.session.user && req.session.user.email === "admin@school.com");
        const sch = req.session.schoolName || "General";
        if (isSuper) {
            await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2 AND email != 'admin@school.com'", [newPass, targetId]);
        } else {
            await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2 AND is_admin = FALSE AND TRIM(LOWER(school_name)) = TRIM(LOWER($3))", [newPass, targetId, sch]);
        }
    } catch (e) { console.error("Admin reset err:", e.message); }
    res.redirect("/admin/dashboard");
});app.post("/admin/update-school-subaccount", async (req, res) => {
    if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login");
    const isSuper = req.session.isSuperAdmin || (req.session.user && req.session.user.email === "admin@school.com");
    if (!isSuper) return res.status(403).send("Unauthorized");
    const adminId = Number(req.body.adminId);
    const subCode = String(req.body.paystackSubaccount || "").trim(); const feeTier = Number(req.body.termFeeNaira || 6000) === 3500 ? 3500 : 6000; const splitAmt = feeTier === 3500 ? 800 : 1500;
    if (adminId) {
        try {
            await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS paystack_subaccount VARCHAR(100)");
            await pool.query("UPDATE users SET paystack_subaccount = $1 WHERE id = $2", [subCode, adminId]);
        } catch (e) { console.error("Subaccount update err:", e.message); }
    }
    res.redirect("/admin/dashboard");
});

app.post("/admin/create-school-admin", async (req, res) => {
    if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login");
    const { schoolName, firstName, lastName, email, password, state } = req.body;
    try {
        await pool.query("INSERT INTO users (email, password_hash, first_name, last_name, state, school_name, is_admin, is_super_admin) VALUES ($1,$2,$3,$4,$5,$6,TRUE,FALSE)", [email.toLowerCase().trim(), password, firstName.trim(), lastName.trim(), state || "Delta State", schoolName.trim()]);
    } catch (e) { console.error("School admin err:", e.message); }
    res.redirect("/admin/dashboard");
});
app.post("/admin/add-winner", async (req, res) => {
    if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login");
    try {
        const students = (await pool.query("SELECT * FROM users WHERE is_admin = FALSE")).rows;
        const chosen = req.body.studentId === "RANDOM" ? students[Math.floor(Math.random() * students.length)] : students.find(s => String(s.id) === String(req.body.studentId));
        if (chosen) {
            const lastInit = chosen.last_name ? chosen.last_name.charAt(0).toUpperCase() + "." : "";
            await pool.query("INSERT INTO grant_winners (user_id, display_name, full_name, email, state, level, award, claim_code) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [chosen.id, `${chosen.first_name} ${lastInit}`.trim(), `${chosen.first_name} ${chosen.last_name}`.trim(), chosen.email, chosen.state || "Nigeria", req.body.level, req.body.award, "GRANT-" + Math.floor(100000 + Math.random() * 900000)]);
        }
        res.redirect("/admin/dashboard");
    } catch (err) { res.status(500).send("Error publishing winner."); }
});
app.post("/admin/remove-winner", async (req, res) => {
    if (!req.session.userId || !req.session.isAdmin) return res.redirect("/login");
    await pool.query("DELETE FROM grant_winners WHERE id = $1", [req.body.winnerId]);
    res.redirect("/admin/dashboard");
});
app.post("/paystack/initialize", async (req, res) => { if (!req.session.userId) return res.redirect("/login"); let _fee = 6000, _sub = null, _chg = null; try { const sQ0 = await pool.query("SELECT email, school_name, COALESCE(school_type,'private') AS school_type, referred_by FROM users WHERE id = $1", [req.session.userId]); const r0 = (sQ0.rows && sQ0.rows[0]) || {}; const sn0 = String(r0.school_name || "").trim(); if (String(r0.school_type || "").toLowerCase() === "public") _fee = 3500; if (sn0 && sn0 !== "General") { const sa0 = await pool.query("SELECT paystack_subaccount, COALESCE(term_fee_naira,6000) AS fee, COALESCE(school_split_naira,1500) AS split FROM users WHERE is_admin = TRUE AND LOWER(TRIM(school_name)) = LOWER(TRIM($1)) LIMIT 1", [sn0]); if (sa0.rows && sa0.rows[0]) { if (Number(sa0.rows[0].fee) === 3500) _fee = 3500; if (sa0.rows[0].paystack_subaccount) { _sub = sa0.rows[0].paystack_subaccount.trim(); _chg = (_fee - Number(sa0.rows[0].split || (_fee === 3500 ? 800 : 1500))) * 100; } } } if (!_sub) { const cd = String(r0.referred_by || "").trim().toUpperCase(); if (cd) { const ri = await pool.query("SELECT paystack_subaccount, commission_naira, is_verified FROM referrers WHERE UPPER(TRIM(ref_code)) = $1 LIMIT 1", [cd]); if (ri.rows && ri.rows[0] && ri.rows[0].is_verified && ri.rows[0].paystack_subaccount) { const comm = Number(ri.rows[0].commission_naira || 1000) === 500 ? 500 : 1000; _sub = ri.rows[0].paystack_subaccount.trim(); _chg = (_fee - comm) * 100; } } } } catch (e) {} const payload = JSON.stringify({ email: req.session.user.email, amount: _fee * 100, currency: "NGN", ...(_sub ? { subaccount: _sub, transaction_charge: _chg } : {}), callback_url: `${req.headers["x-forwarded-proto"] || req.protocol}://${req.get("host")}/paystack/callback`, metadata: { user_id: req.session.userId, class_id: req.body.classId, term_number: req.body.termNumber } });
    const pReq = https.request({ hostname: "api.paystack.co", port: 443, path: "/transaction/initialize", method: "POST", headers: { "Authorization": "Bearer " + String(process.env.PAYSTACK_SECRET_KEY || "").trim(), "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } }, (pRes) => {
        let chunks = []; pRes.on("data", c => chunks.push(c));
        pRes.on("end", () => { try { const d = JSON.parse(Buffer.concat(chunks).toString("utf8")); if (d.status && d.data && d.data.authorization_url) return res.redirect(d.data.authorization_url); res.send("Paystack error: " + (d.message || "")); } catch (e) { res.status(500).send("Error"); } });
    });
    pReq.on("error", () => res.status(500).send("Network error")); pReq.write(payload); pReq.end();
});
app.get("/paystack/callback", (req, res) => {
    const ref = req.query.reference || req.query.trxref;
    if (!ref) return res.redirect("/dashboard");
    const vReq = https.request({ hostname: "api.paystack.co", port: 443, path: `/transaction/verify/${encodeURIComponent(ref)}`, method: "GET", headers: { "Authorization": "Bearer " + String(process.env.PAYSTACK_SECRET_KEY || "").trim() } }, (vRes) => {
        let chunks = []; vRes.on("data", c => chunks.push(c));
        vRes.on("end", async () => {
            try {
                const d = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                if (d.status && d.data && d.data.status === "success") {
                    const m = d.data.metadata || {}; const uid = Number(req.session.userId || m.user_id);
                    await unlockStudentTerm(uid, m.class_id || "PRIMARY_1", m.term_number || "1");
                    if (uid && !req.session.userId) {
                        const uRes = await pool.query("SELECT * FROM users WHERE id = $1", [uid]);
                        if (uRes.rows.length > 0) { const u = uRes.rows[0]; req.session.userId = u.id; req.session.isAdmin = u.is_admin || false; req.session.isSuperAdmin = u.is_super_admin || (u.email === 'admin@school.com'); req.session.schoolName = u.school_name || 'General'; req.session.user = { id: u.id, firstName: u.first_name, lastName: u.last_name, email: u.email, profilePicUrl: u.profile_pic_url || "" }; }
                    }
                }
            } catch (e) {}
            req.session.save(() => res.redirect("/dashboard"));
        });
    });
    vReq.on("error", () => res.redirect("/dashboard")); vReq.end();
});
app.post("/paystack/webhook", async (req, res) => {
    try { if (req.body && req.body.event === "charge.success" && req.body.data && req.body.data.metadata) await unlockStudentTerm(Number(req.body.data.metadata.user_id), req.body.data.metadata.class_id, req.body.data.metadata.term_number); } catch (e) {}
    res.sendStatus(200);
});
// SCHOOL_UPLOAD_START
app.post("/school/upload-result", upload.single("resultDoc"), async (req, res) => {
  if (!req.session.userId) return res.redirect("/login"); const uRes = await pool.query("SELECT id, email, school_name, is_admin FROM users WHERE id = $1", [req.session.userId]); const u = uRes.rows && uRes.rows[0]; if (!u || !u.is_admin) return res.redirect("/login");
  const isSuper = (u.email === "admin@school.com");
  const schoolName = String(u.school_name || "").trim();
  const studentId = Number(req.body.studentId || 0);
  const cid = String(req.body.classId || "").toUpperCase().trim();
  const term = String(req.body.term || "").trim();
  if (!studentId || !cid || !["1", "2", "3"].includes(term) || !req.file) {
    return res.redirect("/admin/dashboard?smsg=missing");
  }
  try {
    await pool.query("ALTER TABLE student_results ADD COLUMN IF NOT EXISTS school_verified BOOLEAN DEFAULT FALSE");
    await pool.query("ALTER TABLE student_results ADD COLUMN IF NOT EXISTS verified_by_school TEXT");
    const stQ = isSuper
      ? await pool.query("SELECT id, school_name FROM users WHERE id = $1 AND is_admin = FALSE", [studentId])
      : await pool.query("SELECT id, school_name FROM users WHERE id = $1 AND is_admin = FALSE AND LOWER(TRIM(school_name)) = LOWER(TRIM($2))", [studentId, schoolName]);
    if (!stQ.rows || stQ.rows.length === 0) return res.redirect("/admin/dashboard?smsg=unauthorized");
    const officialSchool = isSuper ? String(stQ.rows[0].school_name || "Partner School").trim() : schoolName;
    const up = await cloudinary.uploader.upload(req.file.path, { folder: "eduvault_results", resource_type: "auto" });
    await pool.query("DELETE FROM student_results WHERE user_id = $1 AND academic_class = $2 AND term_number = $3", [studentId, cid, term]);
    await pool.query("INSERT INTO student_results (user_id, academic_class, term_number, file_name, school_verified, verified_by_school) VALUES ($1, $2, $3, $4, TRUE, $5)", [studentId, cid, term, up.secure_url, officialSchool]);
    return res.redirect("/admin/dashboard?smsg=uploaded");
  } catch (e) {
    console.error("School upload err:", e.message);
    return res.redirect("/admin/dashboard?smsg=err");
  }
});
// SCHOOL_UPLOAD_END
app.post("/upload-result", upload.single("resultDoc"), async (req, res) => {
    if (!req.session.userId || !req.file) return res.redirect("/dashboard");
    try {
        const up = await cloudinary.uploader.upload(req.file.path, { folder: "eduvault_results", resource_type: "auto" });
        const cid = String(req.body.classId).toUpperCase().trim(); const term = String(req.body.term).trim();
        await pool.query("DELETE FROM student_results WHERE user_id = $1 AND academic_class = $2 AND term_number = $3", [req.session.userId, cid, term]);
        await pool.query("INSERT INTO student_results (user_id, academic_class, term_number, file_name) VALUES ($1,$2,$3,$4)", [req.session.userId, cid, term, up.secure_url]);
    } catch (e) { console.error("Cloudinary err:", e.message); }
    return res.redirect("/dashboard");
});
app.post("/upload-result-legacy", upload.single("resultDoc"), async (req, res) => {
    if (!req.session.userId || !req.file) return res.redirect("/dashboard");
    const cid = String(req.body.classId).toUpperCase().trim(); const term = String(req.body.term).trim();
    await pool.query("DELETE FROM student_results WHERE user_id = $1 AND academic_class = $2 AND term_number = $3", [req.session.userId, cid, term]);
    await pool.query("INSERT INTO student_results (user_id, academic_class, term_number, file_name) VALUES ($1,$2,$3,$4)", [req.session.userId, cid, term, req.file.filename]);
    res.redirect("/dashboard");
});
app.post("/upload-profile-pic", upload.single("avatarFile"), async (req, res) => {
    if (!req.session.userId || !req.file) return res.redirect("/dashboard");
    try {
        const up = await cloudinary.uploader.upload(req.file.path, { folder: "eduvault_avatars", resource_type: "image" });
        await pool.query("UPDATE users SET profile_pic_url = $1 WHERE id = $2", [up.secure_url, req.session.userId]);
        req.session.user.profilePicUrl = up.secure_url;
    } catch (e) { console.error("Cloudinary avatar err:", e.message); }
    return res.redirect("/dashboard");
});
app.post("/upload-profile-pic-legacy", upload.single("avatarFile"), async (req, res) => {
    if (!req.session.userId || !req.file) return res.redirect("/dashboard");
    const url = "/download/" + req.file.filename;
    await pool.query("UPDATE users SET profile_pic_url = $1 WHERE id = $2", [url, req.session.userId]);
    req.session.user.profilePicUrl = url; res.redirect("/dashboard");
});
app.get("/unlock-paid", async (req, res) => {
    if (!req.session.userId) return res.redirect("/login");
    await unlockStudentTerm(req.session.userId, "PRIMARY_1", "1");
    res.redirect("/dashboard");
});

// WROUTES_START
app.post("/wallet/topup", (req, res) => {
  if (!req.session.userId) return res.redirect("/login");
  const amt = Math.round(Number(req.body.amount || 0));
  if (isNaN(amt) || amt < 500 || amt > 50000) return res.redirect("/dashboard?wmsg=invalid");
  const payload = JSON.stringify({
    email: req.session.user.email,
    amount: amt * 100,
    currency: "NGN", ...(_sub?{subaccount:_sub,transaction_charge:_chg}:{}),
    callback_url: `${req.headers["x-forwarded-proto"] || req.protocol}://${req.get("host")}/paystack/callback`,
    metadata: { purpose: "wallet_topup", user_id: req.session.userId }
  });
  const pReq = https.request({ hostname: "api.paystack.co", port: 443, path: "/transaction/initialize", method: "POST", headers: { Authorization: "Bearer " + String(process.env.PAYSTACK_SECRET_KEY || "").trim(), "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } }, pRes => {
    let c = []; pRes.on("data", x => c.push(x));
    pRes.on("end", () => { try { const d = JSON.parse(Buffer.concat(c).toString()); if (d.status && d.data && d.data.authorization_url) return res.redirect(d.data.authorization_url); res.redirect("/dashboard?wmsg=err"); } catch (e) { res.redirect("/dashboard?wmsg=err"); } });
  });
  pReq.on("error", () => res.redirect("/dashboard?wmsg=err"));
  pReq.write(payload); pReq.end();
});
app.post("/wallet/unlock-term", async (req, res) => {
  if (!req.session.userId) return res.redirect("/login");
  const cid = String(req.body.classId || "").trim().toUpperCase(), tn = String(req.body.termNumber || "").trim();
  if (!cid || !["1", "2", "3"].includes(tn)) return res.redirect("/dashboard?wmsg=err");
  try {
    const sub = await pool.query("SELECT 1 FROM subscriptions WHERE user_id = $1 AND academic_class = $2 AND term_number = $3", [req.session.userId, cid, tn]);
    if (sub.rows.length > 0) return res.redirect("/dashboard?wmsg=already");
    let wFee=6000;const uw0=await pool.query("SELECT school_name FROM users WHERE id=$1",[req.session.userId]);const snw0=String((uw0.rows&&uw0.rows[0]&&uw0.rows[0].school_name)||"").trim();if(snw0&&snw0!=="General"){const fw0=await pool.query("SELECT COALESCE(term_fee_naira,6000) AS fee FROM users WHERE is_admin=TRUE AND LOWER(TRIM(school_name))=LOWER(TRIM($1)) LIMIT 1",[snw0]);if(fw0.rows&&fw0.rows[0])wFee=Number(fw0.rows[0].fee||6000);}const ded = await pool.query("UPDATE users SET wallet_balance = wallet_balance - $2 WHERE id = $1 AND COALESCE(wallet_balance, 0) >= $2 RETURNING wallet_balance", [req.session.userId, wFee]);
    if (ded.rows.length === 0) return res.redirect("/dashboard?wmsg=low");
    await pool.query("INSERT INTO wallet_ledger (user_id, reference, amount, kind, note) VALUES ($1, $2, $3, $4, $5)", [req.session.userId, "ULK-" + req.session.userId + "-" + Date.now(), -wFee, "UNLOCK", "Unlocked " + cid + " T" + tn]);
    await unlockStudentTerm(req.session.userId, cid, tn);
    res.redirect("/dashboard?wmsg=unlocked");
  } catch (e) { res.redirect("/dashboard?wmsg=err"); }
});
// WROUTES_END
app.get("/logout", (req, res) => req.session.destroy(() => res.redirect("/login")));

// CLOUD_DOWNLOAD_FALLBACK
app.get(/^\/download\/(https?:\/\/.*)$/, (req, res) => res.redirect(req.params[0]));
app.listen(process.env.PORT || 3000, () => console.log("Server running"));
















































