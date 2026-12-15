/**
 * Datenstand für das Command Center (Ergänzung Michael/Claude, 04.12.2026)
 * GET /.netlify/functions/datenstand            -> Vorbereitung + Live-Journal (Kurzform)
 * GET /.netlify/functions/datenstand?pruefen=JJJJ-MM-TT -> Renntag jetzt prüfen (nur lesend gegenüber FIS)
 * Enthält nur öffentliche FIS-Daten und Statusmeldungen (wie testlog), keine App-Daten.
 */
const { getStore, connectLambda } = require("@netlify/blobs");
const { VERSION } = require("./poller.js");
const ORIGINS = ["https://swiss-ski-fs-speed.github.io"];

exports.handler = async (event) => {
  const origin = (event.headers || {}).origin || "";
  const ok = ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "Access-Control-Allow-Origin": ok ? origin : ORIGINS[0], "Access-Control-Allow-Methods": "GET, OPTIONS", "Vary": "Origin" };
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers, body: "" };
  try {
    if (event && event.blobs) connectLambda(event);
    const q = event.queryStringParameters || {};
    // ?logincheck=1: meldet sich mit CC_PASSWORD bei Firebase an (schreibt nichts)
    // und sagt nur ok/nicht ok – zur Kontrolle nach einem Passwortwechsel (15.12.2026)
    if (q.logincheck) {
      const key = process.env.FB_API_KEY || "AIzaSyBXZYpxJZgblLr_aBGTo7czWe_IE-giSr4";
      if (!process.env.CC_PASSWORD) return { statusCode: 200, headers, body: JSON.stringify({ version: VERSION, login: false, grund: "CC_PASSWORD fehlt" }) };
      const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + key, { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: process.env.CC_EMAIL || "command-center@sba.app", password: process.env.CC_PASSWORD, returnSecureToken: true }) });
      // Fehlercode von Firebase (z. B. INVALID_LOGIN_CREDENTIALS, TOO_MANY_ATTEMPTS_TRY_LATER) – enthält kein Passwort
      let code = ""; if (!r.ok) { try { code = ((await r.json()).error || {}).message || ""; } catch (e) { /* egal */ } }
      const pw = process.env.CC_PASSWORD;
      return { statusCode: 200, headers, body: JSON.stringify({ version: VERSION, login: r.ok, zeit: new Date().toISOString(),
        grund: r.ok ? undefined : "Firebase lehnt CC_PASSWORD ab (HTTP " + r.status + (code ? ", " + code : "") + ")",
        // nur Form, nie Inhalt: Länge und ob Leerzeichen am Rand stehen
        form: r.ok ? undefined : { laenge: pw.length, leerzeichenAmRand: pw !== pw.trim() } }) };
    }
    // Nach "Jetzt prüfen" das frische Ergebnis direkt zurückgeben (Blob-Lesen ist
    // nur "eventual consistent" – strong consistency ist hier nicht verfügbar)
    const frisch = q.pruefen ? await require("./vorbereitung.js")._pruefen(event, String(q.pruefen).replace(/[^0-9-]/g, "")) : null;
    const store = getStore("testlauf");
    const vorbereitung = frisch ? frisch.daten : await store.get("vorbereitung", { type: "json" });
    const status = await store.get("status", { type: "json" });
    const laeufe = {};
    for (const [k, l] of Object.entries((status && status.laeufe) || {})) {
      if (!/^sbpq/.test(k)) continue;
      laeufe[k] = { zuletzt: l.zuletzt, letzterStand: l.letzterStand, message: l.message, maxZeiten: l.maxZeiten, mitKurs: l.mitKurs, verlauf: (l.verlauf || []).slice(-3) };
    }
    const log = ((status && status.log) || []).filter(x => !/^Feeds:/.test(x.msg)).slice(-12);
    return { statusCode: 200, headers, body: JSON.stringify({ version: VERSION, aktualisiert: status && status.aktualisiert, vorbereitung, laeufe, log }) };
  } catch (e) {
    return { statusCode: 500, headers, body: JSON.stringify({ fehler: String(e.message || e) }) };
  }
};
