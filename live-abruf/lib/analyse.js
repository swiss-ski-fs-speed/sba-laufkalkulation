/**
 * Analysen über das ganze Feld (Ergänzung Michael/Claude, 19.12.2026)
 * ===================================================================
 * Grundlage sind die vollständigen FIS-Livefeeds (alle Athlet:innen, nicht nur
 * die Top 8 der App):
 *   - Quali-Feed  lv-sbpq<codex>: Q1/Q2, Kurs, Zeit, Startreihenfolge
 *   - Final-Feed  lv-sbp<codex>:  K.-o.-Läufe (1/8 … Final), Kurs, Sieger, Rückstand
 *
 * 1+2  Kursvergleich ganzes Feld mit Sicherheitsangabe (Paarvergleich derselben
 *      Athlet:innen auf beiden Kursen, Laufeffekt herausgerechnet, 95 %-Bereich)
 * 3    Finals: Siege nach Kurs, Siege der besser Qualifizierten
 * 4    Veränderung während der Quali (pro 10 Starter:innen, je Kurs und Lauf)
 * 6    Quali → Final: Quali-Platz gegenüber Schlussrang
 */

/* ---------------- Hilfen ---------------- */
const mittel = a => a.reduce((s, x) => s + x, 0) / a.length;
const median = a => { const s = a.slice().sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const varianz = a => { if (a.length < 2) return 0; const m = mittel(a); return a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1); };
const r2 = x => x == null || !isFinite(x) ? null : Math.round(x * 100) / 100;
const arr = v => (Array.isArray(v) ? v : Object.values(v || {}));
/** Ausreisser (Sturz, grober Fehler) entfernen: > 3 robuste Standardabweichungen und > 1 s vom Median */
function ohneAusreisser(werte) {
  if (werte.length < 5) return { werte, entfernt: 0 };
  const m = median(werte), mad = median(werte.map(x => Math.abs(x - m))) * 1.4826;
  const grenze = Math.max(3 * mad, 1.0);
  const w = werte.filter(x => Math.abs(x - m) <= grenze);
  return { werte: w, entfernt: werte.length - w.length };
}
function geschlecht(d) {
  const g = String(((d.raceinfodetail || {}).gender) || (d.raceinfo || {})[4] || "").toUpperCase();
  return g === "W" ? "frauen" : g === "M" ? "maenner" : null;
}
function fahrer(d) {
  const m = new Map();
  for (const r of arr(d.racers)) if (r) m.set(r[0], { id: r[0], name: String(r[1] || "").trim().toUpperCase(), vorname: String(r[2] || "").trim(), nation: String(r[3] || "").trim() });
  return m;
}
const kursVon = c => /blue|blau/i.test(String(c)) ? "blau" : /red|rot/i.test(String(c)) ? "rot" : null;

/* ---------------- Quali: ganzes Feld ---------------- */
/** Quali-Feed -> { gender, eintraege: [{ id, name, nation, lauf (1|2), kurs, zeit, start (1..n), status }] } */
function qualiFeld(d) {
  const sl = d.startlist || {};
  const ph = d.runno && sl[d.runno[0]] != null ? d.runno[0] : (sl[0] != null ? 0 : Object.keys(sl)[0]);
  const startl = (sl[ph] || {})[0] || {}, res = (d.result || {})[ph] || {}, def = (d.racedef || {})[ph] || {};
  const leute = fahrer(d), lauf1 = new Map(), eintraege = [];
  for (const lauf of Object.keys(startl).map(Number).sort((a, b) => a - b)) {
    const defs = arr(def[lauf]); let ziel = defs.findIndex(x => x && x[0] === "finish"); if (ziel < 0) ziel = defs.length - 1;
    let start = 0;
    for (const [pos, s] of Object.entries(startl[lauf] || {})) {
      if (!s) continue;
      start++;
      const p = leute.get(s[0]) || { id: s[0], name: "?" + s[0], nation: "" };
      const status = String(s[2] || "");
      const messung = ((res[lauf] || {})[pos] || {})[ziel];
      let zeit = null;
      if (messung != null && !/^(dq|dnf|dns|dsq)$/i.test(status)) {
        const [roh, flag] = String(messung).split(":"); let ms = Number(roh);
        if (isFinite(ms)) {
          if (lauf > 0 && lauf1.has(s[0]) && (flag === "c" || ms > 1.5 * lauf1.get(s[0]))) ms -= lauf1.get(s[0]);
          if (lauf === 0) lauf1.set(s[0], ms);
          zeit = ms / 1000;
        }
      }
      eintraege.push({ id: s[0], name: p.name, nation: p.nation, bib: s[1], lauf: lauf + 1, kurs: kursVon(s[4]) || kursVon(s[3]), zeit, start, status });
    }
  }
  return { gender: geschlecht(d), eintraege };
}

/**
 * 1+2 Kursvergleich: Paare (gleiche Person, Q1 und Q2 auf verschiedenen Kursen).
 * Gruppe A: Q1 Blau / Q2 Rot, Gruppe B: Q1 Rot / Q2 Blau, d = Blau − Rot.
 *   Kurs  = (Mittel_A + Mittel_B) / 2   (negativ = Blau schneller)
 *   Lauf  = (Mittel_B − Mittel_A) / 2   (positiv = Q2 langsamer)
 * 95 %-Bereich ±1.96·SE. «gesichert», wenn der Bereich 0 nicht enthält.
 */
function kursVergleich(feld) {
  const proPerson = new Map();
  for (const e of feld.eintraege) if (e.zeit != null && e.kurs) (proPerson.get(e.id) || proPerson.set(e.id, {}).get(e.id))[e.lauf] = e;
  const A = [], B = [];
  for (const p of proPerson.values()) {
    if (!p[1] || !p[2] || p[1].kurs === p[2].kurs) continue;
    const blau = p[1].kurs === "blau" ? p[1].zeit : p[2].zeit, rot = p[1].kurs === "rot" ? p[1].zeit : p[2].zeit;
    (p[1].kurs === "blau" ? A : B).push(blau - rot);
  }
  const a = ohneAusreisser(A), b = ohneAusreisser(B);
  const res = { paare: A.length + B.length, ausreisser: a.entfernt + b.entfernt, nA: a.werte.length, nB: b.werte.length };
  if (a.werte.length >= 3 && b.werte.length >= 3) {
    const se = 0.5 * Math.sqrt(varianz(a.werte) / a.werte.length + varianz(b.werte) / b.werte.length);
    res.delta = r2((mittel(a.werte) + mittel(b.werte)) / 2);
    res.lauf = r2((mittel(b.werte) - mittel(a.werte)) / 2);
    res.bereich = r2(1.96 * se);
    res.methode = "paare, laufbereinigt";
  } else {
    // nur eine Gruppe: Kurs und Lauf nicht trennbar -> Mittelwert, als unsicher markiert
    const alle = a.werte.concat(b.werte);
    if (alle.length >= 3) { res.delta = r2(mittel(alle)); res.bereich = r2(1.96 * Math.sqrt(varianz(alle) / alle.length)); res.methode = "paare, Lauf nicht trennbar"; }
  }
  if (res.delta != null) res.gesichert = Math.abs(res.delta) > res.bereich;
  return res;
}

/**
 * 4 Veränderung während der Quali: pro Lauf und Kurs Regression
 *   Zeit = α + β·(Zeit im anderen Lauf) + γ·Startplatz
 * γ·10 = Zeitänderung pro 10 Starter:innen (positiv = Kurs wird langsamer).
 */
function verlauf(feld) {
  const proPerson = new Map();
  for (const e of feld.eintraege) if (e.zeit != null && e.kurs) (proPerson.get(e.id) || proPerson.set(e.id, {}).get(e.id))[e.lauf] = e;
  const out = [];
  for (const lauf of [1, 2]) for (const kurs of ["blau", "rot"]) {
    const pts = [];
    for (const p of proPerson.values()) { const x = p[lauf], o = p[3 - lauf]; if (x && o && x.kurs === kurs) pts.push([x.zeit, o.zeit, x.start]); }
    if (pts.length < 8) { out.push({ lauf, kurs, n: pts.length }); continue; }
    // Ausreisser über Differenz zur anderen Laufzeit entfernen
    const diffs = pts.map(p => p[0] - p[1]), m = median(diffs), mad = median(diffs.map(x => Math.abs(x - m))) * 1.4826;
    const P = pts.filter((p, i) => Math.abs(diffs[i] - m) <= Math.max(3 * mad, 1.0));
    const fit = ols(P.map(p => [1, p[1], p[2]]), P.map(p => p[0]));
    if (!fit) { out.push({ lauf, kurs, n: P.length }); continue; }
    out.push({ lauf, kurs, n: P.length, pro10: r2(fit.b[2] * 10), bereich: r2(1.96 * fit.se[2] * 10), gesichert: Math.abs(fit.b[2]) > 1.96 * fit.se[2] });
  }
  return out;
}
/** Kleinste Quadrate (Normalgleichungen, 3x3) */
function ols(X, y) {
  const k = X[0].length, n = X.length; if (n <= k + 1) return null;
  const XtX = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => X.reduce((s, r) => s + r[i] * r[j], 0)));
  const Xty = Array.from({ length: k }, (_, i) => X.reduce((s, r, t) => s + r[i] * y[t], 0));
  const inv = invertiere(XtX); if (!inv) return null;
  const b = inv.map(r => r.reduce((s, v, j) => s + v * Xty[j], 0));
  const rss = X.reduce((s, r, t) => s + (y[t] - r.reduce((u, v, j) => u + v * b[j], 0)) ** 2, 0);
  const s2 = rss / (n - k);
  return { b, se: inv.map((r, i) => Math.sqrt(Math.max(0, r[i] * s2))) };
}
function invertiere(M) {
  const n = M.length, A = M.map((r, i) => r.concat(Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))));
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    const f = A[c][c]; for (let j = 0; j < 2 * n; j++) A[c][j] /= f;
    for (let r = 0; r < n; r++) if (r !== c) { const g = A[r][c]; for (let j = 0; j < 2 * n; j++) A[r][j] -= g * A[c][j]; }
  }
  return A.map(r => r.slice(n));
}

/* ---------------- Finals ---------------- */
const RUNDE = { 5: "1/32", 4: "1/16", 3: "1/8", 2: "Viertelfinal", 1: "Halbfinal", "0A": "Final", "0B": "Kleiner Final" };
/** Final-Feed -> Läufe [{ phase, runde, blau:{…}, rot:{…}, sieger: "blau"|"rot"|null, rueckstand (s) }] */
function finalLaeufe(d) {
  const sl = d.startlist || {}, res = d.result || {}, def = d.racedef || {}, leute = fahrer(d), out = [];
  for (const ph of Object.keys(sl)) {
    const defs = arr((def[ph] || {})[0]);
    const iZiel = defs.findIndex(x => x && x[0] === "finish"), iFarbe = defs.findIndex(x => x && x[0] === "assigncolor");
    const heats = Object.keys(sl[ph] || {}).filter(h => sl[ph][h]).map(Number).sort((a, b) => a - b);
    heats.forEach((h, hi) => {
      const paar = arr(((sl[ph][h] || {})[0]) || {});
      if (paar.length !== 2 || !paar[0] || !paar[1]) return;
      const seiten = paar.map((s, slot) => {
        const r = (((res[ph] || {})[0]) || {})[hi * 2 + slot] || {};   // result[Phase][0][Lauf-Index]
        const p = leute.get(s[0]) || { name: "?" + s[0], nation: "" };
        return { id: s[0], name: p.name, nation: p.nation, seed: s[1], status: String(s[2] || ""), weiter: s[3] === "q",
                 kurs: kursVon(r[iFarbe >= 0 ? iFarbe : 6]), gap: r[iZiel >= 0 ? iZiel : 3] };
      });
      let sieger = null;
      const gueltig = x => x.gap != null && !/dnf|dsq|dq|dns/i.test(x.status);
      if (seiten[0].weiter !== seiten[1].weiter) sieger = seiten[0].weiter ? 0 : 1;
      else if (gueltig(seiten[0]) && gueltig(seiten[1])) sieger = seiten[0].gap <= seiten[1].gap ? 0 : 1;
      else if (gueltig(seiten[0]) !== gueltig(seiten[1])) sieger = gueltig(seiten[0]) ? 0 : 1;
      const lauf = { phase: ph, runde: RUNDE[ph] || ph, sieger: null, rueckstand: null };
      for (const s of seiten) if (s.kurs) lauf[s.kurs] = { id: s.id, name: s.name, nation: s.nation, seed: s.seed };
      // Kurswahl (Ergänzung Michael/Claude, 19.12.2026): die besser Gesetzte wählt den Kurs
      const sd = seiten.map(x => Number(x.seed));
      if (seiten[0].kurs && seiten[1].kurs && isFinite(sd[0]) && isFinite(sd[1]) && sd[0] !== sd[1]) lauf.wahl = seiten[sd[0] < sd[1] ? 0 : 1].kurs;
      if (sieger != null && seiten[sieger].kurs) {
        lauf.sieger = seiten[sieger].kurs;
        const v = seiten[1 - sieger]; lauf.rueckstand = gueltig(v) ? r2(v.gap / 1000) : null;
        lauf.besserGesetztGewinnt = seiten[sieger].seed < seiten[1 - sieger].seed;
      }
      out.push(lauf);
    });
  }
  return out;
}
/** Schlussrang aus den K.-o.-Läufen (Final 1/2, kleiner Final 3/4, sonst Rangbereich der Runde) */
function schlussraenge(laeufe) {
  const rang = new Map();
  const set = (id, r) => { if (!rang.has(id)) rang.set(id, r); };
  for (const L of laeufe) {
    if (!L.sieger || !L.blau || !L.rot) continue;
    const s = L[L.sieger], v = L[L.sieger === "blau" ? "rot" : "blau"];
    if (L.phase === "0A") { set(s.id, "1"); set(v.id, "2"); }
    else if (L.phase === "0B") { set(s.id, "3"); set(v.id, "4"); }
  }
  for (const L of laeufe) {
    if (!L.sieger || !L.blau || !L.rot || /^0/.test(L.phase)) continue;
    const v = L[L.sieger === "blau" ? "rot" : "blau"], n = 2 ** Number(L.phase);
    set(v.id, `${n + 1}–${2 * n}`);
  }
  // Ohne erkennbaren Sieger (z. B. beide disqualifiziert): Rangbereich der Runde
  for (const L of laeufe) for (const k of ["blau", "rot"]) if (L[k] && !rang.has(L[k].id)) {
    const r = L.phase === "0A" ? "1–2" : L.phase === "0B" ? "3–4" : `${2 ** Number(L.phase) + 1}–${2 ** (Number(L.phase) + 1)}`;
    const alt = rang.get(L[k].id);
    if (!alt) rang.set(L[k].id, r);
  }
  return rang;
}
/**
 * Kurswahl der Gesetzten: wie oft Blau gewählt wurde und wie oft die Gesetzten
 * auf dem gewählten Kurs gewannen – getrennt nach Blau und Rot. Nur wenn beide
 * Kurse gewählt wurden, lassen sich Kurs- und Favoritenvorteil auseinanderhalten.
 */
function kurswahl(laeufe) {
  const L = laeufe.filter(x => x.sieger && x.wahl);
  const z = k => { const m = L.filter(x => x.wahl === k); return { n: m.length, siege: m.filter(x => x.sieger === k).length }; };
  return { n: L.length, blau: z("blau"), rot: z("rot") };
}
function finalAuswertung(laeufe) {
  const mitSieger = laeufe.filter(L => L.sieger);
  const blau = mitSieger.filter(L => L.sieger === "blau").length;
  const besser = mitSieger.filter(L => L.besserGesetztGewinnt).length;
  const proRunde = {};
  for (const L of mitSieger) { const r = proRunde[L.runde] || (proRunde[L.runde] = { laeufe: 0, blau: 0, besser: 0, wahlBlau: 0 }); r.laeufe++; if (L.sieger === "blau") r.blau++; if (L.besserGesetztGewinnt) r.besser++; if (L.wahl === "blau") r.wahlBlau++; }
  const rang = schlussraenge(laeufe), teilnehmer = new Map();
  for (const L of laeufe) for (const k of ["blau", "rot"]) if (L[k]) {
    const t = teilnehmer.get(L[k].id) || { id: L[k].id, name: L[k].name, nation: L[k].nation, seed: L[k].seed, siegeBlau: 0, siegeRot: 0, niederlagen: 0 };
    if (L.sieger === k) t[k === "blau" ? "siegeBlau" : "siegeRot"]++; else if (L.sieger) t.niederlagen++;
    teilnehmer.set(L[k].id, t);
  }
  const quFi = [...teilnehmer.values()].map(t => ({ ...t, rang: rang.get(t.id) || null })).sort((a, b) => a.seed - b.seed);
  return { laeufe: mitSieger.length, siegeBlau: blau, siegeRot: mitSieger.length - blau, besserGesetzt: besser, proRunde, quFi, wahl: kurswahl(laeufe) };
}

/** Komplette Analyse eines Geschlechts */
function analysiere(qualiDaten, finalDaten) {
  const out = {};
  // Abgeschlossen? FIS-Meldung z. B. "Elimination Run completed", "Race completed - Official results"
  const fertig = d => /completed|official results/i.test(String((d && d.message) || ""));
  out.qualiFertig = fertig(qualiDaten);
  out.finalFertig = fertig(finalDaten);
  if (qualiDaten) {
    const feld = qualiFeld(qualiDaten);
    out.feld = { q1: feld.eintraege.filter(e => e.lauf === 1 && e.zeit != null).length, q2: feld.eintraege.filter(e => e.lauf === 2 && e.zeit != null).length };
    out.kurs = kursVergleich(feld);
    out.verlauf = verlauf(feld);
  }
  if (finalDaten) {
    const L = finalLaeufe(finalDaten);
    if (L.length) out.final = finalAuswertung(L);
  }
  return out;
}

/**
 * Finals live (Ergänzung Michael/Claude, 19.12.2026): kompakte Zusammenfassung
 * für die App während der Finals – Siege pro Kurs (gesamt und pro Runde),
 * mittlerer Vorsprung der Sieger pro Kurs, die letzten Läufe.
 */
const RUNDEN_REIHE = ["1/32", "1/16", "1/8", "Viertelfinal", "Halbfinal", "Kleiner Final", "Final"];
function finalsLive(laeufe, meldung) {
  const fertig = laeufe.filter(L => L.sieger && L.blau && L.rot);
  if (!fertig.length) return null;
  const reihe = L => RUNDEN_REIHE.indexOf(L.runde);
  fertig.sort((a, b) => reihe(a) - reihe(b));
  const proRunde = [];
  for (const L of fertig) {
    let r = proRunde.find(x => x.runde === L.runde);
    if (!r) proRunde.push(r = { runde: L.runde, laeufe: 0, blau: 0 });
    r.laeufe++; if (L.sieger === "blau") r.blau++;
  }
  // Median, damit ein Sturz (z. B. +8 s) den Wert nicht verzerrt
  const vorsprung = k => { const v = fertig.filter(L => L.sieger === k && L.rueckstand != null).map(L => L.rueckstand); return v.length ? r2(median(v)) : null; };
  const kurz = p => ({ n: p.name, s: p.seed, c: p.nation });
  return {
    stand: new Date().toISOString(),
    fertig: /completed|official results/i.test(String(meldung || "")),
    laeufe: fertig.length,
    siegeBlau: fertig.filter(L => L.sieger === "blau").length,
    siegeRot: fertig.filter(L => L.sieger === "rot").length,
    besserGesetzt: fertig.filter(L => L.besserGesetztGewinnt).length,
    vorsprungBlau: vorsprung("blau"), vorsprungRot: vorsprung("rot"),
    wahl: kurswahl(fertig),
    proRunde,
    letzte: fertig.slice(-8).reverse().map(L => ({ r: L.runde, b: kurz(L.blau), o: kurz(L.rot), w: L.sieger, g: L.rueckstand })),
  };
}

module.exports = { kurswahl, finalsLive, qualiFeld, kursVergleich, verlauf, finalLaeufe, finalAuswertung, schlussraenge, analysiere, ols };
