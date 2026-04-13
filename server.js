// ─────────────────────────────────────────────
//  Funny AI Quiz — server.js
//  Hackathon Backend Foundation
// ─────────────────────────────────────────────

require("dotenv").config();

const express = require("express");
const sqlite3 = require("sqlite3").verbose();
const multer  = require("multer");
const path    = require("path");
const fs      = require("fs");
const { v4: uuidv4 } = require("uuid");

// ── Constants ─────────────────────────────────
const PORT         = process.env.PORT || 3000;
const DB_PATH      = path.join(__dirname, "db", "quiz.db");
const UPLOADS_DIR  = path.join(__dirname, "uploads");
const PUBLIC_DIR   = path.join(__dirname, "public");
const DEBUG_LOG_DIR = path.join(__dirname, "debug_logs");
const MAX_FILE_MB  = parseInt(process.env.MAX_FILE_SIZE_MB || "5", 10);

// ── Ensure required directories exist ─────────
[UPLOADS_DIR, path.join(__dirname, "db")].forEach((dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});
// Ensure debug log directory exists for OCR/debug dumps
if (!fs.existsSync(DEBUG_LOG_DIR)) fs.mkdirSync(DEBUG_LOG_DIR, { recursive: true });

// ════════════════════════════════════════════
//  DATABASE SETUP
// ════════════════════════════════════════════
const db = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error("❌  Database connection failed:", err.message);
    process.exit(1);
  }
  console.log("✅  Connected to SQLite database.");
});

// WAL mode — multi-user concurrent reads/writes
db.serialize(() => {
  db.run("PRAGMA journal_mode = WAL;");
  db.run("PRAGMA foreign_keys = ON;");

  // ── quizzes table ──────────────────────────
  db.run(`
    CREATE TABLE IF NOT EXISTS quizzes (
      id         TEXT PRIMARY KEY,
      topic      TEXT NOT NULL,
      share_id   TEXT UNIQUE NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  // ── questions table ────────────────────────
  db.run(`
    CREATE TABLE IF NOT EXISTS questions (
      id             TEXT PRIMARY KEY,
      quiz_id        TEXT NOT NULL,
      question_text  TEXT NOT NULL,
      image_path     TEXT,
      options        TEXT NOT NULL,   -- JSON array  ["A","B","C","D"]
      correct_answer TEXT NOT NULL,
      correct_index_hash TEXT,
      roast_comment  TEXT,            -- AI's funny burn on wrong answers
      explanation    TEXT,            -- Correct answer explanation
      created_at     TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
    )
  `);

  // ── quiz_results table — leaderboard ──────────────
  db.run(`
    CREATE TABLE IF NOT EXISTS quiz_results (
      id         TEXT PRIMARY KEY,
      quiz_id    TEXT NOT NULL,
      player     TEXT NOT NULL DEFAULT 'Anonim',
      score      INTEGER NOT NULL,
      total      INTEGER NOT NULL,
      pct        INTEGER NOT NULL,
      played_at  TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
    )
  `);

  console.log("✅  Database tables ready.");

  // ---- Migration: ensure correct_index_hash column exists for older DBs ----
  db.all("PRAGMA table_info(questions)", (err, cols) => {
    if (err) { console.error('Migration check failed:', err.message); return; }
    const hasCol = Array.isArray(cols) && cols.find(c => c && c.name === 'correct_index_hash');
    if (!hasCol) {
      db.run("ALTER TABLE questions ADD COLUMN correct_index_hash TEXT", (aErr) => {
        if (aErr) console.error('Failed to add correct_index_hash column:', aErr.message);
        else console.log('✅  Migration: added correct_index_hash column to questions');
      });
    }
  });
});

// ════════════════════════════════════════════
//  MULTER — File Upload Configuration
// ════════════════════════════════════════════
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext      = path.extname(file.originalname).toLowerCase();
    const uniqueName = `${uuidv4()}${ext}`;
    cb(null, uniqueName);
  },
});

const fileFilter = (_req, file, cb) => {
  const allowed = ["image/jpeg", "image/png", "image/gif", "image/webp"];
  if (allowed.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Only image files are allowed (jpg, png, gif, webp)."), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024 },
});

// ════════════════════════════════════════════
//  EXPRESS APP
// ════════════════════════════════════════════
const app = express();

// ── CORS ──────────────────────────────────────
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// ── Body parsers ──────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ── Static files ──────────────────────────────
app.use(express.static(PUBLIC_DIR));
app.use("/uploads", express.static(UPLOADS_DIR));

// ════════════════════════════════════════════
//  ROUTES
// ════════════════════════════════════════════

// Home
app.get("/", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

// ── Health check ──────────────────────────────
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// ── Upload image ──────────────────────────────
// POST /api/upload  →  { url: "/uploads/<filename>" }
app.post("/api/upload", upload.single("image"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded." });
  res.json({ url: `/uploads/${req.file.filename}` });
});

// ── Create quiz ───────────────────────────────
// POST /api/quizzes  body: { topic }
app.post("/api/quizzes", (req, res) => {
  const { topic } = req.body;
  if (!topic) return res.status(400).json({ error: "topic is required." });

  const id       = uuidv4();
  const share_id = uuidv4().replace(/-/g, "").slice(0, 10);

  db.run(
    "INSERT INTO quizzes (id, topic, share_id) VALUES (?, ?, ?)",
    [id, topic, share_id],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      res.status(201).json({ id, topic, share_id });
    }
  );
});

// ── Get quiz by share_id ──────────────────────
// GET /api/quizzes/:share_id
// Xavfsizlik: correct_answer ochiq yuborilmaydi — HMAC hash yuboriladi
const crypto = require("crypto");
const QUIZ_SECRET = process.env.QUIZ_SECRET || "funny-quiz-secret-2025";

// Hash: plain SHA-256(idx.toString()) — no secret, client reproducible
// Frontend: SubtleCrypto SHA-256( idx.toString() )
function hashAnswer(questionId, correctIndex) {
  return crypto
    .createHash("sha256")
    .update(correctIndex.toString())
    .digest("hex");
  // NOTE: questionId used only for logging — not in hash (client parity)
}

app.get("/api/quizzes/:share_id", (req, res) => {
  db.get(
    "SELECT * FROM quizzes WHERE share_id = ?",
    [req.params.share_id],
    (err, quiz) => {
      if (err)   return res.status(500).json({ error: err.message });
      if (!quiz) return res.status(404).json({ error: "Quiz not found." });

      db.all(
        "SELECT * FROM questions WHERE quiz_id = ?",
        [quiz.id],
        (err2, questions) => {
          if (err2) return res.status(500).json({ error: err2.message });

          const parsed = questions.map((q) => {
            const opts = JSON.parse(q.options);
            return {
              id:            q.id,
              question_text: q.question_text,
              image_path:    q.image_path,
              options:       opts,
              roast_comment: q.roast_comment,
              explanation:   q.explanation,
              // prefer stored correct_index_hash (if migration already ran), otherwise compute from correct_answer
              hashed_answer: q.correct_index_hash || (function() {
                const opts = JSON.parse(q.options);
                const idx  = opts.indexOf(q.correct_answer);
                return hashAnswer(q.id, idx >= 0 ? idx : 0);
              })(),
              // correct_answer va correct_index YUBORILMAYDI
            };
          });

          res.json({ ...quiz, questions: parsed });
        }
      );
    }
  );
});

// ── Check answer (hashed verification) ──────────
// POST /api/check-answer  { question_id, chosen_index }
app.post("/api/check-answer", (req, res) => {
  const { question_id, chosen_index } = req.body;
  if (question_id === undefined || chosen_index === undefined) {
    return res.status(400).json({ error: "question_id va chosen_index kerak." });
  }

  db.get("SELECT correct_answer, options, correct_index_hash FROM questions WHERE id = ?", [question_id], (err, row) => {
    if (err || !row) return res.status(404).json({ error: "Savol topilmadi." });

    const opts = JSON.parse(row.options);

    // If the DB has a stored correct_index_hash, verify by hashing the provided chosen_index.
    if (row.correct_index_hash) {
      try {
        const providedHash = crypto.createHash('sha256').update(String(chosen_index)).digest('hex');
        const isCorrect = providedHash === row.correct_index_hash;
        return res.json({ correct: isCorrect, used_hash: true, expected_hash: row.correct_index_hash });
      } catch (e) {
        // fallback to legacy behavior below
        console.warn('Hash comparison failed, falling back to legacy check:', e && e.message);
      }
    }

    // Legacy fallback: derive correct index from correct_answer text
    const corrIdx = opts.indexOf(row.correct_answer);
    const isCorrect = parseInt(chosen_index) === corrIdx;
    const expectedHash = hashAnswer(question_id, corrIdx);
    res.json({ correct: isCorrect, correct_index: corrIdx, expected_hash: expectedHash, used_hash: false });
  });
});

// ── Save quiz result (leaderboard) ────────────────
// POST /api/quizzes/:quiz_id/results  { player, score, total }
app.post("/api/quizzes/:quiz_id/results", (req, res) => {
  const { quiz_id } = req.params;
  const { player = "Anonim", score, total } = req.body;
  if (score === undefined || total === undefined) {
    return res.status(400).json({ error: "score va total kerak." });
  }
  const id  = uuidv4();
  const pct = Math.round((score / total) * 100);
  db.run(
    "INSERT INTO quiz_results (id, quiz_id, player, score, total, pct) VALUES (?,?,?,?,?,?)",
    [id, quiz_id, String(player).slice(0, 40), score, total, pct],
    (err) => {
      if (err) return res.status(500).json({ error: err.message });
      res.status(201).json({ id, player, score, total, pct });
    }
  );
});

// ── Stats / Leaderboard ───────────────────────────
// GET /api/quizzes/:quiz_id/stats
app.get("/api/quizzes/:quiz_id/stats", (req, res) => {
  const { quiz_id } = req.params;
  db.all(
    `SELECT player, score, total, pct, played_at
     FROM quiz_results WHERE quiz_id = ?
     ORDER BY pct DESC, played_at DESC LIMIT 50`,
    [quiz_id],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ quiz_id, results: rows });
    }
  );
});

// ── Add question to quiz ──────────────────────
// POST /api/quizzes/:quiz_id/questions
app.post("/api/quizzes/:quiz_id/questions", upload.single("image"), (req, res) => {
  const { quiz_id } = req.params;
  const { question_text, options, correct_answer, roast_comment, explanation } = req.body;

  if (!question_text || !options || !correct_answer) {
    return res.status(400).json({ error: "question_text, options, correct_answer are required." });
  }

  // options can arrive as JSON string or raw array
  let optionsJson;
  try {
    optionsJson = typeof options === "string" ? options : JSON.stringify(options);
    JSON.parse(optionsJson); // validate
  } catch {
    return res.status(400).json({ error: "options must be a valid JSON array." });
  }

  const id         = uuidv4();
  const image_path = req.file ? `/uploads/${req.file.filename}` : null;

  // Compute correct_index_hash: prefer explicit correct_index field; otherwise derive from correct_answer
  let correctIndexHash = null;
  try {
    if (req.body.correct_index !== undefined) {
      const cidx = Number(req.body.correct_index);
      if (!Number.isNaN(cidx)) {
        correctIndexHash = crypto.createHash('sha256').update(String(cidx)).digest('hex');
      }
    } else if (correct_answer) {
      const optsArr = JSON.parse(optionsJson);
      const corrIdx = optsArr.indexOf(correct_answer);
      if (corrIdx >= 0) correctIndexHash = crypto.createHash('sha256').update(String(corrIdx)).digest('hex');
    }
  } catch (e) {
    // ignore hashing errors
  }

  db.run(
    `INSERT INTO questions
       (id, quiz_id, question_text, image_path, options, correct_answer, roast_comment, explanation, correct_index_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, quiz_id, question_text, image_path, optionsJson, correct_answer, roast_comment || null, explanation || null, correctIndexHash],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      res.status(201).json({
        id, quiz_id, question_text, image_path,
        options: JSON.parse(optionsJson), correct_answer,
        roast_comment, explanation,
      });
    }
  );
});

// ════════════════════════════════════════════════════
//  GEMINI AI  v8  —  gemini-2.0-flash  |  6-key rotation
//  Mock O'CHIRILGAN: real xatolar to'liq ko'rinadi
// ════════════════════════════════════════════════════
const https = require("https");


// ── 1. Groq API kalitlari (Round-robin) ──────────
// .env da GROQ_API_KEY1 ... GROQ_API_KEY6 bo'lishi kerak
// https://console.groq.com/keys dan bepul olinadi
const AI_KEYS = [
  process.env.GROQ_API_KEY1,
  process.env.GROQ_API_KEY2,
  process.env.GROQ_API_KEY3,
  process.env.GROQ_API_KEY4,
  process.env.GROQ_API_KEY5,
  process.env.GROQ_API_KEY6,
].filter(Boolean);

if (AI_KEYS.length === 0) {
  console.error("❌  .env da GROQ_API_KEY topilmadi!");
} else {
  console.log("✅  Groq: " + AI_KEYS.length + " ta kalit yuklandi | model: llama-3.3-70b-versatile");
}

let keyIndex = 0;

// ── 2. System Prompt (vision-first, strict OCR + humor rules) ──
const SYSTEM_PROMPT = `DIQQAT: FOYDALANUVCHI RASM YUBORDI. SIZNING BIRINCHI VA ASOSIY VAZIFANGIZ — RASMDAGI MATNNI (OCR) TO'LIQ VA ANIQLIK BILAN O'QISHDIR.

QAT'IY QOIDALAR:
• Agar rasm yuborilgan bo'lsa, avvalo RASMDAGI MATNNI (OCR) to'liq chiqarib bering: barcha matn, raqamlar, jadval hujayralari, formulalar va sarlavhalar.
• Savollar FAQAT VA FAQAT shu rasmdagi MATN va ko'rinadigan vizual elementlarga asoslanishi shart. Rasm tashqarisidagi hech qanday ma'lumot yoki oldingi bazadagi savollar ishlatilmaydi.
• "Geometriya" yoki umumiy/random mavzularni tasodifan ham tuzish qat'iyan man etiladi — savol FAKT sifatida rasmdagi matnga bog'liq bo'lishi kerak.

HUMOR QOIDALARI (rasmga mos):
• serious: akademik, juda oz hazil.
• balanced: engil va rasm mazmuniga mos hazil.
• savage: (agar tanlangan) — rasm mazmuni yoki matn murakkabligi asosida kreativ, lekin haqoratga bormaydigan piching.

OUTPUT FORMAT (QATIY): MODEL JAVOBINI FAQAT PLAIN TEXT (OCR NATIJASI) YOKI JSON DA BERIShI KERAK. Agar bu funksiya OCR uchun chaqirilsa, PLAIN TEXT (OCR) talab qilinadi.
`;

// ── 3. Mock fallback (barcha kalit ishlamasa) ─────
function buildMockQuestions(topic, count) {
  const tpl = [
    { q: topic + " sohasida eng asosiy tushuncha?",
      opts: ["Birinchi variant","Ikkinchi variant","Uchinchi variant","To'rtinchi variant"],
      a: 0, e: "Mock rejim — API kalitlarini tekshiring",
      r: "Bilmabsiz?! Uyga boring, kitob o'qing! 📚" },
    { q: topic + " haqida qaysi fikr to'g'ri?",
      opts: ["Ha, to'g'ri","Balki to'g'ri","Deyarli to'g'ri","Noto'g'ri"],
      a: 0, e: "Haqiqiy javob uchun API kalitini tekshiring",
      r: "AI uxlab qoldi, siz ham o'ylabsiz-da 🤖" },
    { q: topic + " bo'yicha qaysi raqam to'g'ri?",
      opts: ["42","41","43","44"],
      a: 0, e: "42 — koinot javobi 😄",
      r: "42 ni bilmadingizmi?! Bu hamma savolning javobi! 🌌" },
    { q: topic + " ning asosiy maqsadi nima?",
      opts: ["Bilim berish","Vaqt o'tkazish","Pul topish","Uxlash"],
      a: 0, e: "Bilim — kuch!",
      r: "Uxlash deysizmi?! O'zingiz uxlab qolibsiz! 😴" },
    { q: topic + " bo'yicha mutaxassis kim?",
      opts: ["Ko'p o'qigan","Ko'p uxlagan","Ko'p yegan","Ko'p gaplashgan"],
      a: 0, e: "Bilim va tajriba — mutaxassislikning asosi!",
      r: "Ko'p yegan mutaxassis?! Oshxona qidiryapsizmi?! 🍽️" },
  ];
  return Array.from({ length: Math.min(count, 5) }, (_, i) => ({
    question_text: tpl[i % tpl.length].q,
    options:       tpl[i % tpl.length].opts,
    correct_index: tpl[i % tpl.length].a,
    explanation:   tpl[i % tpl.length].e,
    roast_comment: tpl[i % tpl.length].r,
    _mock:         true,
  }));
}

// ── 3. Toza JSON parser (Groq/Llama uchun kuchaytirilgan) ──
// Llama ba'zan {"questions":[...]} yoki ortiqcha matn qo'shadi.
// Bu funksiya har qanday formatdan massivni ajratib oladi.
function safeParseJSON(raw) {
  if (!raw || typeof raw !== "string") {
    throw new Error("safeParseJSON: bo'sh yoki string emas (" + (typeof raw) + ")");
  }

  console.log("   [parse] uzunlik:" + raw.length + " | boshi: " + raw.slice(0, 80).replace(/\n/g," "));

  // 1. Markdown fence tozalash
  let s = raw.replace(/```json\s*/gi, "").replace(/```\s*/gi, "").trim();

  // 2. USTUVORLIK: to'g'ridan [ ... ] massivni qidirish va parse qilish
  const arrStart = s.indexOf("[");
  const arrEnd   = s.lastIndexOf("]");
  if (arrStart !== -1 && arrEnd > arrStart) {
    try {
      const parsed = JSON.parse(s.slice(arrStart, arrEnd + 1));
      if (Array.isArray(parsed) && parsed.length > 0) {
        console.log("   [parse] massiv: " + parsed.length + " ta element");
        return parsed;
      }
    } catch(e) {
      console.warn("   [parse] massiv parse xato: " + e.message.slice(0,60));
    }
  }

  // 3. { ... } obyektni parse qilish — wrapper kalitini qidirish
  const objStart = s.indexOf("{");
  const objEnd   = s.lastIndexOf("}");
  if (objStart !== -1 && objEnd > objStart) {
    try {
      const parsed = JSON.parse(s.slice(objStart, objEnd + 1));
      // Keng qidiruv: questions, items, data, results, yoki istalgan kalit
      const knownKeys = ["questions","items","savollar","data","results","quiz"];
      for (const key of knownKeys) {
        if (Array.isArray(parsed[key]) && parsed[key].length > 0) {
          console.log("   [parse] '" + key + "' ichida: " + parsed[key].length + " ta element");
          return parsed[key];
        }
      }
      // Biror boshqa kalit ostida massiv bor?
      for (const key of Object.keys(parsed)) {
        if (Array.isArray(parsed[key]) && parsed[key].length > 0) {
          console.log("   [parse] '" + key + "' ichida: " + parsed[key].length + " ta element");
          return parsed[key];
        }
      }
      // Obyektning o'zi bitta savol bo'lsa
      if (parsed.question || parsed.question_text) {
        console.log("   [parse] yakka obyekt savolga aylantirilyapti");
        return [parsed];
      }
    } catch(e) {
      console.warn("   [parse] obyekt parse xato: " + e.message.slice(0,60));
    }
  }

  throw new Error("safeParseJSON: JSON topilmadi. Raw: " + raw.slice(0, 150));
}



// ── 4. httpsPost — Groq OpenAI-compatible endpoint ─
// POST https://api.groq.com/openai/v1/chat/completions
// Authorization: Bearer <apiKey>
function httpsPost(apiKey, bodyObj) {
  return new Promise((resolve, reject) => {
    const bodyStr = JSON.stringify(bodyObj);

    const options = {
      hostname: "api.groq.com",
      port:     443,
      path:     "/openai/v1/chat/completions",
      method:   "POST",
      headers: {
        "Content-Type":   "application/json",
        "Content-Length": Buffer.byteLength(bodyStr),
        "Authorization":  "Bearer " + apiKey,
        "User-Agent":     "funny-ai-quiz/1.0",
      },
      timeout: 40000,
    };

    console.log("   -> POST https://api.groq.com/openai/v1/chat/completions");

    const req = https.request(options, (httpRes) => {
      let data = "";
      httpRes.on("data", chunk => { data += chunk; });
      httpRes.on("end", () => {
        console.log("   <- HTTP " + httpRes.statusCode + " (" + data.length + " bayt)");
        try {
          const parsed = JSON.parse(data);
          if (httpRes.statusCode >= 400) {
            const msg = parsed?.error?.message || data.slice(0, 200);
            const err = new Error("Groq API " + httpRes.statusCode + ": " + msg);
            err.statusCode = httpRes.statusCode;
            reject(err);
          } else {
            resolve(parsed);
          }
        } catch (e) {
          reject(new Error("Response JSON parse xato: " + data.slice(0, 150)));
        }
      });
    });

    req.on("error",   e  => reject(new Error("Network xato: " + e.message)));
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("Request timeout (40s)"));
    });

    req.write(bodyStr);
    req.end();
  });
}

// ── 5. callAI — Groq javobini parse qiladi ────────
// Groq OpenAI format: choices[0].message.content
async function callAI(apiKey, userPrompt, maxTokens, humorLevel) {
  // JSON mode ishlatganda Groq/Llama {"questions":[...]} wrapperi bilan qaytaradi.
  // safeParseJSON shu wrapperni avto-ochadi.
  const STRICT_SUFFIX =
    "\n\n⚠️  QATIY QOIDA: Javobni faqat JSON formatida ber." +
    "\nFormatlar (ikkalasi ham qabul qilinadi):" +
    "\n  a) To'g'ridan massiv:  [{\"question\":\"...\",\"options\":[...],\"answer\":0,\"explanation\":\"...\",\"roast\":\"...\"}]" +
    "\n  b) Wrapper:           {\"questions\":[{...}]}" +
    "\nHech qanday tushuntirish, markdown, yoki qo'shimcha matn BO'LMASIN.";

  const body = {
    model:           "llama-3.3-70b-versatile",
    temperature:     0.8,
    max_tokens:      maxTokens,
    response_format: { type: "json_object" },   // Groq JSON mode
    messages: [
      { role: "system", content: SYSTEM_PROMPT +
          (humorLevel ? "\n\nHUMOR DARAJASI: " + humorLevel.toUpperCase() + "\n" +
            (humorLevel === "serious"
              ? "Faqat quruq faktlar. Hazil, piching, kulgu YO'Q. Jiddiy ton."
              : humorLevel === "savage"
              ? "VAHSHIY SAVAGE rejim! Roast jumlalari keskin, tig'iz va hayratlanarli darajada o'tkir bo'lsin. Adabiy til, lekin hech bir mulohaza yo'q. Misol darajasi: 'Sizning javobingizni ko'rib, Google ham o'zini o'chirib qo'ydi.'"
              : "") : "") +
          STRICT_SUFFIX },
      { role: "user",   content: userPrompt },
    ],
  };

  const data = await httpsPost(apiKey, body);

  // ✅ choices[0].message.content — Groq/OpenAI standart javob joyi
  const rawText = data?.choices?.[0]?.message?.content;

  if (!rawText) {
    const reason  = data?.choices?.[0]?.finish_reason || "UNKNOWN";
    const snippet = JSON.stringify(data).slice(0, 250);
    throw new Error("Groq bosh javob. finish_reason=" + reason + " | " + snippet);
  }

  // safeParseJSON: [ ... ] yoki { questions: [...] } — ikkalasini ham tushunadi
  return safeParseJSON(rawText);
}

// ── 6. Round-robin retry + 429 pauza ─────────────
async function generateWithRotation(prompt, maxTokens, humorLevel) {
  maxTokens = maxTokens || 4096;

  // Kalit yo'q — mock qaytarish uchun null
  if (AI_KEYS.length === 0) {
    console.error("AI_KEYS bosh — .env faylni tekshiring");
    return null;
  }

  const total  = AI_KEYS.length;
  const errors = [];

  for (let attempt = 0; attempt < total; attempt++) {
    const idx   = keyIndex % total;
    keyIndex    = (keyIndex + 1) % total;
    const key   = AI_KEYS[idx];
    const label = "KEY" + (idx + 1);

    try {
      console.log("\n[" + label + "] urinish " + (attempt + 1) + "/" + total);
      const result = await callAI(key, prompt, maxTokens, humorLevel);
      console.log("[" + label + "] muvaffaqiyat! " + result.length + " ta element.\n");
      return result;

    } catch (err) {
      const msg        = err?.message || String(err);
      const statusCode = err?.statusCode || 0;
      errors.push("[" + label + "]: " + msg.slice(0, 120));
      console.error("[" + label + "] XATO: " + msg.slice(0, 120));

      // 429 Quota Exceeded — keyingi kalitdan oldin 2 soniya kutish
      if (statusCode === 429) {
        console.warn("   429 limit! 2 soniya pauza...");
        await new Promise(r => setTimeout(r, 2000));
      }
    }
  }

  // Barcha kalitlar ishlamadi — mock uchun null qaytarish
  console.error("Barcha " + total + " ta kalit ishlamadi:");
  errors.forEach(e => console.error("  " + e));
  return null;
}
// ── 7. Normalize helper ───────────────────────────
// Groq Llama turli kalit nomlari ishlatishi mumkin:
//   question / question_text / text / q
//   answer   / correct_index / correctIndex / correct
//   roast    / roast_comment / piching / feedback
function normalizeQuestions(raw, maxCount) {
  const results = [];

  for (const q of raw) {
    if (!q || typeof q !== "object") continue;

    // Savol matni — qaysi kalit bo'lmasin
    const text = q.question || q.question_text || q.text || q.q || q.savol || "";
    if (!text) {
      console.warn("   [normalize] savol matni topilmadi:", JSON.stringify(q).slice(0,80));
      continue;
    }

    // Options — massiv bo'lishi shart
    const opts = q.options || q.variants || q.choices || q.javoblar || [];
    if (!Array.isArray(opts) || opts.length < 2) {
      console.warn("   [normalize] options topilmadi:", JSON.stringify(q).slice(0,80));
      continue;
    }

    // To'g'ri javob indeksi
    let idx = 0;
    if      (typeof q.answer        === "number") idx = q.answer;
    else if (typeof q.correct_index === "number") idx = q.correct_index;
    else if (typeof q.correctIndex  === "number") idx = q.correctIndex;
    else if (typeof q.correct       === "number") idx = q.correct;
    else if (typeof q.togri         === "number") idx = q.togri;

    results.push({
      question_text: text,
      options:       opts.slice(0, 4),
      correct_index: Math.min(Math.max(idx, 0), opts.length - 1),
      explanation:   q.explanation || q.izoh    || q.tushuntirish || "",
      roast_comment: q.roast       || q.roast_comment || q.piching || q.feedback || "",
    });

    if (results.length >= maxCount) break;
  }

  console.log("   [normalize] " + raw.length + " ta raw → " + results.length + " ta tayyor savol");
  return results;
}



// ════════════════════════════════════════════════════
//  Vision/OCR — rasmdan matn chiqarish (Groq Vision)
// ════════════════════════════════════════════════════
function fileToBase64(filePath) {
  return fs.readFileSync(filePath).toString("base64");
}

// Use Groq vision-capable model for OCR and visual analysis.
// Sends the image as a data:<mime>;base64,<data> payload and returns plain text containing
// OCRed text and visual details. Strictly instructs the model to rely ONLY on the image.
async function extractTextFromImage(filePath, apiKey) {
  try {
    // If no API key provided, skip remote OCR and write a debug entry
    if (!apiKey) {
      console.warn('   [OCR] No API key provided — skipping remote OCR for', path.basename(filePath));
      try {
        const preview = { file: path.basename(filePath), skipped: true, timestamp: new Date().toISOString() };
        const fn = `${Date.now()}_${path.basename(filePath)}.skip.json`;
        fs.writeFileSync(path.join(DEBUG_LOG_DIR, fn), JSON.stringify(preview, null, 2));
      } catch (e) { console.warn('   [OCR] failed to write skip debug file:', e && e.message); }
      return null;
    }
    // Read file as base64 (Groq expects data URI inside image_url)
    const base64Image = fs.readFileSync(filePath, { encoding: 'base64' });
    const ext = path.extname(filePath).slice(1).toLowerCase();
    const mime = (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg' : 'image/' + ext;

    // Use Groq vision-capable model (explicit)
    const MODEL = process.env.GROQ_VISION_MODEL || 'llama-3.2-11b-vision-preview';

    // Force OCR-first behavior in the system instruction
    const systemInstr = SYSTEM_PROMPT + "\n\nFORCE_OCR: Agar rasm berilgan bo'lsa, hozir VA FAZILAT bilan rasmdagi MATNNI (OCR) o'qish - boshlang'ich vazifadir. Barcha ichki bilimlarni chetga surib, faqat rasmdagi matn va ko'rinadigan elementlarga tayaning. Tasodifiy/geometriya mavzularni tuzish qat'iyan man etiladi.";

    // Build user content array: first a short instruction, then the image_url with data URI
    const userContentArray = [
      { type: 'text', text: "Iltimos, ushbu rasmda ko'rinadigan barcha MATNNI (OCR) to'liq va aniq chiqarib bering. Javob plain text bo'lsin; agar savol tuzish kerak bo'lsa, uni keyingi qadamda alohida chaqirish bilan bajaring." },
      { type: 'image_url', image_url: { url: `data:${mime};base64,${base64Image}` } }
    ];

    const body = {
      model: MODEL,
      temperature: 0.0,
      max_tokens: 1600,
      messages: [
        { role: 'system', content: systemInstr },
        { role: 'user', content: userContentArray }
      ]
    };
    // Call remote API
    const resp = await httpsPost(apiKey, body);
    const rawText = resp?.choices?.[0]?.message?.content;
    if (!rawText) {
      // Write debug dump with request and response for troubleshooting
      try {
        const dump = { file: path.basename(filePath), body, response: resp || null, timestamp: new Date().toISOString() };
        const fn = `${Date.now()}_${path.basename(filePath)}.json`;
        fs.writeFileSync(path.join(DEBUG_LOG_DIR, fn), JSON.stringify(dump, null, 2));
        console.warn('   [OCR] No textual content in response — wrote debug to', fn);
      } catch (e) { console.warn('   [OCR] failed to write debug file:', e && e.message); }
      return null;
    }

    const text = (typeof rawText === 'string') ? rawText.trim() : JSON.stringify(rawText);
    console.log('   [OCR] ' + (text.slice ? text.slice(0, 400) : String(text)).replace(/\n/g, ' '));

    // Write request+response+extracted text for debugging
    try {
      const dump = { file: path.basename(filePath), request: body, response: resp, ocr_text: text, timestamp: new Date().toISOString() };
      const fn = `${Date.now()}_${path.basename(filePath)}.json`;
      fs.writeFileSync(path.join(DEBUG_LOG_DIR, fn), JSON.stringify(dump, null, 2));
      console.log('   [OCR] debug written ->', fn);
    } catch (e) {
      console.warn('   [OCR] failed to write debug file:', e && e.message);
    }

    return text || null;
  } catch (err) {
    console.error('extractTextFromImage error:', err && err.message ? err.message : err);
    return null;
  }
}

// Generate questions directly from an image by sending the image in the same request to Groq
async function generateQuestionsFromImage(filePath, apiKey, qty, humorLevel) {
  if (!apiKey) {
    console.warn('   [Vision-Gen] No API key for generateQuestionsFromImage');
    return null;
  }

  try {
    const base64Image = fs.readFileSync(filePath, { encoding: 'base64' });
    const ext = path.extname(filePath).slice(1).toLowerCase();
    const mime = (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg' : 'image/' + ext;
    const MODEL = process.env.GROQ_VISION_MODEL || 'llama-3.2-11b-vision-preview';

    const systemInstr = SYSTEM_PROMPT + "\n\nSTRICT: You MUST use only the image content to create questions. DO NOT hallucinate. Output EXACTLY a JSON array of objects as: [{\"question_text\":..., \"options\": [...], \"correct_index\":0, \"explanation\":..., \"roast_comment\":...}, ...]";

    const userContentArray = [
      { type: 'text', text: `Please generate exactly ${qty} quiz questions based ONLY on the image (no outside knowledge). Each question must have 4 options. Return a JSON array only.` },
      { type: 'image_url', image_url: { url: `data:${mime};base64,${base64Image}` } }
    ];

    const body = {
      model: MODEL,
      temperature: 0.6,
      max_tokens: Math.min(8192, 3500 + qty * 200),
      messages: [
        { role: 'system', content: systemInstr },
        { role: 'user', content: userContentArray }
      ]
    };

    const resp = await httpsPost(apiKey, body);
    const rawText = resp?.choices?.[0]?.message?.content;

    // write debug dump
    try {
      const dump = { file: path.basename(filePath), method: 'generateQuestionsFromImage', request: body, response: resp, timestamp: new Date().toISOString() };
      const fn = `${Date.now()}_${path.basename(filePath)}.gen.json`;
      fs.writeFileSync(path.join(DEBUG_LOG_DIR, fn), JSON.stringify(dump, null, 2));
      console.log('   [Vision-Gen] debug written ->', fn);
    } catch (e) { console.warn('   [Vision-Gen] failed to write debug file:', e && e.message); }

    if (!rawText) return null;
    // If Groq returned an object, stringify; otherwise keep the string
    const rawStr = (typeof rawText === 'string') ? rawText : JSON.stringify(rawText);
    try {
      const parsed = safeParseJSON(rawStr);
      return parsed;
    } catch (e) {
      console.warn('   [Vision-Gen] safeParseJSON failed:', e && e.message);
      return null;
    }
  } catch (err) {
    console.error('generateQuestionsFromImage error:', err && err.message ? err.message : err);
    return null;
  }
}

// ════════════════════════════════════════════════════
//  POST /api/generate-options
//  multipart/form-data — rasm yuklash qo'llab-quvvatlanadi
//  BULK  → { topic, count, humor_level, image? }
//  YAKKA → { question_text, humor_level, image_description? }
// ════════════════════════════════════════════════════
app.post("/api/generate-options", upload.single("image"), async (req, res) => {
  const topic         = (req.body.topic          || "").trim();
  const count         = req.body.count;
  const question_text = (req.body.question_text  || "").trim();
  const humorLvl      = (req.body.humor_level    || "balanced").toLowerCase();
  const image_description = req.body.image_description || "";

  // ── BULK rejim ────────────────────────────────────
  if (topic && !question_text) {
    const qty    = Math.min(Math.max(parseInt(count) || 10, 1), 30);
    const maxTok = qty <= 10 ? 3500 : qty <= 20 ? 6000 : 8192;

    // Vision/OCR: rasm yuklangan bo'lsa birinchi navbatda IMAGE->JSON to'g'ridan-to'g'ri so'rab ko'ring
    let visionText = "";
    if (req.file) {
      console.log("   [Vision] Rasm: " + req.file.filename);
      // Attempt direct image->questions generation (preferred)
      let ocrKey = AI_KEYS.length > 0 ? AI_KEYS[keyIndex % AI_KEYS.length] : null;
      let direct = null;
      if (ocrKey) {
        direct = await generateQuestionsFromImage(req.file.path, ocrKey, qty, humorLvl);
      } else {
        console.warn('   [Vision] No GROQ API keys configured; skipping direct vision generation.');
      }

      if (direct && Array.isArray(direct) && direct.length > 0) {
        // Normalize and return
        const questions = normalizeQuestions(direct, qty);
        if (questions.length > 0) return res.json({ questions, _vision: true, _direct: true });
      }

      // If direct generation failed, fallback to OCR-only then text-prompt generation
      if (AI_KEYS.length > 0) {
        const fallbackKey = AI_KEYS[keyIndex % AI_KEYS.length];
        visionText = await extractTextFromImage(req.file.path, fallbackKey) || "";
      } else {
        visionText = "";
      }
    }

    // Build a strict prompt using OCR text (if available)
    const prompt =
      (visionText
        ? `=== IMAGE_OCR_TEXT_BEGIN ===\n${visionText}\n=== IMAGE_OCR_TEXT_END ===\nUse ONLY the text between IMAGE_OCR_TEXT_BEGIN/END to create exactly ${qty} quiz questions. Do not use external facts.`
        : `Mavzu: "${topic}"`)
      + `\nhumor_level: ${humorLvl}\n` +
      `AYNAN ${qty} ta viktorina savoli tuzib ber.\n- Har bir savol 4 ta variant bo'lsin.\n- Natija: aynan ${qty} ta elementli JSON massiv`;

    try {
      const aiResult = await generateWithRotation(prompt, maxTok, humorLvl);
      if (!aiResult) return res.json({ questions: buildMockQuestions(topic, qty), _mock: true });
      const questions = normalizeQuestions(aiResult, qty);
      if (questions.length === 0) return res.json({ questions: buildMockQuestions(topic, qty), _mock: true });
      return res.json({ questions, _vision: !!visionText });
    } catch (err) {
      console.error("BULK generate xato:", err && err.message ? err.message : err);
      return res.json({ questions: buildMockQuestions(topic, qty), _mock: true });
    }
  }

  // ── YAKKA rejim ───────────────────────────────────
  if (!question_text) {
    return res.status(400).json({ error: "topic yoki question_text kerak." });
  }

  // Vision hint for single question
  let visionHint = image_description;
  if (req.file && !visionHint) {
    let ocrKey = null;
    if (AI_KEYS.length > 0) {
      ocrKey = AI_KEYS[keyIndex % AI_KEYS.length];
    } else {
      console.warn('   [Vision] No GROQ API keys configured; OCR will be skipped for single-question path.');
    }
    visionHint    = await extractTextFromImage(req.file.path, ocrKey) || "";
  }

  const userPrompt = visionHint
    ? ("Savol: \"" + question_text + "\"\nRasm/kontekst: \"" + visionHint + "\"")
    : ("Savol: \"" + question_text + "\"");

  try {
    const aiResult = await generateWithRotation(userPrompt, 1024, humorLvl);
    if (!aiResult || aiResult.length === 0) {
      return res.json({ options: ["To'g'ri javob","Juda yaqin 😅","Mantiqiy lekin yo'q","Noto'g'ri"], correct_index:0, roast:"AI dam olmoqda 😂", explanation:"Mock rejim.", _mock:true });
    }
    const f = aiResult[0];
    const result = {
      options:       (f.options||[]).slice(0,4),
      correct_index: typeof f.answer==="number" ? f.answer : (f.correct_index??0),
      roast:         f.roast||f.roast_comment||"",
      explanation:   f.explanation||"",
    };
    if (result.options.length !== 4) throw new Error("options soni 4 emas");
    return res.json(result);
  } catch (err) {
    console.error("YAKKA generate xato:", err.message);
    return res.json({ options:["To'g'ri javob","Juda yaqin 😅","Mantiqiy lekin yo'q","Noto'g'ri"], correct_index:0, roast:"AI xatolik 😂", explanation:"Mock.", _mock:true });
  }
});


// ── Finalize quiz (save all questions) ────────
// POST /api/finalize
// body: { topic, questions: [{question_text, image_path, options, correct_answer, roast_comment, explanation}] }
app.post("/api/finalize", async (req, res) => {
  const { topic, questions } = req.body;
  if (!topic || !Array.isArray(questions) || questions.length === 0) {
    return res.status(400).json({ error: "topic and questions[] are required." });
  }

  const quiz_id  = uuidv4();
  const share_id = uuidv4().replace(/-/g, "").slice(0, 10);

  db.run(
    "INSERT INTO quizzes (id, topic, share_id) VALUES (?, ?, ?)",
    [quiz_id, topic, share_id],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });

      const stmt = db.prepare(
        `INSERT INTO questions
           (id, quiz_id, question_text, image_path, options, correct_answer, roast_comment, explanation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const q of questions) {
        stmt.run([
          uuidv4(),
          quiz_id,
          q.question_text,
          q.image_path || null,
          JSON.stringify(q.options),
          q.correct_answer,
          q.roast_comment || null,
          q.explanation   || null,
        ]);
      }

      stmt.finalize((err2) => {
        if (err2) return res.status(500).json({ error: err2.message });
        res.status(201).json({ quiz_id, share_id });
      });
    }
  );
});

// ── List all quizzes ──────────────────────────
// GET /api/quizzes
app.get("/api/quizzes", (_req, res) => {
  db.all("SELECT id, topic, share_id, created_at FROM quizzes ORDER BY created_at DESC", [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// ── Multer error handler ──────────────────────
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError || err.message.includes("Only image")) {
    return res.status(400).json({ error: err.message });
  }
  console.error("💥 Unhandled error:", err);
  res.status(500).json({ error: "Internal server error." });
});

// ── 404 fallback ──────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ error: "Route not found." });
});

// ════════════════════════════════════════════
//  START SERVER
// ════════════════════════════════════════════
app.listen(PORT, () => {
  console.log(`\n🚀  Funny AI Quiz server running at http://localhost:${PORT}`);
  console.log(`📁  Uploads  → ${UPLOADS_DIR}`);
  console.log(`🗄️   Database → ${DB_PATH}\n`);
});

// Graceful shutdown
process.on("SIGINT", () => {
  console.log("\n🛑  Shutting down...");
  db.close(() => {
    console.log("✅  Database closed.");
    process.exit(0);
  });
});