import express from "express";
import dotenv from "dotenv";
import { Pool } from "pg";
import QRCode from "qrcode";
import session from "express-session";
import { auth } from "express-openid-connect";

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;

// PostgreSQL 
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

// Auth0 konfiguracija
const authConfig = {
  authRequired: false,
  auth0Logout: true,
  secret: process.env.AUTH0_CLIENT_SECRET,
  baseURL: `http://localhost:${port}`,
  clientID: process.env.AUTH0_CLIENT_ID,
  issuerBaseURL: `https://${process.env.AUTH0_DOMAIN}`,
};

// Middleware 
app.use(auth(authConfig));
app.use(express.urlencoded({ extended: true }));

import expressLayouts from "express-ejs-layouts"; //provjerit layout tagove u svim views
app.set("view engine", "ejs");
app.use(expressLayouts);
app.set("layout", "layout"); 

app.use(express.static("public"));

// Pomoćne funkcije 
async function getActiveRound() {
  const res = await pool.query("SELECT * FROM rounds WHERE active = TRUE LIMIT 1");
  return res.rows[0] || null;
}

// Rute
// Glavna stranica
app.get("/", async (req, res) => {
  const round = await getActiveRound();
  let ticketCount = 0;
  let drawnNumbers = [];

  if (round) {
    const tickets = await pool.query("SELECT COUNT(*) FROM tickets WHERE round_id=$1", [round.id]);
    ticketCount = tickets.rows[0].count;
    drawnNumbers = round.drawn_numbers || [];
  }

  res.render("index", {
    user: req.oidc.user,
    round,
    ticketCount,
    drawnNumbers,
  });
});

// Stranica za uplatu
app.get("/ticket/new", async (req, res) => {
  const round = await getActiveRound();
  if (!round) return res.send("Uplate trenutno nisu omogućene.");
  if (!req.oidc.isAuthenticated()) return res.redirect("/login");
  res.render("ticket", { error: null });
});

// POST uplata
app.post("/ticket/new", async (req, res) => {
  const { id_number, numbers } = req.body;
  const nums = numbers
    .split(",")
    .map((n) => parseInt(n.trim()))
    .filter((n) => !isNaN(n));

  // Validacija
  if (!id_number || id_number.length > 20)
    return res.render("ticket", { error: "Neispravan broj osobne iskaznice!" });
  if (nums.length < 6 || nums.length > 10)
    return res.render("ticket", { error: "Broj mora biti između 6 i 10!" });
  if (new Set(nums).size !== nums.length)
    return res.render("ticket", { error: "Brojevi se ponavljaju!" });
  if (nums.some((n) => n < 1 || n > 45))
    return res.render("ticket", { error: "Brojevi moraju biti između 1 i 45!" });

  const round = await getActiveRound();
  if (!round) return res.render("ticket", { error: "Uplate nisu aktivne!" });

  const result = await pool.query(
    "INSERT INTO tickets (round_id, id_number, numbers) VALUES ($1,$2,$3) RETURNING id",
    [round.id, id_number, nums]
  );

  const ticketId = result.rows[0].id;
  const qrData = `https://tvoja-aplikacija.onrender.com/ticket/${ticketId}`;
  const qrImage = await QRCode.toDataURL(qrData);

  const img = Buffer.from(qrImage.split(",")[1], "base64");
  res.contentType("image/png");
  res.send(img);
});

// Pregled listica (QR)
app.get("/ticket/:id", async (req, res) => {
  const ticketId = req.params.id;
  const result = await pool.query(
    `SELECT t.id_number, t.numbers, r.drawn_numbers 
     FROM tickets t 
     JOIN rounds r ON t.round_id = r.id
     WHERE t.id=$1`,
    [ticketId]
  );

  if (result.rows.length === 0) return res.status(404).send("Listić ne postoji.");
  const t = result.rows[0];
  res.render("ticket-view", { ticket: t });
});

// Admin API 
function checkAdminAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).send("Missing token");
  next();
}

app.post("/new-round", checkAdminAuth, async (req, res) => { //dodati checkAdminAuth na web verziju
  await pool.query("UPDATE rounds SET active=FALSE WHERE active=TRUE");
  await pool.query("INSERT INTO rounds (active) VALUES (TRUE)");
  res.sendStatus(204);
});

app.post("/close", checkAdminAuth, async (req, res) => { //dodati checkAdminAuth na web verziju
  await pool.query("UPDATE rounds SET active=FALSE WHERE active=TRUE");
  res.sendStatus(204);
});

app.post("/store-results", checkAdminAuth, async (req, res) => { //dodati checkAdminAuth na web verziju
  const { numbers } = req.body;
  const roundRes = await pool.query("SELECT * FROM rounds WHERE active=FALSE ORDER BY id DESC LIMIT 1");
  const round = roundRes.rows[0];
  if (!round) return res.sendStatus(400);
  if (round.drawn_numbers) return res.sendStatus(400);

  await pool.query("UPDATE rounds SET drawn_numbers=$1 WHERE id=$2", [numbers, round.id]);
  res.sendStatus(204);
});

// Pokretanje servera
app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
