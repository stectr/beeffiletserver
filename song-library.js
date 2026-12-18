const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");

function createSongLibrary({ filename }) {
  let db;

  function database() {
    if (!db) {
      const fd = fs.openSync(filename, "a", 0o600);
      fs.closeSync(fd);
      db = new DatabaseSync(filename);
      db.exec(`CREATE TABLE IF NOT EXISTS songs (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        data TEXT NOT NULL,
        saved_at TEXT NOT NULL
      )`);
    }
    return db;
  }

  return async function handleSongs(req, res, sendJson, readJsonBody) {
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return sendJson(res, 405, { error: "Method not allowed" });
    }
    const store = database();
    if (req.method === "GET") {
      const songs = store.prepare("SELECT id, name, data, saved_at AS savedAt FROM songs ORDER BY id DESC").all()
        .map((song) => ({ ...song, data: JSON.parse(song.data) }));
      return sendJson(res, 200, { songs });
    }
    const body = await readJsonBody(req, 1_000_000);
    const data = body?.data;
    const isMap = (map, valid) => map && typeof map === "object" && !Array.isArray(map) &&
      Object.entries(map).every(([position, value]) => /^\d+$/.test(position) &&
        Number.isSafeInteger(Number(position)) && Number(position) <= data.text.length && valid(value));
    if (!body || typeof body.name !== "string" || !body.name.trim() || body.name.length > 200 ||
        !data || typeof data.text !== "string" || !data.text.trim() ||
        !isMap(data.chords, (value) => typeof value === "string") ||
        !isMap(data.pauses, (values) => Array.isArray(values) && values.every((value) => typeof value === "string" && value)) ||
        !isMap(data.extras, (values) => Array.isArray(values) && values.every((value) => typeof value === "string" && value.length <= 40)) ||
        (data.columns !== 1 && data.columns !== 2) ||
        !Array.isArray(data.songLayouts) || data.songLayouts.length !== 1 ||
        typeof data.songLayouts[0]?.title !== "string" || data.songLayouts[0].occurrence !== 0 ||
        (data.songLayouts[0].columns !== 1 && data.songLayouts[0].columns !== 2)) {
      return sendJson(res, 400, { error: "Invalid song data." });
    }
    const savedAt = new Date().toISOString();
    const result = store.prepare("INSERT INTO songs (name, data, saved_at) VALUES (?, ?, ?)")
      .run(body.name.trim(), JSON.stringify(data), savedAt);
    return sendJson(res, 201, { id: Number(result.lastInsertRowid), savedAt });
  };
}

module.exports = { createSongLibrary };
