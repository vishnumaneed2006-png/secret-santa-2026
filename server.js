const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const Database = require("better-sqlite3");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, "data", "secret-santa.sqlite");

if (!ADMIN_KEY || ADMIN_KEY.length < 24) {
  console.error("Set ADMIN_KEY to a random secret of at least 24 characters.");
  process.exit(1);
}

require("fs").mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
  CREATE TABLE IF NOT EXISTS participants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    recipient_id INTEGER,
    revealed_at TEXT,
    FOREIGN KEY(recipient_id) REFERENCES participants(id)
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

const initialNames = ["Habeeba", "Joyal Benny", "Vishnu"];
const count = db.prepare("SELECT COUNT(*) AS n FROM participants").get().n;
if (count === 0) {
  const insert = db.prepare("INSERT INTO participants(name) VALUES (?)");
  const tx = db.transaction(names => names.forEach(n => insert.run(n)));
  tx(initialNames);
}

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "10kb" }));
app.use(express.static(path.join(__dirname, "public"), { index: "index.html" }));
app.use("/api", rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: true, legacyHeaders: false }));

const getSetting = key => db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value;
const setSetting = (key, value) => db.prepare(
  "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
).run(key, String(value));
const adminOnly = (req, res, next) => {
  const supplied = req.get("x-admin-key") || "";
  const a = Buffer.from(supplied);
  const b = Buffer.from(ADMIN_KEY);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Admin access denied." });
  }
  next();
};
const allParticipants = () => db.prepare(
  "SELECT id, name, recipient_id, revealed_at FROM participants ORDER BY name COLLATE NOCASE"
).all();

app.get("/api/participants", (req, res) => {
  res.json({ participants: db.prepare("SELECT id, name FROM participants ORDER BY name COLLATE NOCASE").all() });
});

app.get("/api/status/:id", (req, res) => {
  const p = db.prepare("SELECT id, name, revealed_at FROM participants WHERE id=?").get(Number(req.params.id));
  if (!p) return res.status(404).json({ error: "Participant not found." });
  res.json({ name: p.name, alreadyRevealed: Boolean(p.revealed_at), drawLocked: getSetting("draw_locked") === "1" });
});

// Atomic one-time reveal. The recipient is returned only in this successful response.
app.post("/api/reveal", (req, res) => {
  const id = Number(req.body?.participantId);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Choose your name first." });
  const reveal = db.transaction(() => {
    if (getSetting("draw_locked") !== "1") throw new Error("The draw is not ready yet.");
    const p = db.prepare("SELECT id, name, recipient_id, revealed_at FROM participants WHERE id=?").get(id);
    if (!p) throw new Error("Participant not found.");
    if (p.revealed_at) throw new Error("This one-time reveal has already been used.");
    if (!p.recipient_id) throw new Error("The draw has not been assigned.");
    const recipient = db.prepare("SELECT name FROM participants WHERE id=?").get(p.recipient_id);
    const now = new Date().toISOString();
    const result = db.prepare(
      "UPDATE participants SET revealed_at=? WHERE id=? AND revealed_at IS NULL"
    ).run(now, id);
    if (result.changes !== 1) throw new Error("This reveal has already been used.");
    return { recipient: recipient.name, revealedAt: now };
  });
  try {
    const result = reveal();
    res.json(result);
  } catch (e) {
    res.status(409).json({ error: e.message });
  }
});

app.get("/api/admin/overview", adminOnly, (req, res) => {
  const participants = allParticipants().map(p => ({
    id: p.id, name: p.name,
    assignedTo: p.recipient_id ? db.prepare("SELECT name FROM participants WHERE id=?").get(p.recipient_id).name : null,
    revealed: Boolean(p.revealed_at), revealedAt: p.revealed_at
  }));
  res.json({
    participants,
    drawLocked: getSetting("draw_locked") === "1",
    total: participants.length,
    revealed: participants.filter(p => p.revealed).length
  });
});

function shuffledCopy(items) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function makeDerangement(ids) {
  if (ids.length < 2) throw new Error("At least two participants are required.");
  // A random permutation is accepted only if nobody is assigned themselves.
  for (let attempt = 0; attempt < 10000; attempt++) {
    const shuffled = shuffledCopy(ids);
    if (shuffled.every((id, i) => id !== ids[i])) return shuffled;
  }
  // Guaranteed fallback: a random cyclic permutation.
  const rotated = shuffledCopy(ids);
  return rotated.slice(1).concat(rotated[0]);
}

app.post("/api/admin/draw", adminOnly, (req, res) => {
  try {
    const result = db.transaction(() => {
      if (getSetting("draw_locked") === "1") throw new Error("The draw is already locked.");
      const ids = db.prepare("SELECT id FROM participants ORDER BY id").all().map(x => x.id);
      if (ids.length < 2) throw new Error("Add at least two participants.");
      const recipients = makeDerangement(ids);
      const update = db.prepare("UPDATE participants SET recipient_id=?, revealed_at=NULL WHERE id=?");
      ids.forEach((id, i) => update.run(recipients[i], id));
      setSetting("draw_locked", "1");
      return true;
    });
    result();
    res.json({ ok: true });
  } catch (e) { res.status(409).json({ error: e.message }); }
});

app.post("/api/admin/reset/:id", adminOnly, (req, res) => {
  const id = Number(req.params.id);
  const result = db.prepare("UPDATE participants SET revealed_at=NULL WHERE id=?").run(id);
  if (!result.changes) return res.status(404).json({ error: "Participant not found." });
  res.json({ ok: true });
});

app.post("/api/admin/unlock-draw", adminOnly, (req, res) => {
  // Explicitly destructive admin action: clears assignments and reveal states.
  const tx = db.transaction(() => {
    db.prepare("UPDATE participants SET recipient_id=NULL, revealed_at=NULL").run();
    setSetting("draw_locked", "0");
  });
  tx();
  res.json({ ok: true });
});

app.listen(PORT, () => console.log(`Secret Santa portal listening on ${PORT}`));
