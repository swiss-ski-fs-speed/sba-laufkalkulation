/**
 * Vorbereitungs-Check (Netlify Scheduled Function, alle 30 Min.)
 * Ergänzung Michael/Claude, 04.12.2026 – siehe lib/vorbereitung.js.
 * Prüft Renntage von gestern (Nachkontrolle) bis in 2 Tagen (Vorbereitung) und legt das Ergebnis im Blob
 * "vorbereitung" ab (lesbar über /.netlify/functions/datenstand).
 */
const { alleRenntage, pruefeRenntag, heute, plusTage } = require("../lib/vorbereitung.js");

async function pruefen(event, nurDatum) {
  const blobs = require("@netlify/blobs");
  if (event && event.blobs) blobs.connectLambda(event);
  const P = require("./poller.js")._test, PP = require("./pdf-poller.js");
  // Von gestern (Nachkontrolle nach dem Rennen) bis in 2 Tagen (Vorbereitung)
  const h = heute(), von = plusTage(h, -1), bis = plusTage(h, 2);
  const faellig = alleRenntage().filter(r => nurDatum ? r.datum === nurDatum : r.datum >= von && r.datum <= bis);
  const store = blobs.getStore("testlauf");
  const alt = (await store.get("vorbereitung", { type: "json" })) || { rennen: {} };
  for (const r of faellig) {
    const key = r.datum + "-" + r.art;
    try { alt.rennen[key] = await pruefeRenntag(r, { ladeFeed: P.ladeFeed, decodeFeed: P.decodeFeed, lesePdfs: PP._lesePdfs, leseTeam: PP._leseTeam, blobs }); }
    catch (e) { alt.rennen[key] = { datum: r.datum, ort: r.ort, art: r.art, zeit: new Date().toISOString(), punkte: [{ id: "fehler", titel: "Prüfung", ok: false, text: e.message }] }; }
    alt.zeit = new Date().toISOString();
    await store.setJSON("vorbereitung", alt);   // nach jedem Renntag speichern (Laufzeitgrenze 30 s)
  }
  // Einträge bleiben die ganze Saison gespeichert (Nachweis, was geladen war)
  alt.zeit = new Date().toISOString();
  await store.setJSON("vorbereitung", alt);
  return { anzahl: faellig.length, daten: alt };
}

exports.handler = async (event) => {
  try { const r = await pruefen(event); return { statusCode: 200, body: `Vorbereitung: ${r.anzahl} Renntag(e) geprüft.` }; }
  catch (e) { console.error(e); return { statusCode: 500, body: String(e.message || e) }; }
};
exports._pruefen = pruefen;
