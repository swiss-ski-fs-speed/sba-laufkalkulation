/**
 * Testlauf-Journal lesen (Ergänzung Michael/Claude, 20.10.2026)
 * ==============================================================
 * Öffentlich lesbar, enthält nur öffentliche FIS-Renndaten und Statusmeldungen
 * des Pollers – keine Passwörter, keine App-Daten.
 *
 *   /.netlify/functions/testlog                 -> Status + Journal (JSON)
 *   /.netlify/functions/testlog?raw=al5001-max  -> Roh-Feed mit den meisten Zeiten
 *   /.netlify/functions/testlog?raw=al5001-letzter
 *   /.netlify/functions/testlog?selbsttest=1    -> prüft, ob der Speicher geht
 *   /.netlify/functions/testlog?probe=6004      -> FIS-Livefeed jetzt lesen (nur lesen,
 *        probiert sbpq/sbp/sb/sbq + Codex; Ergänzung Michael/Claude, 28.11.)
 *   /.netlify/functions/testlog?pdfprobe=62746&datum=2026-11-28 -> PDF-Weg jetzt lesen (nur lesen)
 *   /.netlify/functions/testlog?team=2026-11-29 -> Team-Quali (Stand und Nachtrag)
 */
const { getStore, connectLambda } = require("@netlify/blobs");
const { VERSION } = require("./poller.js");

exports.handler = async (event) => {
  const json = (code, obj) => ({ statusCode: code,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    body: JSON.stringify(obj, null, 2) });
  try {
    if (event && event.blobs) connectLambda(event);
    const store = getStore("testlauf");
    const q = (event && event.queryStringParameters) || {};
    if (q.selbsttest) {
      const wert = new Date().toISOString();
      await store.set("selbsttest", wert);
      const zurueck = await store.get("selbsttest");
      return json(200, { version: VERSION, speicher: zurueck === wert ? "OK" : "FEHLER", wert });
    }
    if (q.probe) {   // Livefeed sofort lesen und dekodieren – schreibt nichts
      const P = require("./poller.js")._test;
      const nr = String(q.probe).replace(/[^a-z0-9]/gi, "").toLowerCase();
      const kandidaten = /^[a-z]/.test(nr) ? [nr] : ["sbpq", "sbp", "sb", "sbq"].map(p => p + nr);
      const out = [];
      for (const c of kandidaten) {
        const feed = await P.ladeFeed(`${P.LIVE_HOST}/lv-${c}.htm`).catch(e => ({ fehler: e.message }));
        if (!feed.data) { out.push({ codex: c, daten: false, fehler: feed.fehler || null }); continue; }
        let e = [], fehler = null;
        try { e = P.decodeFeed(feed.data); } catch (err) { fehler = err.message; }
        const s = (feed.data.startlist || {})[0] || {};
        out.push({ codex: c, daten: true, quelle: feed.url, rennen: feed.data.main || feed.data.raceinfo || null, fehler,
          zeiten: e.length, mitKurs: e.filter(x => x.kurs).length,
          proLauf: e.reduce((a, x) => (a[x.run + "/" + (x.kurs || "?")] = (a[x.run + "/" + (x.kurs || "?")] || 0) + 1, a), {}),
          beispielStartliste: Object.values((s[0] || s[1] || {})).slice(0, 4), beispiele: e.slice(0, 8) });
        if (e.length) break;
      }
      return json(200, { version: VERSION, probe: out });
    }
    if (q.pdfprobe) {   // PDF-Weg sofort lesen – schreibt nichts
      const r = await require("./pdf-poller.js")._lesePdfs(String(q.pdfprobe).replace(/\D/g, ""), "2027",
        String(q.datum || "").replace(/[^0-9-]/g, ""));
      return json(200, { version: VERSION, protokoll: r.protokoll, zeiten: r.entries.length,
        mitKurs: r.entries.filter(x => x.kurs).length, beispiele: r.entries.slice(0, 8) });
    }
    if (q.team) {   // ?team=2026-11-29 -> Team-Quali: letzter Lauf und Nachtrag
      const d = String(q.team).replace(/[^0-9-]/g, "");
      return json(200, { version: VERSION, lauf: await store.get("teamLauf-" + d, { type: "json" }),
        nachtrag: await store.get("teamNachtrag-" + d, { type: "json" }) });
    }
    if (q.pdf) {   // ?pdf=2026-11-28 -> PDF-Beobachtung eines Renntags
      const v = await store.get("pdfLauf-" + String(q.pdf).replace(/[^0-9-]/g, ""), { type: "json" });
      return json(v ? 200 : 404, v || { fehler: "keine PDF-Beobachtung für " + q.pdf });
    }
    if (q.raw) {
      const key = "feed-" + String(q.raw).replace(/[^a-z0-9-]/gi, "");
      const t = await store.get(key);
      return { statusCode: t ? 200 : 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
               body: t || "nicht vorhanden: " + key };
    }
    const status = await store.get("status", { type: "json" });
    const herzschlag = await store.get("herzschlag", { type: "json" });
    const pdfTest = await store.get("pdfTest", { type: "json" });
    const loginCheck = await store.get("loginCheck", { type: "json" });
    return json(200, { version: VERSION, herzschlagPoller: herzschlag || "noch keiner",
                       loginCheck: loginCheck || "noch nicht gelaufen",
                       pdfTest: pdfTest || "noch nicht gelaufen",
                       status: status || "noch keine Daten (Testlauf hat noch nicht begonnen)" });
  } catch (e) {
    return json(500, { version: VERSION, fehler: String(e.message || e) });
  }
};
