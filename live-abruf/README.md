# SBA Live-Abruf – FIS-Daten → App

Stand: 25.10.2026. Zwei Hintergrund-Dienste auf Netlify (Site `sba-live-abruf`),
die an Weltcup-Renntagen die Quali-Zeiten von der FIS holen und in die
Firebase der SBA Laufkalkulation schreiben. Ausserhalb der Renntage beenden
sie sich sofort. **Status: scharf** (seit 25.10.2026, `DRY_RUN` entfernt).

| Dienst | Takt | Quelle | Rolle |
|---|---|---|---|
| `poller` | 1 Min. | FIS-Live-Datenfeed | Hauptquelle, live während der Läufe |
| `pdf-poller` | 5 Min. | Offizielle FIS-PDFs (Startlisten, Resultate) | Kursliste für den Abgleich + Ersatzweg, Zeiten kurz nach Laufende |
| `testlog` | auf Abruf | – | Journal lesen (ohne Netlify-Login) |
| `stats` | auf Abruf | App (Coach-Geräte) | Nutzungsstatistik: nimmt anonyme Nutzungsdaten an, liefert sie nur ans Command Center |

## Ablauf am Renntag (vollautomatisch)

1. **Kalender** (`lib/kalender.js`): ein Eintrag pro Quali-Tag mit den
   FIS-Codex-Nummern der Quali-Rennen (Frauen/Männer). Mehrtägige Weltcups
   (Mylin, Bansko, Krynica) = ein Eintrag pro Tag = ein App-Event
   (`auto-<datum>`). Fehlt ein Codex, wird er auf der FIS-Event-Seite gesucht.
2. **Live-Abruf** (`functions/poller.js`): Die Seite
   `live.fis-ski.com/lv-sb<codex>.htm` ist nur eine Hülle; die Daten kommen
   aus `<server>/sb<codex>/main.xml` (Serverliste
   `live.fis-ski.com/general/serverListFull.xml`), PHP-serialisiert. Der
   Decoder ist tolerant gegenüber gemischter Kodierung und falschen
   Längenangaben (Sölden 24.10.2026). Gesamtzeiten im 2. Lauf (mit oder ohne
   «:c»-Markierung) werden in Laufzeiten umgerechnet. Kursfarbe: Startlisten-
   Feld Index 4 («blue»/«red», laut FIS-Live-App, Disziplin «PAQ»).
3. **PDF-Abruf** (`functions/pdf-poller.js`, `lib/fis-pdf.js`): Event-Seite →
   Quali-Rennen (raceid) → Resultat-Seite → PDFs nach Beschriftung
   («Start List - Qualification Run 1» …). Text wird zeilenweise nach
   Position gelesen (eigene `pagerender`). Startlisten und Resultate Lauf 1
   zweispaltig (links Blau, rechts Rot), Resultate Lauf 2 = Gesamttabelle.
   Legt die offizielle Kurszuteilung als `startliste-<codex>` im Journal ab.
4. **Kurs-Abgleich**: Der Live-Abruf schreibt pro Rennen und Lauf nur, wenn
   ≥ 3 Startnummern mit der offiziellen Startliste verglichen werden konnten
   und keine abweicht. Sonst: «wartet auf Startliste» bzw. «GESPERRT» (Log).
   Für Q2 gilt, solange die Startliste Q2 fehlt, der Gegenkurs der Startliste
   Q1 (alle wechseln im 2. Lauf den Kurs) – keine Wartezeit.
   Notfall-Schalter: `KURS_ABGLEICH=0`.
5. **Schreiben**: nur ins eigene Auto-Event (`auto: true`, manuell angelegte
   Events nie), nie mit «leer» überschreiben, nur bei neuen Zeiten. Pro Kurs
   und Geschlecht die besten 8 Zeiten (die App rechnet Frauen Top 5, Männer Top 8).

## Verifiziert

- Live-Feed: Generalprobe Sölden 24./25.10.2026 (Ski Alpin, Damen/Herren-RS),
  Zeiten beider Läufe auf die Hundertstel identisch mit FIS-Resultaten.
- PDFs: Cortina 13.12.2025 auf Netlify gelesen – Frauen Q1 49 / Q2 32,
  Männer Q1 60 / Q2 30, alle mit Kurs, Q1+Q2 = Total.
- Login mit `CC_PASSWORD`: OK (25.10.2026).
- **Noch offen bis Snow Ruyi (28.11.):** Adressmuster `lv-sb<codex>` und
  Kursfeld im Snowboard-Feed (aus dem Code der FIS-App abgeleitet, durch den
  Kurs-Abgleich abgesichert).

## Journal (ohne Netlify-Login)

`https://sba-live-abruf.netlify.app/.netlify/functions/testlog`

| Parameter | Inhalt |
|---|---|
| – | Version, Status pro Feed, letzte 300 Meldungen (inkl. «Kurs-Abgleich: …»), Login-Check, PDF-Test |
| `?raw=sb6004-max` / `?raw=sb6004-letzter` | Roh-Feed eines Rennens (meiste Zeiten / letzter Stand) |
| `?pdf=2026-11-28` | Letzter Stand des PDF-Abrufs an diesem Renntag |
| `?selbsttest=1` | Prüft den Speicher |

## Nutzungsstatistik (seit 17.11.2026)

- Die App (`index.html`, Abschnitt «Nutzungsstatistik») erfasst nur auf
  Geräten mit Coach-Anmeldung: Aufrufe, Sichtzeit pro Ansicht
  (Frauen/Männer/Übersicht) und pro Karte (Q1, Q2, Paarvergleich, Übersicht,
  alle 5 s gemessen), Klicks, technische Fehler. Anonyme Geräte-ID im
  Browser, keine Namen, keine IP. Versand alle 2 Min. und beim Verlassen.
- Nie gezählt: Geräte, auf denen je das Command Center angemeldet war, und
  Geräte, die einmal `…/sba-laufkalkulation/?nocount` geöffnet haben.
- Ablage: Netlify Blobs, Store `nutzung`. Abruf (`GET ?von=&bis=`) nur mit
  Firebase-Token des Command-Center-Kontos.
- Ansicht: in der App als Command Center → Menü → «Nutzungsstatistik»
  (Zeitraum wählen, «Als PDF» druckt den Bericht).

## Umgebungsvariablen (Netlify → Site configuration → Environment variables)

| Variable | Bedeutung |
|---|---|
| `CC_PASSWORD` | Passwort des Command-Center-Kontos (**geheim**, Pflicht) |
| `DRY_RUN=1` | **Not-Aus**: liest weiter, schreibt nichts. Danach «Trigger deploy»! |
| `KURS_ABGLEICH=0` | Kurs-Abgleich abschalten (nur im Notfall) |
| `LIVE_URL` | Live-Quelle(n) von Hand, kommagetrennt (nur Sonderfälle) |
| `FORCE=1` | Auch ausserhalb von Renntagen laufen (nur Tests) |

Geänderte Variablen gelten erst nach **Deploys → Trigger deploy → Deploy project**.

## Tests (lokal, ohne Netz)

```
node functions/poller.js --selftest        # Zuordnung, manuelle Events unangetastet
node functions/poller.js --selftest-feed   # Decoder mit echtem FIS-Feed (test/fixtures)
node functions/pdf-poller.js --selftest-pdf  # PDF-Parser mit echten Cortina-Zeilen
```

Generalproben lassen sich ohne Netlify-Einstellungen fahren: Kalendereintrag
mit `test: true` (Vorlagen als Kommentar in `poller.js` / `pdf-poller.js`) –
schreibt nie in die App, Ergebnis im Journal.

## Betrieb

- Kosten: praktisch keine (Netlify Free).
- Nächste Saison: `lib/kalender.js` neu befüllen (Codex der Quali-Rennen von
  den FIS-Event-Seiten) und `SEASONCODE`/`SEASON` anpassen; in der App
  `FIS_WC_2627` (index.html) nachführen und «Saisonkalender abgleichen».
- Not-Aus: `DRY_RUN=1` + Trigger deploy (oder Functions deaktivieren).

## Nachtrag 28.11.2026 (sba-v8, Ergänzung Michael/Claude)

- **Snow Ruyi 28.11.:** keine Zeiten in der App. Ursachen: Quali-Liveseiten heissen
  `lv-sbpq<codex>.htm` (nicht `lv-sb…`), und die FIS-Event-Seite hat jetzt einen
  Live-Link zwischen Codex und Disziplin. Beides korrigiert.
- **Lese-Tests (schreiben nichts):** `testlog?probe=6004` liest den Livefeed sofort
  (probiert sbpq/sbp/sb/sbq), `testlog?pdfprobe=62746&datum=2026-11-28` den PDF-Weg.
- **Team-Events** (`TEAMTAGE` in `lib/kalender.js`: Snow Ruyi 29.11., Bad Gastein 27.01.,
  WM Montafon 10.03., Winterberg 21.03.) werden vorerst nur **mitgeschnitten**
  (Journal, nie in die App). Nach dem Testlauf Snow Ruyi wird der Team-Modus eingebaut.

## Nachtrag 29.11.2026 (sba-v11, Ergänzung Michael/Claude)

- **Zweimal pro Minute:** Läuft ein Rennen (erste Zeiten da, nicht "completed"),
  liest der Live-Abruf nach 20 s ein zweites Mal. Abschaltbar mit `ZWEITER_DURCHGANG=0`.
  Grundlage: Team-Quali Snow Ruyi, neue Zeiten alle ~1.5 min, Wartezeit bisher 0–60 s.
- **Team-Modus:** Team-Quali als eigenes App-Event "<Ort> Team" (siehe `TEAMTAGE`).
  Geschlecht aus dem Resultat-PDF (Mann zuerst), Kurs aus dem Live-Feed (gleiche Zeit).
  Geschrieben wird erst, wenn ≥ 80 % zugeordnet und alle vier Gruppen gefüllt sind.
  Kontrolle: `testlog?team=2026-11-29`. Snow Ruyi 29.11. wird einmal nachgetragen.
- **Team-Quali live (01.12., sba-v13):** Die Team-Startliste (Vorabend) zeigt mit der
  Position der leeren Zeit-Linie, wer auf Blau und wer auf Rot fährt (Grafik, kein Text;
  gelesen aus den PDF-Zeichenbefehlen). Damit schreibt der Live-Abruf jede Team-Zeit sofort
  mit Name, Geschlecht und Kurs. Nur wenn jedes Team genau 1x Blau und 1x Rot hat
  (`kurseOk`), sonst wartet er auf das Resultat-PDF. Nach dem Resultat-PDF schreibt nur
  noch der PDF-Abruf (`teamFinal-<datum>`). Test: `node functions/pdf-poller.js --selftest-team`
  (echtes PDF Snow Ruyi in `test/fixtures/team-startliste-ruyi.pdf`).

## Nachtrag 04.12.2026 (sba-v14, Ergänzung Michael/Claude) – Datenstand & Vorbereitung

- **App, Command Center → «Datenstand»:** pro Wettkampf, was geladen ist (Q1/Q2, Frauen/Männer,
  Blau/Rot) und was fehlt; oben «Vorbereitung & Live» für die nächsten Renntage.
- **`functions/vorbereitung.js`** (alle 30 Min.): prüft Renntage von heute bis in 2 Tagen –
  Rennen im FIS-Kalender (Codex, Startzeit, Status), Live-Seite verlinkt (lv-sbpq…),
  Live-Feed liefert Daten, Startliste als PDF publiziert und gelesen (Blau/Rot pro Startnummer;
  Team: Kurs pro Person). Nur lesend gegenüber FIS. Ergebnis im Blob `vorbereitung`.
- **`functions/datenstand.js`** (GET, CORS für die App): Vorbereitung + Kurzstand des Live-Journals.
  `?pruefen=JJJJ-MM-TT` prüft einen Renntag sofort.
- **sba-v15:** Vorbereitung & Kontrolle auch auf der CC-Hauptseite (zum gewählten Event).
  Die Prüfung läuft von gestern (Nachkontrolle: Live-Zeiten empfangen, Live → App,
  Fehlermeldungen, Resultat-PDF) bis in 2 Tagen und bleibt die ganze Saison gespeichert.
  Feste Notizen zu Renntagen in `lib/vorbereitung.js` (`NOTIZEN`, z. B. Snow Ruyi).

## Nachtrag 19.12.2026 – Analysen über das ganze Feld (Ergänzung Michael/Claude)

- **`functions/analyse.js`** (stündlich): rechnet nach jedem Renntag aus den vollständigen
  FIS-Livefeeds (Quali `lv-sbpq<codex>`, Final `lv-sbp<codex+1>`) die Analysen aus
  `lib/analyse.js` und legt sie im Blob-Store `analyse` ab (Schlüssel = Datum).
- **`functions/analysen.js`** (GET, CORS für die App): liefert alle Analysen; `?neu=JJJJ-MM-TT`
  rechnet einen Renntag sofort neu.
- Inhalt: Kursvergleich ganzes Feld (laufbereinigter Paarvergleich, 95 %-Bereich, Ausreisser
  > 3 robuste SD und > 1 s ausgeschlossen), Veränderung während der Quali (Regression auf
  Startplatz, Zeit im anderen Lauf als Leistungsmass), Finals (Siege nach Kurs, Favoritensiege
  pro Runde), Quali-Platz → Schlussrang.
- App: Karte «Analyse ganzes Feld» beim Rennen (Coaches und CC), Menü «Saisonanalyse».
- Test: `node functions/analyse.js --selftest-analyse` (echte Feeds Snow Ruyi Frauen).
- **Finals live (`functions/finals.js`, jede Minute):** an Renntagen die Final-Feeds lesen
  (lv-sbp<Quali-Codex + 1>) und `ev.finals.<geschlecht>` im App-Event schreiben (nur diesen
  Teil, nur bei Änderungen, nur Auto-Events): Siege pro Kurs gesamt und pro Runde, typischer
  Vorsprung der Sieger (Median), Favoritensiege, letzte 8 Läufe. App: Karte «Finals live»
  (oben am Renntag, danach unten). Test: `node functions/finals.js --selftest-finals`.

### Kurswahl und fairer Kursvergleich (Ergänzung Michael/Claude, 19.12.2026)
- `lib/analyse.js`: Jeder K.-o.-Lauf bekommt `wahl` (Kurs der besser Gesetzten, die den Kurs wählt). `kurswahl()` zählt die Wahl pro Kurs und die Siege der Wählenden auf ihrem Kurs. Enthalten in `finalsLive` (Firebase `ev.finals`) und in `finalAuswertung` (`final.wahl`).
- App: Finals-Live-Karte und Analyse zeigen die Kurswahl. Wählen alle denselben Kurs, steht dort, dass Kurs- und Favoritenvorteil nicht trennbar sind. Saisonanalyse: Spalten «Wahl Gesetzte B/R» und «Wahl = schnellerer Kurs?» (nur bei gesichertem Quali-Unterschied).
- App: Karte «Fairer Kursvergleich» (laufbereinigter Paarvergleich ganzes Feld) erscheint nach Q2 über den Laufkarten. Unter jeder Laufkarte der Hinweis, dass pro Lauf verschiedene Fahrer:innen verglichen werden.
- Ältere Analysen bekommen `wahl` erst nach Neuberechnung (`analysen?neu=<datum>`).

### Tiefen-Regler Top 8 ↔ ganzes Feld (Ergänzung Michael/Claude, 19.12.2026, sba-v16)
- `poller.js` und `pdf-poller.js` schreiben zusätzlich zu den Top 8 (`run[g].blau/.rot`, unverändert) das ganze Feld nach `run[g].feld.blau/.rot`.
- App: Regler über den Laufkarten (Coach und CC-Analyse). Standard Top 8, wählbar von 3 bis zum ganzen Feld. Beim Wechsel des Rennens zurück auf Top 8. Die Eingabelisten im CC bleiben Top 8.
- Nur für Rennen ab diesem Deploy (ältere Events haben kein `feld`, dann ist der Regler ausgeblendet).
