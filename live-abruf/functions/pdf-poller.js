/**
 * SBA Laufkalkulation – PDF-Abruf (Netlify Scheduled Function, alle 5 Min.)
 * =========================================================================
 * Zweite, robuste Datenquelle neben dem Live-Abruf (poller.js). Neu aufgebaut
 * am 25.10.2026 (Ergänzung Michael/Claude) nach Prüfung an echten FIS-Daten:
 *
 *   1. Renntag-Check (Kalender in lib/kalender.js; FORCE=1 übergeht ihn).
 *   2. FIS-Event-Seite lesen -> Quali-Rennen des Tages (raceid, Codex).
 *   3. Resultat-Seite jedes Quali-Rennens -> PDF-Links nach Beschriftung
 *      ("Start List - Qualification Run 1", "Results - Qualification Run 2" ...).
 *      Die früher geratenen Adressen data.fis-ski.com/pdf/... gibt es so nicht.
 *   4. PDFs lesen (lib/fis-pdf.js): Startlisten -> Kurs pro Startnummer,
 *      Resultate Lauf 1 (zweispaltig Blau/Rot), Lauf 2 (Gesamttabelle).
 *   5. In die App schreiben – nur eigene Auto-Events, nur bei Änderungen.
 *
 * Testlauf ohne Netlify-Einstellungen: Kalendereintrag mit pdfTest (unten)
 * liest an den angegebenen Tagen ein Rennen der letzten Saison, schreibt nie
 * in die App und legt das Ergebnis im Journal ab (testlog -> "pdfTest").
 */

const { RENNTAGE, TEAMTAGE } = require("../lib/kalender.js");
const fp = require("../lib/fis-pdf.js");

const FB = {
  apiKey: process.env.FB_API_KEY || "AIzaSyBXZYpxJZgblLr_aBGTo7czWe_IE-giSr4",
  dbUrl: (process.env.FB_DB_URL || "https://sba-laufkalkulation-default-rtdb.europe-west1.firebasedatabase.app").replace(/\/$/, ""),
  email: process.env.CC_EMAIL || "command-center@sba.app",
  password: process.env.CC_PASSWORD || "",
};
const SEASON = "2027"; // FIS-Saisoncode 2026/27
const PDF_VERSION = "2026-10-25 pdf-v3";   // neue Version -> PDF-Test läuft erneut
const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 sba-laufkalkulation (read-only)" };

const KALENDER = [
  // PDF-Test-Vorlage (Cortina 13.12.2025, erfolgreich am 25.10.2026, danach entfernt):
  // { ort: "PDF-Test", disziplin: "TEST", start: "JJJJ-MM-TT", end: "JJJJ-MM-TT", test: true,
  //   pdfTest: { eventid: "57890", season: "2026", datum: "2025-12-13" } },
  ...RENNTAGE.map(r => ({ ...r, start: r.datum, end: r.datum })),
  // Team-Quali (Ergänzung Michael/Claude, 29.11.): eigenes App-Event "<Ort> Team"
  ...TEAMTAGE.filter(t => t.team.quali).map(t => ({ ...t, start: t.datum, end: t.datum, teamTag: true })),
];
// Team-Qualis, die nachträglich einmal in die App geholt werden (Testlauf).
const TEAM_NACHTRAG = ["2026-11-29"];

function heute() { return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Zurich" }); }
function aktuellesEvent() { const h = heute(); return KALENDER.find(e => h >= e.start && h <= e.end) || null; }

async function holeText(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`HTTP ${res.status} bei ${url}`);
  return res.text();
}
async function holePdfText(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`PDF HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.slice(0, 5).toString() !== "%PDF-") throw new Error("kein PDF");
  const pdfParse = require("pdf-parse");   // erst hier laden (Tests ohne Abhängigkeit)
  // Eigene Seitenausgabe (25.10.2026): Textstücke nach Zeilen gruppieren
  // (y-Toleranz 3 pt), innerhalb der Zeile nach x sortieren, Leerzeichen nur
  // bei sichtbarem Abstand. Der Standard von pdf-parse klebt Stücke zusammen
  // ("1227538766MARCH") und verteilt Spalten je nach PDF auf eigene Zeilen.
  const pagerender = page => page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false })
    .then(tc => {
      const zeilen = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const y = it.transform[5], x = it.transform[4];
        let z = zeilen.find(r => Math.abs(r.y - y) < 3);
        if (!z) { z = { y, teile: [] }; zeilen.push(z); }
        z.teile.push({ x, w: it.width || 0, s: it.str });
      }
      zeilen.sort((a, b) => b.y - a.y);
      return zeilen.map(z => {
        z.teile.sort((a, b) => a.x - b.x);
        let t = "", ende = null;
        for (const i of z.teile) { t += (ende === null ? "" : (i.x - ende > 1.5 ? " " : "")) + i.s; ende = i.x + i.w; }
        return t.replace(/\s+/g, " ").trim();
      }).join("\n");
    });
  return (await pdfParse(buf, { pagerender })).text;
}

/**
 * Team-Startliste lesen: Text (Zeilen wie oben) UND waagrechte Linien, denn die
 * Kurszuteilung steckt in der Position der leeren Zeit-Linie (Ergänzung 01.12.).
 * Liefert { text, seiten: [{ texte: [{str,x,y}], linien: [{x0,x1,y}] }] }.
 */
async function leseTeamStartlistePdf(buf) {
  const PDFJS = require("pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js");
  PDFJS.disableWorker = true;
  if (global.PDFJS) global.PDFJS.disableFontFace = true;   // keine Schriften laden (kein DOM)
  const doc = await PDFJS.getDocument(new Uint8Array(buf));
  const O = PDFJS.OPS, seiten = [], zeilenText = [];
  const mul = (m, n) => [m[0]*n[0]+m[2]*n[1], m[1]*n[0]+m[3]*n[1], m[0]*n[2]+m[2]*n[3], m[1]*n[2]+m[3]*n[3], m[0]*n[4]+m[2]*n[5]+m[4], m[1]*n[4]+m[3]*n[5]+m[5]];
  const ap = (m, x, y) => [m[0]*x+m[2]*y+m[4], m[1]*x+m[3]*y+m[5]];
  for (let s = 1; s <= doc.numPages; s++) {
    const page = await doc.getPage(s);
    const tc = await page.getTextContent();
    const texte = tc.items.filter(i => i.str && i.str.trim()).map(i => ({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0 }));
    const ol = await page.getOperatorList();
    const linien = []; let ctm = [1, 0, 0, 1, 0, 0]; const stack = [];
    for (let i = 0; i < ol.fnArray.length; i++) {
      const f = ol.fnArray[i], a = ol.argsArray[i];
      if (f === O.save) stack.push(ctm.slice());
      else if (f === O.restore) ctm = stack.pop() || ctm;
      else if (f === O.transform) ctm = mul(ctm, a);
      else if (f === O.constructPath) {
        const [ops, c] = a; let k = 0, cur = null;
        for (const op of ops) {
          if (op === O.moveTo) { cur = ap(ctm, c[k], c[k + 1]); k += 2; }
          else if (op === O.lineTo) { const p = ap(ctm, c[k], c[k + 1]); k += 2;
            if (cur && Math.abs(p[1] - cur[1]) < 0.5) linien.push({ x0: Math.min(p[0], cur[0]), x1: Math.max(p[0], cur[0]), y: p[1] }); cur = p; }
          else if (op === O.rectangle) k += 4; else if (op === O.curveTo) k += 6; else if (op === O.curveTo2 || op === O.curveTo3) k += 4;
        }
      }
    }
    seiten.push({ texte, linien });
    // Zeilen bilden wie die pagerender-Funktion (y-Toleranz 3 pt)
    const zeilen = [];
    for (const t of texte) { let z = zeilen.find(r => Math.abs(r.y - t.y) < 3); if (!z) zeilen.push(z = { y: t.y, teile: [] }); z.teile.push(t); }
    zeilen.sort((a, b) => b.y - a.y).forEach(z => {
      z.teile.sort((a, b) => a.x - b.x);
      let t = "", ende = null;
      for (const i of z.teile) { t += (ende === null ? "" : (i.x - ende > 1.5 ? " " : "")) + i.str; ende = i.x + i.w; }
      zeilenText.push(t.replace(/\s+/g, " ").trim());
    });
  }
  return { text: zeilenText.join("\n"), seiten };
}

/** Alle Quali-Daten eines Tages aus den FIS-PDFs. Liefert { entries, protokoll }. */
async function lesePdfs(eventid, season, datum) {
  const protokoll = [];
  const html = await holeText(`https://www.fis-ski.com/DB/general/event-details.html?sectorcode=SB&eventid=${eventid}&seasoncode=${season}`);
  const tagMonat = new Date(datum + "T12:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
  const alleRennen = fp.parseEventRennen(html).filter(r => r.quali);
  // Tagesfilter: Zeile enthält das Datum ("13 Dec"); bei Problemen alle Quali-Rennen
  const rennen = alleRennen.filter(r => html.split('class="table-row').some(c => c.includes("raceid=" + r.raceid) && c.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").includes(tagMonat)));
  const quali = rennen.length ? rennen : alleRennen;
  protokoll.push(`Event ${eventid}: ${quali.length} Quali-Rennen (${quali.map(r => r.codex + "/" + (r.gender || "?")).join(", ")})`);
  const entries = [];
  const startlisten = {};   // Codex -> { q1: {bib: kurs}, q2: {...} } (für den Kurs-Abgleich des Live-Abrufs)
  for (const r of quali) {
    const seite = await holeText(`https://www.fis-ski.com/DB/general/results.html?sectorcode=SB&raceid=${r.raceid}`);
    const anh = fp.parseAnhaenge(seite);
    const finde = (art, run) => anh.find(a => a.art === art && a.run === run);
    const text = {};
    for (const a of anh) {
      try { text[a.art + a.run] = await holePdfText(a.url); }
      catch (e) { protokoll.push(`${r.codex} ${a.label}: ${e.message}`); }
    }
    const sl1 = text.startlisteq1 ? fp.parseStartlistePdf(text.startlisteq1) : {};
    const sl2 = text.startlisteq2 ? fp.parseStartlistePdf(text.startlisteq2) : {};
    const q1 = text.resultatq1 ? fp.parseResultatePdf(text.resultatq1, "q1", sl1) : [];
    const q2 = text.resultatq2 ? fp.parseResultate2Pdf(text.resultatq2, q1, sl2) : [];
    for (const e of [...q1, ...q2]) if (!e.gender) e.gender = r.gender;
    const z = (l, k) => l.filter(e => e.kurs === k).length;
    protokoll.push(`${r.codex} (${r.gender}): PDFs ${anh.map(a => a.art + "-" + a.run).join(" ")} | Startliste Q1 ${Object.keys(sl1).length}, Q2 ${Object.keys(sl2).length} | Q1 ${q1.length} Zeiten (blau ${z(q1, "blau")}/rot ${z(q1, "rot")}) | Q2 ${q2.length} (blau ${z(q2, "blau")}/rot ${z(q2, "rot")})`);
    if (!finde("resultat", "q1")) protokoll.push(`${r.codex}: noch keine Resultate Lauf 1`);
    entries.push(...q1, ...q2);
    startlisten[r.codex] = { q1: sl1, q2: sl2 };
  }
  return { entries, protokoll, startlisten };
}

// ---------------------------------------------------------------------------
// Team-Quali (Ergänzung Michael/Claude, 29.11.2026)
// PDF "Results - Qualification" liefert Namen + Zeiten (Mann zuerst), der vom
// Live-Abruf gespeicherte Feed liefert den Kurs pro Team und Lauf.
// ---------------------------------------------------------------------------
async function leseTeam(meta, blobs) {
  const protokoll = [];
  const codex = meta.team.quali;
  const html = await holeText(`https://www.fis-ski.com/DB/general/event-details.html?sectorcode=SB&eventid=${meta.eventid}&seasoncode=${SEASON}`);
  const raceid = fp.raceidZuCodex(html, codex);
  if (!raceid) return { entries: [], protokoll: [`Team ${codex}: Rennen auf der Event-Seite nicht gefunden`] };
  const seite = await holeText(`https://www.fis-ski.com/DB/general/results.html?sectorcode=SB&raceid=${raceid}`);
  // Startliste (meist am Vorabend publiziert) für die Live-Zuordnung ablegen
  const slUrl = fp.teamStartlistePdf(seite);
  if (slUrl) {
    try {
      const res = await fetch(slUrl, { headers: UA });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const { text, seiten } = await leseTeamStartlistePdf(Buffer.from(await res.arrayBuffer()));
      const sl = fp.parseTeamResultate(text), kurse = fp.kurseAusStartliste(seiten);
      const teams = sl.map(t => ({ bib: t.bib, team: t.team, mitglieder: t.mitglieder.map(m => ({ name: m.name, gender: m.gender, kurs: kurse[m.fis] || null })) }));
      // Nur verwenden, wenn jedes Team genau einmal Blau und einmal Rot hat
      const ok = teams.length && teams.every(t => t.mitglieder.filter(m => m.kurs === "blau").length === 1 && t.mitglieder.filter(m => m.kurs === "rot").length === 1);
      await blobs.getStore("testlauf").setJSON("teamStartliste-" + codex, { zeit: new Date().toISOString(), kurseOk: !!ok, teams });
      protokoll.push(`Startliste: ${sl.length} Teams, Kurse ${ok ? "vollständig" : "UNVOLLSTÄNDIG"}`);
    } catch (e) { protokoll.push("Startliste nicht lesbar: " + e.message); }
  }
  const url = fp.teamResultatPdf(seite);
  if (!url) return { entries: [], protokoll: [`Team ${codex}: noch kein Resultat-PDF`] };
  const teams = fp.parseTeamResultate(await holePdfText(url));
  protokoll.push(`Team ${codex}: ${teams.length} Teams im PDF`);
  // Kurs aus dem Live-Feed (vom Live-Abruf im Journal abgelegt)
  let live = [];
  try {
    const t = await blobs.getStore("testlauf").get(`feed-sbpq${codex}-max`);
    if (t) {
      const P = require("./poller.js")._test;
      const roh = Buffer.from(t, "latin1");
      const a = roh.indexOf("<lt>") + 4, b = roh.lastIndexOf("</lt>");
      live = P.decodeFeed(P.phpUnserialize(roh.subarray(a, b > a ? b : roh.length)));
    }
  } catch (e) { protokoll.push("Live-Feed nicht lesbar: " + e.message); }
  protokoll.push(`Live-Feed: ${live.length} Zeiten mit Kurs ${live.filter(e => e.kurs).length}`);
  const { entries, offen } = fp.teamEintraege(teams, live);
  protokoll.push(`Zugeordnet: ${entries.length}` + (offen.length ? `, offen ${offen.length}: ${offen.slice(0, 5).join("; ")}` : ""));
  return { entries, protokoll, teams: teams.length };
}

function upsertTeam(state, meta, entries) {
  const events = Array.isArray(state.events) ? state.events.filter(Boolean) : Object.values(state.events || {});
  const id = "auto-" + meta.start;
  let ev = events.find(e => e && e.id === id);
  if (!ev) {
    ev = { id, ort: meta.ort + " Team", disziplin: meta.disziplin, datum: meta.start, auto: true,
           runs: [{ id: "q1", label: "Team-Quali", frauen: { blau: [], rot: [] }, maenner: { blau: [], rot: [] } }] };
    events.push(ev);
  }
  if (!ev.auto) return null;
  if (!Array.isArray(ev.runs)) ev.runs = Object.values(ev.runs || {}).filter(Boolean);
  let run = ev.runs.find(r => r && r.id === "q1");
  if (!run) { run = { id: "q1", label: "Team-Quali" }; ev.runs.push(run); }
  for (const g of ["frauen", "maenner"]) {
    run[g] = run[g] || {};
    for (const k of ["blau", "rot"]) {
      const alle = entries.filter(e => e.gender === g && e.kurs === k).sort((a, b) => a.zeit - b.zeit)
        .map(e => ({ name: e.name, zeit: e.zeit }));
      const z = alle.slice(0, 8);
      if (z.length) run[g][k] = z;
      // Ganzes Feld für den Tiefen-Regler (Ergänzung Michael/Claude, 19.12.2026)
      if (alle.length) { run[g].feld = run[g].feld || {}; run[g].feld[k] = alle; }
    }
  }
  return { v: 1, events, updatedAt: new Date().toISOString() };
}

/** Plausibilität vor dem Schreiben: fast alle zugeordnet, alle vier Gruppen gefüllt. */
function teamPlausibel(r) {
  const vier = ["frauen", "maenner"].every(g => ["blau", "rot"].every(k => r.entries.some(e => e.gender === g && e.kurs === k)));
  return r.teams > 0 && vier && r.entries.length >= 0.8 * 2 * r.teams;
}

async function teamSchreiben(meta, r) {
  if (process.env.DRY_RUN === "1") return "DRY_RUN – nichts geschrieben.";
  if (!FB.password) return "CC_PASSWORD fehlt – nichts geschrieben.";
  const token = await fbLogin();
  const state = await fbGetState(token);
  const vorher = JSON.stringify(autoEvent(state, meta));
  const neu = upsertTeam(state, meta, r.entries);
  if (!neu) return "Event ist manuell verwaltet – nicht angefasst.";
  if (JSON.stringify(autoEvent(neu, meta)) === vorher) return "Team: keine Änderung.";
  await fbPutState(token, neu);
  return `Firebase aktualisiert (Team ${meta.ort}: ${r.entries.length} Zeiten).`;
}

async function fbLogin() {
  const res = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + FB.apiKey,
    { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: FB.email, password: FB.password, returnSecureToken: true }) });
  if (!res.ok) throw new Error("Firebase-Login fehlgeschlagen (CC_PASSWORD prüfen): HTTP " + res.status);
  return (await res.json()).idToken;
}
async function fbGetState(token) {
  const res = await fetch(FB.dbUrl + "/state.json?auth=" + token, { headers: UA });
  if (!res.ok) throw new Error("Firebase lesen: HTTP " + res.status);
  return (await res.json()) || { v: 1, events: [], updatedAt: null };
}
async function fbPutState(token, state) {
  const res = await fetch(FB.dbUrl + "/state.json?auth=" + token,
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(state) });
  if (!res.ok) throw new Error("Firebase schreiben: HTTP " + res.status);
}
function upsert(state, evMeta, entries) {
  const events = Array.isArray(state.events) ? state.events.filter(Boolean) : Object.values(state.events || {});
  const id = "auto-" + evMeta.start;
  let ev = events.find(e => e && e.id === id);
  if (!ev) {
    ev = { id, ort: evMeta.ort, disziplin: evMeta.disziplin, datum: heute(), auto: true,
           runs: [{ id: "q1", label: "Q1", frauen: { blau: [], rot: [] }, maenner: { blau: [], rot: [] } },
                  { id: "q2", label: "Q2", frauen: { blau: [], rot: [] }, maenner: { blau: [], rot: [] } }] };
    events.push(ev);
  }
  if (!ev.auto) return null;
  // Firebase speichert leere Listen nicht: Ein vom Saisonkalender-Abgleich
  // angelegtes leeres Event kommt ohne frauen/maenner zurück (Snow Ruyi 28.11.).
  // Struktur deshalb vor dem Schreiben ergänzen (Ergänzung Michael/Claude).
  if (!Array.isArray(ev.runs)) ev.runs = Object.values(ev.runs || {}).filter(Boolean);
  for (const runId of ["q1", "q2"]) {
    let run = ev.runs.find(r => r && r.id === runId);
    if (!run) { run = { id: runId, label: runId.toUpperCase() }; ev.runs.push(run); }
    for (const g of ["frauen", "maenner"]) {
      run[g] = run[g] || {};
      for (const k of ["blau", "rot"]) {
        const zeiten = entries
          .filter(e => e.run === runId && e.gender === g && e.kurs === k)
          .sort((a, b) => a.zeit - b.zeit).slice(0, 8)
          .map(e => ({ name: e.name, zeit: e.zeit }));
        if (zeiten.length) run[g][k] = zeiten;
        // Ganzes Feld für den Tiefen-Regler (Ergänzung Michael/Claude, 19.12.2026)
        const feld = entries.filter(e => e.run === runId && e.gender === g && e.kurs === k)
          .sort((a, b) => a.zeit - b.zeit).map(e => ({ name: e.name, zeit: e.zeit }));
        if (feld.length) { run[g].feld = run[g].feld || {}; run[g].feld[k] = feld; }
      }
    }
  }
  return { v: 1, events, updatedAt: new Date().toISOString() };
}

// --- Handler ----------------------------------------------------------------
// Nur schreiben, wenn sich am eigenen Auto-Event etwas geändert hat
// (Ergänzung Michael/Claude, 25.10.2026): weniger Schreibvorgänge, kein
// unnötiges Überschreiben paralleler Command-Center-Änderungen.
function autoEvent(state, meta) {
  const events = Array.isArray(state && state.events) ? state.events : Object.values((state && state.events) || {});
  return events.find(e => e && e.id === "auto-" + meta.start) || null;
}
function anzahlZeiten(ev) {
  let n = 0;
  for (const r of (ev && ev.runs) || []) for (const g of ["frauen", "maenner"]) for (const k of ["blau", "rot"]) n += ((r[g] || {})[k] || []).length;
  return n;
}

exports.handler = async (event) => {
  const ok = (msg) => { console.log(msg); return { statusCode: 200, body: msg }; };
  try {
    const evMeta = aktuellesEvent();
    // Einmaliger Nachtrag vergangener Team-Qualis (z. B. Snow Ruyi 29.11. als Testlauf)
    if (!evMeta) {
      for (const d of TEAM_NACHTRAG) {
        const tm = KALENDER.find(k => k.teamTag && k.start === d);
        if (!tm || d >= heute()) continue;
        const blobs = require("@netlify/blobs");
        if (event && event.blobs) blobs.connectLambda(event);
        const st = blobs.getStore("testlauf");
        const alt = await st.get("teamNachtrag-" + d, { type: "json" });
        if (alt && (alt.erledigt || alt.versuche >= 6)) continue;   // erledigt oder aufgegeben
        const r = await leseTeam(tm, blobs);
        const msg = teamPlausibel(r) ? await teamSchreiben(tm, r) : "nicht plausibel – nichts geschrieben";
        const erledigt = /Firebase|keine Änderung/.test(msg);
        await st.setJSON("teamNachtrag-" + d, { zeit: new Date().toISOString(), erledigt, versuche: ((alt && alt.versuche) || 0) + 1,
          msg, protokoll: r.protokoll, beispiele: r.entries.slice(0, 8) });
        return ok("Team-Nachtrag " + d + ": " + msg + " | " + r.protokoll.join(" | "));
      }
    }
    if (!evMeta && process.env.FORCE !== "1") return ok("Kein Renntag – nichts zu tun.");
    const meta = evMeta || { ort: "TEST", disziplin: "PGS", start: heute(), end: heute() };

    // --- PDF-Testlauf: einmal erfolgreich reicht, Ergebnis ins Journal ---
    if (meta.test && meta.pdfTest) {
      const blobs = require("@netlify/blobs");
      if (event && event.blobs) blobs.connectLambda(event);
      const store = blobs.getStore("testlauf");
      // Einmalige Anmeldeprüfung mit CC_PASSWORD (meldet sich nur an, schreibt nichts)
      if (!(await store.get("loginCheck", { type: "json" }))) {
        let lc;
        try { await fbLogin(); lc = { ok: true }; }
        catch (e) { lc = { ok: false, fehler: FB.password ? String(e.message || e) : "CC_PASSWORD nicht gesetzt" }; }
        await store.setJSON("loginCheck", { ...lc, zeit: new Date().toISOString() });
      }
      const bisher = await store.get("pdfTest", { type: "json" });
      if (bisher && bisher.erfolg && bisher.version === PDF_VERSION) return ok("PDF-Test bereits erfolgreich – nichts zu tun.");
      let res;
      try {
        const { eventid, season, datum } = meta.pdfTest;
        const r = await lesePdfs(eventid, season, datum);
        const bsp = k => r.entries.filter(e => e.run === k).slice(0, 4);
        // Erfolg = bei Frauen UND Männern Zeiten aus beiden Läufen, alle mit Kurs
        const hat = (g, k) => r.entries.some(e => e.gender === g && e.run === k && e.kurs);
        const erfolg = ["frauen", "maenner"].every(g => hat(g, "q1") && hat(g, "q2")) && r.entries.every(e => e.kurs);
        res = { version: PDF_VERSION, zeit: new Date().toISOString(), erfolg, zeiten: r.entries.length,
                mitKurs: r.entries.filter(e => e.kurs).length, protokoll: r.protokoll, beispieleQ1: bsp("q1"), beispieleQ2: bsp("q2") };
      } catch (e) {
        res = { zeit: new Date().toISOString(), erfolg: false, fehler: String(e.message || e) };
      }
      await store.setJSON("pdfTest", res);
      return ok("PDF-Test: " + JSON.stringify(res).slice(0, 400));
    }

    if (meta.teamTag) {
      const blobs = require("@netlify/blobs");
      if (event && event.blobs) blobs.connectLambda(event);
      const r = await leseTeam(meta, blobs);
      await blobs.getStore("testlauf").setJSON("teamLauf-" + meta.start, { zeit: new Date().toISOString(), ...r, entries: undefined, beispiele: r.entries.slice(0, 8) });
      if (!teamPlausibel(r)) return ok("Team: noch nicht vollständig – " + r.protokoll.join(" | "));
      const msg = await teamSchreiben(meta, r);
      // Offizielle Zuordnung steht -> Live-Abruf schreibt für dieses Team-Event nichts mehr
      if (/Firebase|keine Änderung/.test(msg)) await blobs.getStore("testlauf").setJSON("teamFinal-" + meta.start, { zeit: new Date().toISOString() });
      return ok(msg);
    }
    if (!meta.eventid) return ok("Keine FIS-Event-ID im Kalender.");
    const { entries, protokoll, startlisten } = await lesePdfs(meta.eventid, SEASON, meta.start);
    protokoll.forEach(z => console.log(z));
    // Beobachtung für die Auswertung (Snow Ruyi): letzter Stand ins Journal
    try {
      const blobs = require("@netlify/blobs");
      if (event && event.blobs) blobs.connectLambda(event);
      // Offizielle Kurszuteilung für den Kurs-Abgleich des Live-Abrufs ablegen
      for (const [codex, sl] of Object.entries(startlisten || {}))
        if (Object.keys(sl.q1).length || Object.keys(sl.q2).length)
          await blobs.getStore("testlauf").setJSON("startliste-" + codex, { zeit: new Date().toISOString(), ...sl });
      await blobs.getStore("testlauf").setJSON("pdfLauf-" + meta.start, { zeit: new Date().toISOString(), zeiten: entries.length,
        mitKurs: entries.filter(e => e.kurs).length, protokoll, beispiele: entries.slice(0, 6) });
    } catch (e) { console.log("Journal nicht verfügbar:", e.message); }
    const alle = entries.filter(e => e.kurs && e.gender);
    if (!alle.length) return ok("Noch keine verwertbaren PDF-Daten.");
    console.log(`Total verwertbar: ${alle.length} Zeiten.`, JSON.stringify(alle.slice(0, 6)));

    if (process.env.DRY_RUN === "1") return ok("DRY_RUN – nichts geschrieben.");
    if (!FB.password) return ok("CC_PASSWORD fehlt – nichts geschrieben.");
    const token = await fbLogin();
    const state = await fbGetState(token);
    const vorher = JSON.stringify(autoEvent(state, meta));
    const zeitenVorher = anzahlZeiten(autoEvent(state, meta));
    const neu = upsert(state, meta, alle);
    if (!neu) return ok("Event ist manuell verwaltet – nicht angefasst.");
    if (JSON.stringify(autoEvent(neu, meta)) === vorher) return ok("Keine neuen Zeiten – nichts geschrieben.");
    const zuwachs = anzahlZeiten(autoEvent(neu, meta)) - zeitenVorher;
    await fbPutState(token, neu);
    return ok(`Firebase aktualisiert (+${zuwachs} neue, total ${alle.length} Zeiten aus PDFs, Event ${meta.ort}).`);
  } catch (err) {
    console.error(err);
    return { statusCode: 500, body: String(err.message || err) };
  }
};

// Selbsttest mit echten Zeilen aus den FIS-PDFs Cortina 13.12.2025 (Männer-Quali):
//   node functions/pdf-poller.js --selftest-pdf
if (process.argv.includes("--selftest-pdf")) {
  const sl1 = "Men's Parallel Giant Slalom\nSTART LIST QUALIFICATION RUN\nBLUE COURSE\n" +
    "1 18 9320014 KIM Sangkyum KOR 1989 17 9510316 CAVIEZEL Dario SUI 1995\n" +
    "3 22 7538766 MARCH Aaron ITA 1986 21 9320091 LEE Sangho KOR 1995\n" +
    "8 32 9290107 CORATTI Edwin ITA 1991 31 1054984 KARL Benjamin AUT 1985\n";
  const rl1 = "Men's Parallel Giant Slalom\nRESULTS QUALIFICATION RUN\n" +
    "1 22 7538766 MARCH Aaron ITA 1986 34.10 1 21 9320091 LEE Sangho KOR 1995 34.35\n" +
    "5 18 9320014 KIM Sangkyum KOR 1989 34.77 5 25 9290151 FELICETTI Mirko ITA 1992 35.17\n" +
    "48 9320129 CHO Wanhee KOR 1998 DNF 17 9510316 CAVIEZEL Dario SUI 1995 DNF\n";
  const rl2 = "Men's Parallel Giant Slalom\nRESULTS QUALIFICATION\n" +
    "1 22 7538766 MARCH Aaron ITA 1986 34.10 1 35.58 12 1:09.68\n" +
    "2 21 9320091 LEE Sangho KOR 1995 35.60 12 34.35 1 1:09.95\n" +
    "31 25 9290151 FELICETTI Mirko ITA 1992 DNF 35.17 5 DNF\n" +
    "33 46 9531244 WINTERS Cody USA 2000 35.96 22\n";
  const pruef = (t, ok) => { console.log((ok ? "OK   " : "FEHL ") + t); if (!ok) process.exitCode = 1; };
  const b1 = fp.parseStartlistePdf(sl1);
  pruef("Startliste: MARCH blau, LEE rot", b1["22"] === "blau" && b1["21"] === "rot");
  const q1 = fp.parseResultatePdf(rl1, "q1", b1);
  pruef("Q1: 4 Zeiten (DNF ausgelassen)", q1.length === 4);
  pruef("Q1: MARCH 34.10 blau, Männer", q1[0].name === "MARCH" && q1[0].zeit === 34.1 && q1[0].kurs === "blau" && q1[0].gender === "maenner");
  pruef("Q1: LEE 34.35 rot", q1[1].name === "LEE" && q1[1].zeit === 34.35 && q1[1].kurs === "rot");
  const q2 = fp.parseResultate2Pdf(rl2, q1, {});
  pruef("Q2: 2 Zeiten", q2.length === 2);
  pruef("Q2: MARCH 35.58 rot (Gegenkurs)", q2[0].zeit === 35.58 && q2[0].kurs === "rot");
  pruef("Q2: LEE 35.60 blau", q2[1].zeit === 35.6 && q2[1].kurs === "blau");
}

exports._lesePdfs = lesePdfs;
exports._fb = { fbLogin, fbGetState, fbPutState, autoEvent, dbUrl: FB.dbUrl };   // für functions/finals.js (Ergänzung 19.12.2026)
exports._leseTeamStartlistePdf = leseTeamStartlistePdf;
exports._leseTeam = leseTeam; exports._teamPlausibel = teamPlausibel; exports._upsertTeam = upsertTeam;   // für testlog ?pdfprobe (nur lesen, Ergänzung Michael/Claude)

// Selbsttest Team-Startliste (Ergänzung Michael/Claude, 01.12.2026) mit dem echten
// PDF von Snow Ruyi 29.11. und den dort live gemessenen Team-Zeiten:
//   node functions/pdf-poller.js --selftest-team
if (process.argv.includes("--selftest-team")) {
  (async () => {
    const fs = require("fs"), path = require("path");
    const pruef = (txt, ok) => { console.log((ok ? "OK   " : "FEHL ") + txt); if (!ok) process.exitCode = 1; };
    const { text, seiten } = await leseTeamStartlistePdf(fs.readFileSync(path.join(__dirname, "..", "test", "fixtures", "team-startliste-ruyi.pdf")));
    const sl = fp.parseTeamResultate(text), kurse = fp.kurseAusStartliste(seiten);
    const teams = sl.map(t => ({ bib: t.bib, team: t.team, mitglieder: t.mitglieder.map(m => ({ name: m.name, gender: m.gender, kurs: kurse[m.fis] || null })) }));
    pruef("Startliste: 23 Teams", teams.length === 23);
    pruef("Jedes Team genau 1x Blau und 1x Rot", teams.every(t => t.mitglieder.filter(m => m.kurs === "blau").length === 1 && t.mitglieder.filter(m => m.kurs === "rot").length === 1));
    const live = [[17,"rot",39.8],[17,"blau",42.89],[18,"rot",45.65],[18,"blau",40.78],[19,"rot",42.46],[19,"blau",44.73],[20,"rot",43.87],[20,"blau",40.82],[21,"rot",41.88],[21,"blau",43.76],[22,"rot",44.89],[22,"blau",40.84],[23,"rot",40.79],[23,"blau",44.63],[24,"rot",44.4],[24,"blau",41.47],[25,"rot",41.56],[25,"blau",44],[26,"rot",44.78],[26,"blau",41.25],[27,"rot",41.06],[27,"blau",45.46],[28,"rot",45.81],[28,"blau",41.11],[29,"rot",40.65],[29,"blau",45.84],[30,"rot",47.14],[30,"blau",42.92],[31,"rot",42.48],[31,"blau",46.83],[32,"rot",44.08],[32,"blau",41.81],[33,"rot",45.32],[33,"blau",45.74],[34,"rot",46.71],[34,"blau",41.95],[35,"rot",51.58],[35,"blau",47.23],[36,"rot",52.5],[36,"blau",41.6],[37,"rot",45.05],[37,"blau",46.37],[38,"rot",46.55],[38,"blau",44.4],[39,"rot",42.97],[39,"blau",46.09]]
      .map(([bib, kurs, zeit]) => ({ bib, kurs, zeit }));
    const { entries } = fp.teamLiveZuordnung(teams, live);
    const z = n => entries.find(e => e.name === n) || {};
    pruef("Live: 46 von 46 zugeordnet", entries.length === 46);
    for (const [n, t, k, g] of [["CAVIEZEL",39.8,"rot","maenner"],["BAETSCHI",42.89,"blau","frauen"],["PROMMEGGER",40.78,"blau","maenner"],
      ["ANKELE",45.65,"rot","frauen"],["GAUDET",40.82,"blau","maenner"],["MOISAN",43.87,"rot","frauen"],["CASANOVA",41.56,"rot","maenner"],["VON SIEBENTHAL",44,"blau","frauen"]])
      pruef(`${n} ${t} ${k} ${g}`, z(n).zeit === t && z(n).kurs === k && z(n).gender === g);
  })();
}
