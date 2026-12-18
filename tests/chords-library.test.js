const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

test("song library works without a password and persists individual saved copies", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "chord-library-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  let child;
  async function start() {
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(__dirname, ".."),
      env: { ...process.env, PORT: String(port),
        CHORDS_LIBRARY_DB: path.join(dir, "songs.sqlite") },
      stdio: ["ignore", "pipe", "pipe"]
    });
    await Promise.race([
      once(child.stdout, "data"),
      once(child, "exit").then(([code]) => { throw new Error(`Server exited: ${code}`); })
    ]);
  }
  async function stop() {
    if (child && child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
  t.after(stop);
  const request = (method, data) => fetch(`http://127.0.0.1:${port}/api/chords/songs`, {
    method, headers: { "Content-Type": "application/json" },
    ...(data ? { body: JSON.stringify(data) } : {})
  });
  const song = {
    name: "One (C)",
    data: { text: "One (C)\nHello", chords: { 8: "C" }, pauses: {}, extras: {},
      columns: 1, songLayouts: [{ title: "One (C)", occurrence: 0, columns: 1 }] }
  };
  await start();
  assert.equal((await request("GET")).status, 200);
  assert.equal((await request("POST", { name: "bad", data: {} })).status, 400);
  assert.equal((await request("POST", song)).status, 201);
  assert.equal((await request("POST", song)).status, 201);
  await stop();
  await start();
  const result = await (await request("GET")).json();
  assert.equal(result.songs.length, 2);
  assert.deepEqual(result.songs[0].data, song.data);
  assert.equal((await fs.stat(path.join(dir, "songs.sqlite"))).mode & 0o777, 0o600);
});
