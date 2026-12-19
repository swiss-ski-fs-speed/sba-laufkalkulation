/**
 * Analysen über das ganze Feld (Ergänzung Michael/Claude, 19.12.2026)
 * ===================================================================
 * Liest nach jedem Renntag die vollständigen FIS-Livefeeds (Quali + Final),
 * rechnet die Analysen aus lib/analyse.js und legt sie im Blob-Store
 * "analyse" ab (Schlüssel = Datum). Nur lesend gegenüber FIS.
 *   Zeitplan: alle 15 Min. – heute und gestern neu (bis Quali und Final abgeschlossen sind),
 *   plus bis zu 2 fehlende ältere Renntage.
 *   Lesen (für die App): /.netlify/functions/analysen  (siehe dort)
 * Final-Codex = Quali-Codex + 1 (Snow Ruyi, Mylin, Cortina, Carezza geprüft); wird über
 * den Feed kontrolliert (kein "Qualification", gleiches Geschlecht), sonst FIS-Event-Seite.
 */
const { getStore, connectLambda } = require("@netlify/blobs");
const { RENNTAGE } = require("../lib/kalender.js");
const A = require("../lib/analyse.js");
const ORIGINS = ["https://swiss-ski-fs-speed.github.io"];
const heute = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Zurich" });
const plus = (d, n) => new Date(new Date(d + "T12:00:00Z").getTime() + n * 864e5).toISOString().slice(0, 10);

async function feed(codex) {
  const P = require("./poller.js")._test;
  const f = await P.ladeFeed(`${P.LIVE_HOST}/lv-${codex}.htm`).catch(() => null);
  if (f && f.data) return f.data;
  // Rückfall: vom Live-Abruf mitgeschnittener Feed (falls die FIS ihn nicht mehr anbietet)
  try {
    const t = await getStore("testlauf").get(`feed-${codex}-max`);
    if (t) { const b = Buffer.from(t, "latin1"); return P.phpUnserialize(b.subarray(b.indexOf("<lt>") + 4, b.lastIndexOf("</lt>"))); }
  } catch (e) { /* kein Mitschnitt */ }
  return null;
}

async function finalFeed(r, qualiCodex, gender) {
  const kandidat = await feed("sbp" + (Number(qualiCodex) + 1));
  const ok = d => d && !/qualif/i.test(String((d.raceinfodetail || {}).name || "")) &&
    String((d.raceinfodetail || {}).gender || "").toUpperCase() === (gender === "frauen" ? "W" : "M");
  if (ok(kandidat)) return { daten: kandidat, codex: String(Number(qualiCodex) + 1) };
  // Rückfall: Final-Codex von der FIS-Event-Seite
  try {
    const fp = require("../lib/fis-pdf.js");
    const res = await fetch(`https://www.fis-ski.com/DB/general/event-details.html?sectorcode=SB&eventid=${r.eventid}&seasoncode=2027`,
      { headers: { "User-Agent": "Mozilla/5.0 sba-laufkalkulation (read-only)" } });
    const html = await res.text();
    const tag = new Date(r.datum + "T12:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
    const kand = fp.parseEventRennen(html).filter(x => !x.quali && x.gender === gender &&
      html.split('class="table-row').some(c => c.includes("raceid=" + x.raceid) && c.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").includes(tag)));
    for (const k of kand) { const d = await feed("sbp" + k.codex); if (ok(d)) return { daten: d, codex: k.codex }; }
  } catch (e) { /* kein Final gefunden */ }
  return null;
}

async function rechne(r) {
  const out = { datum: r.datum, ort: r.ort, disziplin: r.disziplin, erstellt: new Date().toISOString() };
  for (const g of ["frauen", "maenner"]) {
    const qc = r.quali[g];
    const q = await feed("sbpq" + qc);
    const f = await finalFeed(r, qc, g);
    out[g] = { qualiCodex: qc, finalCodex: f ? f.codex : null, ...A.analysiere(q, f ? f.daten : null) };
  }
  return out;
}

async function lauf(event, nurDatum) {
  if (event && event.blobs) connectLambda(event);
  const store = getStore("analyse");
  const h = heute();
  const vorbei = RENNTAGE.filter(r => r.datum <= h);
  let ziele;
  if (nurDatum) ziele = vorbei.filter(r => r.datum === nurDatum);
  else {
    const vorhanden = new Set((await store.list()).blobs.map(b => b.key));
    // heute/gestern neu rechnen, ausser beide Teile (Quali und Final) sind schon abgeschlossen
    const neu = [];
    for (const r of vorbei.filter(r => r.datum >= plus(h, -1))) {
      const alt = vorhanden.has(r.datum) ? await store.get(r.datum, { type: "json" }) : null;
      const fertig = alt && ["frauen", "maenner"].every(g => alt[g] && alt[g].qualiFertig && alt[g].finalFertig);
      if (!fertig) neu.push(r);
    }
    const fehlend = vorbei.filter(r => r.datum < plus(h, -1) && !vorhanden.has(r.datum)).slice(0, 2);
    ziele = neu.concat(fehlend);
  }
  const ergebnisse = {};
  for (const r of ziele) {
    const a = await rechne(r);
    await store.setJSON(r.datum, a);
    ergebnisse[r.datum] = a;
  }
  return ergebnisse;
}

// Geplanter Lauf (stündlich). Scheduled Functions sind nicht per URL aufrufbar –
// die App liest über functions/analysen.js.
exports.handler = async (event) => {
  try { const e = await lauf(event); return { statusCode: 200, body: "Analyse: " + (Object.keys(e).join(", ") || "nichts zu tun") }; }
  catch (e) { console.error(e); return { statusCode: 500, body: String(e.message || e) }; }
};
exports._lauf = lauf;
exports._rechne = rechne;

// Selbsttest mit echten Feeds von Snow Ruyi (Frauen 28.11.2026):
//   node functions/analyse.js --selftest-analyse
if (process.argv.includes("--selftest-analyse")) {
  const fs = require("fs"), path = require("path"), P = require("./poller.js")._test;
  const lade = f => { const b = Buffer.from(fs.readFileSync(path.join(__dirname, "..", "test", "fixtures", f), "latin1").trim(), "latin1");
    return P.phpUnserialize(b.subarray(b.indexOf("<lt>") + 4, b.lastIndexOf("</lt>"))); };
  const pruef = (t, ok) => { console.log((ok ? "OK   " : "FEHL ") + t); if (!ok) process.exitCode = 1; };
  const r = A.analysiere(lade("novius-sbpq6004-main.xml"), lade("novius-sbp6005-main.xml"));
  pruef("Feld: Q1 30, Q2 29 Zeiten", r.feld.q1 === 30 && r.feld.q2 === 29);
  pruef("Kursvergleich: 29 Paare, laufbereinigt", r.kurs.paare === 29 && r.kurs.methode === "paare, laufbereinigt");
  pruef("Kursvergleich: Δ und Bereich berechnet", typeof r.kurs.delta === "number" && r.kurs.bereich > 0);
  pruef("Verlauf: 4 Kombinationen", r.verlauf.length === 4);
  pruef("Final: 16 Läufe (8+4+2+1+1)", r.final.laeufe === 16);
  const rang = n => (r.final.quFi.find(t => t.name === n) || {}).rang;
  pruef("Final: Dalmasso 1, Dekker 2, Nadyrshina 3, Jang 4", rang("DALMASSO") === "1" && rang("DEKKER") === "2" && rang("NADYRSHINA") === "3" && rang("JANG") === "4");
  pruef("Final: Bätschi (Quali 4) out in 1/8 gegen Jang (13)", rang("BAETSCHI") === "9–16");
  pruef("Final: Siege Blau + Rot = Läufe", r.final.siegeBlau + r.final.siegeRot === 16);
  pruef("Final: Kurswahl gezählt", r.final.wahl.n === 16 && r.final.wahl.blau.siege + r.final.wahl.rot.siege === r.final.besserGesetzt);
}
