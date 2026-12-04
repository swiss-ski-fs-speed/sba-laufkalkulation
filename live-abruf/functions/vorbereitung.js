/**
 * Vorbereitungs-Check (Netlify Scheduled Function, alle 30 Min.)
 * Ergänzung Michael/Claude, 04.12.2026 – siehe lib/vorbereitung.js.
 * Prüft Renntage von heute bis in 2 Tagen und legt das Ergebnis im Blob
 * "vorbereitung" ab (lesbar über /.netlify/functions/datenstand).
 */
const { alleRenntage, pruefeRenntag, heute, plusTage } = require("../lib/vorbereitung.js");

async function pruefen(event, nurDatum) {
  const blobs = require("@netlify/blobs");
  if (event && event.blobs) blobs.connectLambda(event);
  const P = require("./poller.js")._test, PP = require("./pdf-poller.js");
  const h = heute(), bis = plusTage(h, 2);
  const faellig = alleRenntage().filter(r => nurDatum ? r.datum === nurDatum : r.datum >= h && r.datum <= bis);
  const store = blobs.getStore("testlauf");
  const alt = (await store.get("vorbereitung", { type: "json" })) || { rennen: {} };
  for (const r of faellig) {
    const key = r.datum + "-" + r.art;
    try { alt.rennen[key] = await pruefeRenntag(r, { ladeFeed: P.ladeFeed, decodeFeed: P.decodeFeed, lesePdfs: PP._lesePdfs, leseTeam: PP._leseTeam, blobs }); }
    catch (e) { alt.rennen[key] = { datum: r.datum, ort: r.ort, art: r.art, zeit: new Date().toISOString(), punkte: [{ id: "fehler", titel: "Prüfung", ok: false, text: e.message }] }; }
    alt.zeit = new Date().toISOString();
    await store.setJSON("vorbereitung", alt);   // nach jedem Renntag speichern (Laufzeitgrenze 30 s)
  }
  // alte Einträge (> 14 Tage vorbei) entfernen
  for (const k of Object.keys(alt.rennen)) if (alt.rennen[k].datum < plusTage(h, -14)) delete alt.rennen[k];
  alt.zeit = new Date().toISOString();
  await store.setJSON("vorbereitung", alt);
  return faellig.length;
}

exports.handler = async (event) => {
  try { const n = await pruefen(event); return { statusCode: 200, body: `Vorbereitung: ${n} Renntag(e) geprüft.` }; }
  catch (e) { console.error(e); return { statusCode: 500, body: String(e.message || e) }; }
};
exports._pruefen = pruefen;
