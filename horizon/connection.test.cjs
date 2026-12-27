const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { advance, authorized, probe, Bridge } = require("./connection-worker.cjs");
const c = {
  host: "user@host",
  peer: "mac",
  local: "pc",
  service: 20000,
  forward: 20001,
  reverse: 20002,
};
test("one alert per outage and recovery, no startup success", () => {
  let s;
  const events =
    "online offline online offline offline offline offline online online expired expired"
      .split(" ")
      .map((x) => (s = advance(s, x)).event)
      .filter(Boolean);
  assert.deepEqual(events, ["offline", "online", "expired"]);
});
test("only the matching registered origin authorizes the bridge", () => {
  const r = { id: "mac", active: true, urls: ["http://127.0.0.1:20001"] };
  assert.ok(authorized(c, "pc", [r]));
  for (const delta of [{ id: "other" }, { active: false }, { urls: [] }]) {
    assert.ok(!authorized(c, "pc", [{ ...r, ...delta }]));
  }
  assert.ok(!authorized(c, "other", [r]));
});
test("identity check refuses redirects and wrong endpoints", async () => {
  const server = require("node:http").createServer((req, res) => {
    res.writeHead(server.status, { Location: "/redirect" });
    res.end(JSON.stringify({ environmentId: "mac" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = "http://127.0.0.1:" + server.address().port;
    server.status = 200;
    assert.ok(await probe(url, "mac"));
    assert.ok(!(await probe(url, "other")));
    server.status = 302;
    assert.ok(!(await probe(url, "mac")));
  } finally {
    server.close();
  }
});
test("isolated retry, reverse tunnel repair, unlink and shutdown", () => {
  process.env.WINDIR ||= "C:/Windows";
  let count = 0;
  const b = new Bridge(c, () => {
    count++;
    return Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      kill() {
        this.killed = true;
      },
    });
  });
  b.tick(true, false, true, 1);
  const original = b.child;
  b.tick(true, true, true, 15001);
  for (const now of [30001, 45001]) {
    original.stdout.write('{"environmentId":"mac"}\n---\n\nEND\n');
    b.tick(true, true, true, now);
  }
  assert.equal(count, 2);
  assert.ok(original.killed);
  const replacement = b.child;
  original.emit("exit");
  assert.equal(b.child, replacement);
  b.tick(false, false, true, 60001);
  assert.ok(replacement.killed);
  assert.equal(b.child, null);
});
