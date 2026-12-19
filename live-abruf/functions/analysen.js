/**
 * Analysen für die App lesen (Ergänzung Michael/Claude, 19.12.2026)
 * GET /.netlify/functions/analysen                 -> alle Analysen der Saison
 * GET /.netlify/functions/analysen?neu=JJJJ-MM-TT  -> diesen Renntag sofort neu rechnen
 * Enthält nur öffentliche FIS-Daten (Zeiten, Ränge, Namen wie auf fis-ski.com).
 */
const { getStore, connectLambda } = require("@netlify/blobs");
const ORIGINS = ["https://swiss-ski-fs-speed.github.io"];

exports.handler = async (event) => {
  const origin = ((event && event.headers) || {}).origin || "";
  const erlaubt = ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "Access-Control-Allow-Origin": erlaubt ? origin : ORIGINS[0], "Access-Control-Allow-Methods": "GET, OPTIONS", "Vary": "Origin" };
  if (event && event.httpMethod === "OPTIONS") return { statusCode: 204, headers, body: "" };
  try {
    if (event && event.blobs) connectLambda(event);
    const q = (event && event.queryStringParameters) || {};
    const frisch = q.neu ? await require("./analyse.js")._lauf(event, String(q.neu).replace(/[^0-9-]/g, "")) : {};
    const store = getStore("analyse");
    const saison = {};
    for (const b of (await store.list()).blobs) saison[b.key] = await store.get(b.key, { type: "json" });
    Object.assign(saison, frisch);   // frisch Gerechnetes hat Vorrang (Blob-Lesen ist nicht sofort aktuell)
    return { statusCode: 200, headers, body: JSON.stringify({ saison }) };
  } catch (e) {
    return { statusCode: 500, headers, body: JSON.stringify({ fehler: String(e.message || e) }) };
  }
};
