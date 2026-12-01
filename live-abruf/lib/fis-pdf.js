/**
 * FIS-Dokumente der Snowboard-Quali finden und lesen (Ergänzung Michael/Claude, 25.10.2026)
 * =====================================================================================
 * Verifiziert am 25.10.2026 mit Cortina 13.12.2025, Männer-Quali (Codex 6169,
 * raceid 24015):
 *  - Event-Seite (event-details.html?eventid=...): pro Rennen eine Zeile mit
 *    raceid-Link und Codex.
 *  - Resultat-Seite (results.html?sectorcode=SB&raceid=...): PDFs als
 *    data-link=".../competition-attachment/<uuid>.pdf" mit Beschriftung,
 *    z.B. "Start List - Qualification Run 1", "Results - Qualification Run 2".
 *  - PDFs zweispaltig: links BLUE COURSE, rechts RED COURSE, pro Zeile ein Paar.
 *    Text nach Zeilen-Aufbereitung (pdf-poller: nach y gruppiert, nach x
 *    sortiert), Startliste:
 *      "1 18 9320014 KIM Sangkyum KOR 1989 17 9510316 CAVIEZEL Dario SUI 1995"
 *    Resultate:
 *      "1 22 7538766 MARCH Aaron ITA 1986 34.10 1 21 9320091 LEE Sangho KOR 1995 34.35"
 *    Eintrag = Startnr. (1-3 Ziffern), FIS-Code (7 Ziffern), Name, Nation,
 *    [Zeit]. Erster Eintrag der Zeile = Blau, zweiter = Rot.
 * Funktionen ohne Netzwerk -> testbar (node functions/pdf-poller.js --selftest-pdf).
 */
const strip = h => h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#39;|&amp;/g, m => ({ "&nbsp;": " ", "&#39;": "'", "&amp;": "&" }[m])).replace(/\s+/g, " ").trim();

/** Event-Seite -> [{ raceid, codex, quali: bool, gender: "frauen"|"maenner"|null }] */
function parseEventRennen(html) {
  const out = [];
  for (const chunk of html.split('class="table-row').slice(1)) {
    const rid = chunk.match(/raceid=(\d+)/);
    if (!rid) continue;
    const t = strip("<x " + chunk);
    // Zwischen Codex und Disziplin kann ein Live-Link stehen ("6004 review"),
    // Snow Ruyi 28.11. (Ergänzung Michael/Claude)
    const m = t.match(/\b(\d{4})\b[^\d]{0,60}?Parallel (?:Giant )?Slalom( Qualification)?/);
    if (!m) continue;
    const g = (t.match(/\b(?:QUA|WC|WSC|EC) ([WM])\b/) || [])[1];
    out.push({ raceid: rid[1], codex: m[1], quali: !!m[2], gender: g === "W" ? "frauen" : g === "M" ? "maenner" : null });
  }
  return out;
}

/** Resultat-Seite -> [{ url, label, art: "startliste"|"resultat", run: "q1"|"q2" }] (nur Quali-Läufe) */
function parseAnhaenge(html) {
  const out = [];
  for (const chunk of html.split('data-link="').slice(1)) {
    const url = chunk.slice(0, chunk.indexOf('"'));
    if (!/competition-attachment\/.+\.pdf/.test(url)) continue;
    const label = strip(chunk.slice(chunk.indexOf(">") + 1)).replace(/\s*download.*$/i, "").trim();
    const run = /Run 1\b/i.test(label) ? "q1" : /Run 2\b/i.test(label) ? "q2" : null;
    const art = /^Start List/i.test(label) ? "startliste" : /^Results/i.test(label) ? "resultat" : null;
    if (run && art && /Qualification/i.test(label)) out.push({ url: url.replace(/&amp;/g, "&"), label, art, run });
  }
  return out;
}

// Eintrag: Startnr., FIS-Code, Name, Nation, [Jahrgang], [Zeit|DNF...]
const EINTRAG = /(\d{1,3}) (\d{7}) ([^\d]+?) ([A-Z]{3})(?: (?:19|20)\d{2})?(?: (\d{1,2}:\d{2}\.\d{2}|\d{1,3}\.\d{2}|DNF|DNS|DSQ|DQ))?(?=\s|$)/g;

function eintraegeProZeile(text) {
  const zeilen = [];
  for (const raw of text.split("\n")) {
    const e = [...raw.matchAll(EINTRAG)].map(m => ({ bib: m[1], fis: m[2], name: m[3].trim(), nation: m[4], zeit: m[5] || null }));
    if (e.length) zeilen.push(e);
  }
  return zeilen;
}

function genderAus(text) {
  const kopf = text.slice(0, 400);
  if (/\b(Ladies|Women)'?s?\b/i.test(kopf)) return "frauen";
  if (/\bMen'?s?\b/i.test(kopf)) return "maenner";
  return null;
}

/** Startlisten-PDF -> { bib: "blau"|"rot" } */
function parseStartlistePdf(text) {
  const bibKurs = {};
  for (const e of eintraegeProZeile(text)) {
    if (e.length >= 2) { bibKurs[e[0].bib] = "blau"; bibKurs[e[1].bib] = "rot"; }
  }
  return bibKurs;
}

function zeitSek(s) {
  const m = String(s || "").match(/^(?:(\d+):)?(\d{1,3}\.\d{2})$/);
  if (!m) return null;
  const sec = (m[1] ? parseInt(m[1], 10) * 60 : 0) + parseFloat(m[2]);
  return sec > 5 && sec < 600 ? Math.round(sec * 100) / 100 : null;
}

/** Resultat-PDF -> [{ name, zeit, gender, run, kurs, bib }]. Kurs aus der
 *  Startliste desselben Laufs (bib), sonst aus der Spalte (links Blau, rechts Rot). */
function parseResultatePdf(text, run, bibKurs) {
  const gender = genderAus(text);
  const out = [];
  for (const e of eintraegeProZeile(text)) {
    e.forEach((x, i) => {
      const zeit = zeitSek(x.zeit);
      if (!zeit) return;                                   // DNF/DSQ/leer
      const kurs = (bibKurs || {})[x.bib] || (e.length >= 2 ? (i === 0 ? "blau" : "rot") : null);
      // Name wie im Live-Feed: nur der Nachname in Grossbuchstaben ("PINHEIRO BRAATHEN Lucas" -> "PINHEIRO BRAATHEN")
      const name = x.name.replace(/\s+[A-ZÄÖÜ][a-zäöüéèàçñ'-].*$/, "").toUpperCase();
      out.push({ name, zeit, gender, run, kurs, bib: Number(x.bib) });
    });
  }
  return out;
}

/** Resultat-PDF Lauf 2 = Gesamttabelle der Quali. Pro Zeile: Rang, Startnr.,
 *  FIS-Code, Name, Nation, Jahrgang, Zeit Blau, Rang, Zeit Rot, Rang, Total.
 *  Verifiziert Cortina 13.12.2025 (Frauen 32/32, Männer 30/30 Zeiten):
 *    "1 22 7538766 MARCH Aaron ITA 1986 34.10 1 35.58 12 1:09.68"
 *  -> Total = grösste Zeit; Lauf-1-Zeit aus den Lauf-1-Resultaten bekannt;
 *  die übrige Zeit ist Lauf 2. Kurs: Startliste Lauf 2, sonst Gegenkurs zu Lauf 1.
 *  Kontrolle: Lauf 1 + Lauf 2 = Total. */
const ZEILE2 = /^\s*\d{1,3}\s+(\d{1,3}) (\d{7}) ([^\d]+?) ([A-Z]{3})(.*)$/;
function parseResultate2Pdf(text, q1, bibKurs2) {
  const gender = genderAus(text);
  const lauf1 = new Map((q1 || []).map(e => [String(e.bib), e]));
  const out = [];
  for (const raw of text.split("\n")) {
    const m = raw.match(ZEILE2);
    if (!m) continue;
    const bib = m[1], rest = m[5];
    if (/DNF|DNS|DSQ|DQ/.test(rest)) continue;
    const zeiten = [...rest.matchAll(/(\d{1,2}:\d{2}\.\d{2})|(\d{2}\.\d{2})/g)].map(z => zeitSek(z[0])).filter(Boolean);
    if (zeiten.length < 3) continue;                       // nur Lauf 1 gefahren
    const total = Math.max(...zeiten);
    const l1 = lauf1.get(bib);
    if (!l1) continue;
    const rest2 = zeiten.filter(z => z !== total);
    const i = rest2.indexOf(l1.zeit);
    if (i < 0) continue;
    rest2.splice(i, 1);
    if (rest2.length !== 1) continue;
    if (Math.abs(l1.zeit + rest2[0] - total) > 0.011) continue;   // Kontrolle
    const kurs = (bibKurs2 || {})[bib] || (l1.kurs === "blau" ? "rot" : l1.kurs === "rot" ? "blau" : null);
    const name = m[3].trim().replace(/\s+[A-ZÄÖÜ][a-zäöüéèàçñ'-].*$/, "").toUpperCase();
    out.push({ name, zeit: rest2[0], gender, run: "q2", kurs, bib: Number(bib) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Team-Events (Mixed Team Parallel) – Ergänzung Michael/Claude, 29.11.2026
// Format (Snow Ruyi 29.11.): pro Team ein Mann und eine Frau, je ein Lauf,
// einer auf Blau, einer auf Rot. FIS listet im Team immer zuerst den Mann.
// ---------------------------------------------------------------------------

/** Event-Seite -> raceid des Rennens mit diesem Codex (oder null). */
function raceidZuCodex(html, codex) {
  for (const chunk of html.split('class="table-row').slice(1)) {
    const rid = chunk.match(/raceid=(\d+)/);
    if (rid && new RegExp("\\b" + codex + "\\b").test(strip("<x " + chunk))) return rid[1];
  }
  return null;
}

/** Resultat-Seite -> URL des PDFs "Results - Qualification" (ohne Run-Nummer). */
function teamResultatPdf(html) {
  for (const chunk of html.split('data-link="').slice(1)) {
    const url = chunk.slice(0, chunk.indexOf('"'));
    if (!/competition-attachment\/.+\.pdf/.test(url)) continue;
    const label = strip(chunk.slice(chunk.indexOf(">") + 1)).replace(/\s*download.*$/i, "").trim();
    if (/^Results/i.test(label) && /Qualification/i.test(label) && !/Run \d/i.test(label)) return url.replace(/&amp;/g, "&");
  }
  return null;
}

/** Resultat-Seite -> URL des PDFs "Start List - Qualification" (ohne Run-Nummer). */
function teamStartlistePdf(html) {
  for (const chunk of html.split('data-link="').slice(1)) {
    const url = chunk.slice(0, chunk.indexOf('"'));
    if (!/competition-attachment\/.+\.pdf/.test(url)) continue;
    const label = strip(chunk.slice(chunk.indexOf(">") + 1)).replace(/\s*download.*$/i, "").trim();
    if (/^Start List/i.test(label) && /Qualification/i.test(label) && !/Run \d/i.test(label)) return url.replace(/&amp;/g, "&");
  }
  return null;
}

/**
 * Kurs pro Person aus der Team-Startliste (Ergänzung Michael/Claude, 01.12.2026).
 * Die FIS zeichnet unter jeder Person eine leere Zeit-Linie, entweder in der
 * Spalte "BLUE COURSE" oder "RED COURSE" (Grafik, kein Text). Eingabe pro Seite:
 * Textstücke [{ str, x, y }] und waagrechte Linien [{ x0, x1, y }] (PDF-Koordinaten).
 * Ergebnis: { "<FIS-Code>": "blau"|"rot" }.
 */
function kurseAusStartliste(seiten) {
  const kurse = {};
  for (const { texte, linien } of seiten) {
    const blau = texte.find(t => /BLUE COURSE/i.test(t.str)), rot = texte.find(t => /RED COURSE/i.test(t.str));
    const total = texte.find(t => /^Total$/i.test(t.str.trim()));
    if (!blau || !rot) continue;
    const grenzeBR = rot.x - 4, grenzeRT = total ? total.x - 10 : rot.x + 2 * (rot.x - blau.x);
    for (const t of texte) {
      if (!/^\d{7}$/.test(t.str.trim())) continue;
      // Linie knapp unter der Textzeile (Ruyi: 4.5 pt), nur Zeit-Spalten
      const l = linien.filter(l => l.y < t.y && t.y - l.y < 9 && (l.x1 - l.x0) > 20 && (l.x1 - l.x0) < 200)
        .map(l => ({ ...l, cx: (l.x0 + l.x1) / 2 }))
        .filter(l => l.cx > blau.x - 15 && l.cx < grenzeRT)
        .sort((a, b) => (t.y - a.y) - (t.y - b.y))[0];
      if (l) kurse[t.str.trim()] = l.cx < grenzeBR ? "blau" : "rot";
    }
  }
  return kurse;
}

/**
 * Live-Zuordnung Team-Quali: Kurs pro Person aus der Startliste, Zeit pro Team
 * und Kurs aus dem Live-Feed -> sofort Name, Geschlecht, Kurs.
 * startliste: [{ bib, team, mitglieder: [{ name, gender, kurs }] }]
 */
function teamLiveZuordnung(startliste, live) {
  const out = [], offen = [];
  for (const t of startliste || []) {
    for (const e of (live || []).filter(x => +x.bib === +t.bib && x.kurs)) {
      const m = t.mitglieder.filter(m => m.kurs === e.kurs);
      if (m.length === 1) out.push({ name: m[0].name, zeit: e.zeit, gender: m[0].gender, run: "q1", kurs: e.kurs, team: t.team });
      else offen.push(`${t.team} ${e.kurs}`);
    }
  }
  return { entries: out, offen };
}

/** Nachname wie in der App: Grossbuchstaben-Teil des Namens ("von SIEBENTHAL Xenia" -> "VON SIEBENTHAL"). */
function nachname(voll) {
  const t = String(voll).trim().split(/\s+/);
  let last = -1;
  t.forEach((w, i) => { if (/[A-ZÄÖÜ]{2,}/.test(w) && w === w.toUpperCase()) last = i; });
  return (last >= 0 ? t.slice(0, last + 1) : t.slice(0, 1)).join(" ").toUpperCase();
}

/** Resultat-PDF Team-Quali (Text) -> [{ rang, bib, team, mitglieder: [{ fis, name, zeit|null, gender }] }] */
function parseTeamResultate(text) {
  const teams = [];
  let akt = null;
  for (const raw of text.split("\n")) {
    const z = raw.trim();
    const t = z.match(/^(\d{1,2}) (\d{1,3}) ([A-Z]{3}) - (.+?)(?: (\d{1,2}:\d{2}\.\d{2}))?(?: \d{1,2}\.\d{2})?$/);
    if (t) { akt = { rang: +t[1], bib: +t[2], nation: t[3], team: t[4].trim(), mitglieder: [] }; teams.push(akt); continue; }
    const m = z.match(/^(\d{7}) (.+?) ((?:19|20)\d{2})(?: (\d{1,2}:\d{2}\.\d{2}|\d{1,3}\.\d{2}|DNF|DNS|DSQ|DQ))?(?:\s|$)/);
    if (m && akt && akt.mitglieder.length < 2) {
      const zt = m[4] && /\d/.test(m[4]) ? (m[4].includes(":") ? +m[4].split(":")[0] * 60 + parseFloat(m[4].split(":")[1]) : parseFloat(m[4])) : null;
      akt.mitglieder.push({ fis: m[1], name: nachname(m[2]), zeit: zt != null ? Math.round(zt * 100) / 100 : null,
                            gender: akt.mitglieder.length === 0 ? "maenner" : "frauen" });
    }
  }
  return teams.filter(t => t.mitglieder.length === 2);
}

/**
 * Team-Resultate + Live-Feed -> App-Einträge. Der Kurs steht nur im Live-Feed
 * (pro Team und Lauf, ohne Namen), die Namen nur im PDF: Zuordnung über
 * Startnummer und identische Zeit (±0.005 s). Ohne Treffer kein Eintrag.
 */
function teamEintraege(teams, live) {
  const proBib = new Map();
  for (const e of live || []) if (e.kurs) (proBib.get(+e.bib) || proBib.set(+e.bib, []).get(+e.bib)).push(e);
  const out = [], offen = [];
  for (const t of teams) for (const m of t.mitglieder) {
    if (m.zeit == null) continue;
    const treffer = (proBib.get(t.bib) || []).filter(e => Math.abs(e.zeit - m.zeit) < 0.006);
    if (treffer.length === 1) out.push({ name: m.name, zeit: m.zeit, gender: m.gender, run: "q1", kurs: treffer[0].kurs, team: t.team });
    else offen.push(`${t.team} ${m.name} ${m.zeit}`);
  }
  return { entries: out, offen };
}

module.exports = { parseEventRennen, parseAnhaenge, parseStartlistePdf, parseResultatePdf, parseResultate2Pdf, genderAus,
                   raceidZuCodex, teamResultatPdf, teamStartlistePdf, parseTeamResultate, teamEintraege, kurseAusStartliste, teamLiveZuordnung, nachname };
