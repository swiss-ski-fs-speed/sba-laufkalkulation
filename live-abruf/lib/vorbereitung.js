/**
 * Vorbereitungs-Check pro Renntag (Ergänzung Michael/Claude, 04.12.2026)
 * ======================================================================
 * Prüft für kommende Rennen, ob alles für den automatischen Abruf bereit ist:
 *   1. FIS-Event-Seite: Quali-Rennen mit unserem Codex gefunden? Startzeit, Status
 *   2. Live-Seite: Link auf der FIS-Seite (lv-sbpq<codex>) vorhanden?
 *   3. Live-Feed: liefert der FIS-Server bereits Daten (Startliste im Feed)?
 *   4. Startliste als PDF publiziert und vom System gelesen (Kurs pro Startnummer)?
 *   Team: Kurs pro Person aus der Team-Startliste lesbar?
 * Nur lesend gegenüber FIS. Ergebnis wird im Blob-Store abgelegt (vorbereitung).
 */
const fp = require("./fis-pdf.js");
const { RENNTAGE, TEAMTAGE } = require("./kalender.js");

const SEASON = "2027";
const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 sba-laufkalkulation (read-only)" };
const strip = h => h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

/**
 * Feste Notizen zu Renntagen, die sich nicht aus dem Journal ablesen lassen
 * (Ergänzung Michael/Claude, 04.12.2026). Werden als eigene Punkte angezeigt.
 */
const NOTIZEN = {
  "2026-11-28-einzel": [
    { titel: "Während des Rennens", ok: false, text: "Keine Live-Zeiten: Live-Adresse falsch angenommen (lv-sb… statt lv-sbpq…), Snowboard-Feed anders aufgebaut als alpin, PDF-Leser fand die Rennen nicht. Korrigiert in sba-v8 bis v10." },
    { titel: "Nachträglich geladen", ok: true, text: "28.11. 16:30 PDF-Weg 140 Zeiten (alle mit Kurs), 16:36 in die App geschrieben (Top 8 pro Kurs). Werte mit FIS-Live-Seite abgeglichen." },
  ],
  "2026-11-29-team": [
    { titel: "Während des Rennens", ok: true, text: "Team-Feed live vollständig aufgezeichnet (46 Zeiten, 04:18–04:55), damals bewusst nur Mitschnitt (Team-Modus noch nicht gebaut)." },
    { titel: "Nachträglich geladen", ok: true, text: "29.11. 11:10 aus Resultat-PDF + Live-Feed, 46 von 46 Zeiten zugeordnet (Team-Modus sba-v11), danach in die App geschrieben." },
  ],
};

const hhmm = iso => iso ? new Date(iso).toLocaleTimeString("de-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit" }) : "–";
const tagZH = iso => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Zurich" });

/** Nachkontrolle aus dem Journal: was kam live an, was ging in die App, was lieferte das PDF */
async function nachkontrolle(r, blobs, p) {
  const st = blobs.getStore("testlauf");
  const status = (await st.get("status", { type: "json" })) || { laeufe: {}, log: [] };
  // Live-Zeiten pro Codex
  const teile = []; let alleDa = true;
  for (const c of r.codexe) {
    const l = status.laeufe["sbpq" + c.codex];
    const lbl = c.gender === "team" ? "Team" : c.gender === "frauen" ? "Frauen" : "Männer";
    if (!l || !l.maxZeiten) { alleDa = false; teile.push(`${lbl} ${c.codex}: keine`); continue; }
    const z = Object.values(l.erstGesehen || {}).filter(t => tagZH(t) === r.datum).sort();
    teile.push(`${lbl} ${c.codex}: ${l.maxZeiten} Zeiten (mit Kurs ${l.mitKurs != null ? l.mitKurs : "?"})` + (z.length ? `, live ${hhmm(z[0])}–${hhmm(z[z.length - 1])}` : ""));
  }
  p("nach-live", "Live-Zeiten empfangen", alleDa, teile.join(" | "));
  // Schreiben in die App (Live-Abruf) laut Journal
  const tagLog = (status.log || []).filter(x => tagZH(x.t) === r.datum);
  const geschrieben = tagLog.filter(x => /Firebase aktualisiert|Team live: .*Firebase aktualisiert/.test(x.msg));
  const abgleich = tagLog.filter(x => /^Kurs-Abgleich/.test(x.msg)).pop();
  const fehler = tagLog.filter(x => /^Fehler/.test(x.msg));
  if (geschrieben.length) p("nach-app", "Live → App geschrieben", true, `${geschrieben.length}× aktualisiert, erstmals ${hhmm(geschrieben[0].t)}, zuletzt ${hhmm(geschrieben[geschrieben.length - 1].t)}` +
    (abgleich ? " · " + abgleich.msg.replace(/^Kurs-Abgleich: /, "Abgleich: ").slice(0, 160) : ""));
  else if (tagLog.length) p("nach-app", "Live → App geschrieben", false, "laut Journal nie geschrieben" + (abgleich ? " · " + abgleich.msg.slice(0, 160) : ""));
  else p("nach-app", "Live → App geschrieben", null, "kein Journal für diesen Tag (älter als das Journal)");
  if (fehler.length) p("nach-fehler", "Fehlermeldungen", false, `${fehler.length}× – zuletzt ${hhmm(fehler[fehler.length - 1].t)}: ${fehler[fehler.length - 1].msg.slice(0, 140)}`);
  // Resultat-PDF
  const pdf = await st.get((r.art === "team" ? "teamLauf-" : "pdfLauf-") + r.datum, { type: "json" });
  if (pdf) p("nach-pdf", "Resultat-PDF gelesen", r.art === "team" ? !!(pdf.protokoll || []).find(x => /Zugeordnet: [1-9]/.test(x)) : pdf.zeiten > 0,
    (r.art === "team" ? (pdf.protokoll || []).join(" | ") : `${pdf.zeiten} Zeiten (mit Kurs ${pdf.mitKurs})`) + " · Stand " + hhmm(pdf.zeit));
  else p("nach-pdf", "Resultat-PDF gelesen", null, "noch kein Stand");
}

function heute() { return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Zurich" }); }
function plusTage(d, n) { return new Date(new Date(d + "T12:00:00Z").getTime() + n * 864e5).toISOString().slice(0, 10); }

/** Alle Renntage (Einzel + Team mit Quali) als Liste { datum, ort, disziplin, eventid, art, codexe:[{codex,gender}] } */
function alleRenntage() {
  return [
    ...RENNTAGE.map(r => ({ datum: r.datum, ort: r.ort, disziplin: r.disziplin, eventid: r.eventid, art: "einzel", quali: r.quali,
      codexe: [{ codex: r.quali.frauen, gender: "frauen" }, { codex: r.quali.maenner, gender: "maenner" }] })),
    ...TEAMTAGE.filter(t => t.team.quali).map(t => ({ datum: t.datum, ort: t.ort, disziplin: t.disziplin, eventid: t.eventid, art: "team", team: t.team,
      codexe: [{ codex: t.team.quali, gender: "team" }] })),
  ].sort((a, b) => a.datum.localeCompare(b.datum));
}

/** Zeile der FIS-Event-Seite zu einem Codex: Startzeit, Status, Live-Link */
function zeileZuCodex(html, codex) {
  for (const chunk of html.split('class="table-row').slice(1)) {
    const t = strip("<x " + chunk);
    if (!new RegExp("\\b" + codex + "\\b").test(t)) continue;
    const live = (chunk.match(/https?:\/\/live\.fis-ski\.com\/lv-[a-z]+\d+\.htm/i) || [])[0] || null;
    const zeit = (t.match(/\b(\d{1,2}:\d{2})\b/) || [])[1] || null;
    const status = (t.match(/(Cancelled|Postponed|Rescheduled|Official results|Unofficial results|Scheduled|Start ?list)/i) || [])[1] || null;
    const raceid = (chunk.match(/raceid=(\d+)/) || [])[1] || null;
    return { raceid, zeit, status, live };
  }
  return null;
}

async function holeText(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/**
 * Prüfung eines Renntags. hilfen = { ladeFeed, decodeFeed, lesePdfs, leseTeam, blobs }
 * Liefert { datum, ort, art, zeit, punkte: [{ id, titel, ok: true|false|null, text }] }
 * ok: true = bereit, false = Problem, null = noch nicht fällig / unbekannt
 */
async function pruefeRenntag(r, hilfen) {
  const punkte = [];
  const p = (id, titel, ok, text) => punkte.push({ id, titel, ok, text });
  const tageBis = Math.round((new Date(r.datum + "T12:00:00Z") - new Date(heute() + "T12:00:00Z")) / 864e5);

  // 1. FIS-Event-Seite
  let html = null;
  try { html = await holeText(`https://www.fis-ski.com/DB/general/event-details.html?sectorcode=SB&eventid=${r.eventid}&seasoncode=${SEASON}`); }
  catch (e) { p("fis", "FIS-Event-Seite", false, "nicht erreichbar (" + e.message + ")"); }
  const zeilen = {};
  if (html) {
    for (const c of r.codexe) zeilen[c.codex] = zeileZuCodex(html, c.codex);
    const fehlend = r.codexe.filter(c => !zeilen[c.codex]);
    const abgesagt = r.codexe.filter(c => zeilen[c.codex] && /cancel|postpon|reschedul/i.test(zeilen[c.codex].status || ""));
    if (fehlend.length) p("fis", "Rennen im FIS-Kalender", false, "Codex " + fehlend.map(c => c.codex).join(", ") + " nicht gefunden – Kalender prüfen");
    else if (abgesagt.length) p("fis", "Rennen im FIS-Kalender", false, abgesagt.map(c => `${c.codex}: ${zeilen[c.codex].status}`).join(", "));
    else p("fis", "Rennen im FIS-Kalender", true, r.codexe.map(c => `${c.gender === "team" ? "Team" : c.gender === "frauen" ? "Frauen" : "Männer"} ${c.codex}` +
      (zeilen[c.codex].zeit ? ` · ${zeilen[c.codex].zeit} Ortszeit` : " · Zeit offen")).join(" | "));
  }

  // 2. Live-Seite verlinkt
  if (html) {
    const mitLink = r.codexe.filter(c => zeilen[c.codex] && zeilen[c.codex].live);
    const erwartet = r.codexe.map(c => `lv-sbpq${c.codex}`);
    const falsch = mitLink.filter(c => !new RegExp(`lv-sbpq${c.codex}\\.htm`, "i").test(zeilen[c.codex].live));
    if (falsch.length) p("live", "Live-Seite", false, "andere Adresse als erwartet: " + falsch.map(c => zeilen[c.codex].live).join(", "));
    else if (mitLink.length === r.codexe.length) p("live", "Live-Seite", true, "aufgeschaltet: " + erwartet.join(", "));
    else p("live", "Live-Seite", tageBis <= 0 ? false : null, mitLink.length ? `erst ${mitLink.length} von ${r.codexe.length} aufgeschaltet` : "noch nicht aufgeschaltet (kommt meist am Vortag)");
  }

  // 3. Live-Feed
  try {
    const st = [];
    for (const c of r.codexe) {
      const f = await hilfen.ladeFeed(`https://live.fis-ski.com/lv-sbpq${c.codex}.htm`);
      if (!f || !f.data) { st.push({ c, ok: false, t: "keine Daten" }); continue; }
      const sl = f.data.startlist || {}; const ph = f.data.runno && sl[f.data.runno[0]] != null ? f.data.runno[0] : Object.keys(sl)[0];
      const n = Object.values(((sl[ph] || {})[0] || {})[0] || {}).length;
      let zeiten = 0; try { zeiten = hilfen.decodeFeed(f.data).length; } catch (e) { /* egal */ }
      st.push({ c, ok: true, t: `${n} am Start` + (zeiten ? `, ${zeiten} Zeiten` : "") + (f.data.message && !/^(Wo)?[Mm]en's /.test(f.data.message) ? ` · «${String(f.data.message).slice(0, 60)}»` : "") });
    }
    const alleOk = st.every(x => x.ok);
    p("feed", "Live-Feed (Daten)", alleOk ? true : (tageBis <= 0 ? false : null),
      st.map(x => `${x.c.codex}: ${x.t}`).join(" | ") + (alleOk ? "" : tageBis > 0 ? " – normal vor dem Renntag" : ""));
  } catch (e) { p("feed", "Live-Feed (Daten)", null, "nicht prüfbar (" + e.message + ")"); }

  // 4. Startliste(n)
  try {
    if (r.art === "einzel") {
      const { startlisten, protokoll } = await hilfen.lesePdfs(r.eventid, SEASON, r.datum);
      const txt = [], probleme = [];
      for (const c of r.codexe) {
        const sl = (startlisten || {})[c.codex];
        const q1 = sl ? Object.values(sl.q1 || {}) : [];
        const b = q1.filter(k => k === "blau").length, rr = q1.filter(k => k === "rot").length;
        if (q1.length) txt.push(`${c.gender === "frauen" ? "Frauen" : "Männer"} Q1: ${q1.length} (Blau ${b} / Rot ${rr})`);
        else probleme.push(c.gender === "frauen" ? "Frauen" : "Männer");
      }
      p("startliste", "Startliste Q1 (PDF)", probleme.length ? (tageBis <= 0 ? false : null) : true,
        (txt.join(" | ") || "") + (probleme.length ? (txt.length ? " | " : "") + probleme.join(", ") + ": noch nicht publiziert/gelesen" : "") +
        (protokoll && protokoll.length && probleme.length ? " · " + protokoll[0] : ""));
    } else {
      const meta = { ...r, start: r.datum, team: r.team };
      const t = await hilfen.leseTeam(meta, hilfen.blobs);
      const sl = await hilfen.blobs.getStore("testlauf").get("teamStartliste-" + r.team.quali, { type: "json" });
      if (sl && sl.teams && sl.teams.length) p("startliste", "Team-Startliste (PDF)", !!sl.kurseOk,
        `${sl.teams.length} Teams · Kurs pro Person ${sl.kurseOk ? "gelesen (Blau/Rot je 1x)" : "NICHT eindeutig – live erst mit Resultat-PDF"}`);
      else p("startliste", "Team-Startliste (PDF)", tageBis <= 0 ? false : null, "noch nicht publiziert/gelesen" + (t.protokoll[0] ? " · " + t.protokoll[0] : ""));
    }
  } catch (e) { p("startliste", "Startliste (PDF)", null, "nicht prüfbar (" + e.message + ")"); }

  // Nach dem Start: Nachkontrolle (bleibt gespeichert, damit man später sieht, was ankam)
  if (tageBis <= 0 && hilfen.blobs) {
    try { await nachkontrolle(r, hilfen.blobs, p); } catch (e) { p("nach", "Nachkontrolle", null, "nicht möglich (" + e.message + ")"); }
  }
  for (const n of NOTIZEN[r.datum + "-" + r.art] || []) p("notiz", n.titel, n.ok, n.text);
  return { datum: r.datum, ort: r.ort, art: r.art, disziplin: r.disziplin, zeit: new Date().toISOString(), punkte };
}

module.exports = { alleRenntage, pruefeRenntag, zeileZuCodex, heute, plusTage };
