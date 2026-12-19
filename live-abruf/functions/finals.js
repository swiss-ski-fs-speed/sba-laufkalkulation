/**
 * Finals live (Netlify Scheduled Function, jede Minute) – Ergänzung Michael/Claude, 19.12.2026
 * ============================================================================================
 * An Renntagen: liest die Final-Feeds (lv-sbp<Quali-Codex + 1>, geprüft: kein
 * "Qualification", gleiches Geschlecht) und schreibt eine kompakte Zusammenfassung
 * ins App-Event (ev.finals.frauen / ev.finals.maenner): Siege pro Kurs, pro Runde,
 * mittlerer Vorsprung, letzte Läufe. Nur bei Änderungen, nur in Auto-Events.
 * Die App zeigt das als Karte «Finals live» (Coaches und CC).
 */
const { RENNTAGE } = require("../lib/kalender.js");
const A = require("../lib/analyse.js");
const heute = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Zurich" });

async function lauf(event) {
  const r = RENNTAGE.find(x => x.datum === heute());
  if (!r) return "Kein Renntag.";
  const P = require("./poller.js")._test;
  const blobs = require("@netlify/blobs");
  if (event && event.blobs) blobs.connectLambda(event);
  const store = blobs.getStore("testlauf");
  const neu = {}, info = [];
  for (const g of ["frauen", "maenner"]) {
    const codex = String(Number(r.quali[g]) + 1);
    const f = await P.ladeFeed(`${P.LIVE_HOST}/lv-sbp${codex}.htm`).catch(() => null);
    const d = f && f.data;
    const ok = d && !/qualif/i.test(String((d.raceinfodetail || {}).name || "")) &&
      String((d.raceinfodetail || {}).gender || "").toUpperCase() === (g === "frauen" ? "W" : "M");
    if (!ok) { info.push(`${g}: kein Final-Feed`); continue; }
    const z = A.finalsLive(A.finalLaeufe(d), d.message);
    if (!z) { info.push(`${g}: noch kein Lauf entschieden`); continue; }
    const key = `finalsLive-${r.datum}-${g}`;
    const vergleich = JSON.stringify({ ...z, stand: undefined });
    if ((await store.get(key)) === vergleich) { info.push(`${g}: unverändert (${z.laeufe})`); continue; }
    neu[g] = { z, key, vergleich };
  }
  if (!Object.keys(neu).length) return "Finals: " + info.join(" | ");
  if (!process.env.CC_PASSWORD || process.env.DRY_RUN === "1") return "Finals: nichts geschrieben (DRY_RUN oder CC_PASSWORD fehlt) | " + Object.keys(neu).join(",");
  const FBX = require("./pdf-poller.js")._fb;
  const token = await FBX.fbLogin();
  const state = await FBX.fbGetState(token);
  // Nur den Teil ev.finals.<geschlecht> schreiben (nicht den ganzen Stand), damit
  // nichts überschrieben wird, was der Live-Abruf gleichzeitig speichert.
  const events = state.events || {};
  const idx = Object.keys(events).find(k => events[k] && events[k].id === "auto-" + r.datum);
  if (idx == null) return "Finals: Event auto-" + r.datum + " fehlt – nichts geschrieben.";
  if (!events[idx].auto) return "Finals: Event ist manuell verwaltet – nicht angefasst.";
  for (const [g, x] of Object.entries(neu)) {
    const res = await fetch(`${FBX.dbUrl}/state/events/${idx}/finals/${g}.json?auth=${token}`,
      { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(x.z) });
    if (!res.ok) throw new Error("Firebase schreiben: HTTP " + res.status);
  }
  await fetch(`${FBX.dbUrl}/state/updatedAt.json?auth=${token}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(new Date().toISOString()) });
  for (const x of Object.values(neu)) await store.set(x.key, x.vergleich);
  return "Finals: Firebase aktualisiert (" + Object.entries(neu).map(([g, x]) => `${g} ${x.z.laeufe} Läufe`).join(", ") + ")";
}

exports.handler = async (event) => {
  try { const m = await lauf(event); console.log(m); return { statusCode: 200, body: m }; }
  catch (e) { console.error(e); return { statusCode: 500, body: String(e.message || e) }; }
};
exports._lauf = lauf;

// Selbsttest: node functions/finals.js --selftest-finals
if (process.argv.includes("--selftest-finals")) {
  const fs = require("fs"), path = require("path"), P = require("./poller.js")._test;
  const b = Buffer.from(fs.readFileSync(path.join(__dirname, "..", "test", "fixtures", "novius-sbp6005-main.xml"), "latin1").trim(), "latin1");
  const d = P.phpUnserialize(b.subarray(b.indexOf("<lt>") + 4, b.lastIndexOf("</lt>")));
  const pruef = (t, ok) => { console.log((ok ? "OK   " : "FEHL ") + t); if (!ok) process.exitCode = 1; };
  const z = A.finalsLive(A.finalLaeufe(d), d.message);
  pruef("16 Läufe, Blau 8 / Rot 8", z.laeufe === 16 && z.siegeBlau === 8 && z.siegeRot === 8);
  pruef("Runden in Reihenfolge 1/8 … Final", z.proRunde.map(r => r.runde).join(",") === "1/8,Viertelfinal,Halbfinal,Kleiner Final,Final");
  pruef("abgeschlossen erkannt", z.fertig === true);
  pruef("letzter Lauf = Final, Siegerin Dalmasso (Rot)", z.letzte[0].r === "Final" && z.letzte[0].w === "rot" && z.letzte[0].o.n === "DALMASSO");
  pruef("Vorsprung pro Kurs berechnet", z.vorsprungBlau > 0 && z.vorsprungRot > 0);
  pruef("Kurswahl: alle 16 Läufe, Blau + Rot = 16", z.wahl.n === 16 && z.wahl.blau.n + z.wahl.rot.n === 16);
  pruef("Kurswahl: Siege der Wählenden = Favoritensiege", z.wahl.blau.siege + z.wahl.rot.siege === z.besserGesetzt);
}
