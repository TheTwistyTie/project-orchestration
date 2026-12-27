const { parentPort, workerData, threadId } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const META = "/.well-known/t3/environment";
const INTERVAL = 15000,
  TIMEOUT = 4000,
  MISSES = 3;
const loopback = (port) => "http://127.0.0.1:" + port;

function registered(root) {
  const db = new DatabaseSync(path.join(root, "statev2.sqlite"), { readOnly: true, timeout: 1000 });
  try {
    return db
      .prepare("SELECT environment_id AS id,label,urls_json,expires_at FROM peer_environment_links")
      .all()
      .map((row) => {
        let urls = [];
        try {
          const v = JSON.parse(row.urls_json);
          if (Array.isArray(v)) urls = v.filter((u) => typeof u === "string");
        } catch {}
        return {
          id: row.id,
          label: row.label,
          urls,
          active: Date.parse(row.expires_at) > Date.now(),
        };
      });
  } finally {
    db.close();
  }
}

async function probe(origin, id) {
  try {
    const u = new URL(origin);
    if (
      !["http:", "https:"].includes(u.protocol) ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      u.pathname !== "/"
    )
      return false;
    const r = await fetch(u.origin + META, {
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT),
      headers: { connection: "close" },
    });
    if (r.status !== 200 || !r.body) {
      await r.body?.cancel();
      return false;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of r.body) {
      size += chunk.length;
      if (size > 65536) return false;
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString()).environmentId === id;
  } catch {
    return false;
  }
}

function advance(old, sample) {
  const misses = sample === "offline" ? (old?.misses || 0) + 1 : 0;
  const state = misses && misses < MISSES ? old?.state : sample;
  const event = state && state !== old?.state && (old?.state || state !== "online") ? state : null;
  return { state, misses, event };
}

function authorized(c, local, rows) {
  return (
    c &&
    c.local === local &&
    /^[a-zA-Z0-9_][\w.-]*@[a-zA-Z0-9][\w.-]*$/.test(c.host) &&
    [c.forward, c.reverse, c.service].every((p) => Number.isInteger(p) && p > 0 && p < 65536) &&
    rows.some((r) => r.id === c.peer && r.active && r.urls.includes(loopback(c.forward)))
  );
}

// One SSH session carries both forwards. Its stdin is a lifetime lease and a request
// channel for checking the reverse endpoint from the far side of the same session.
class Bridge {
  constructor(config, launch = spawn) {
    this.c = config;
    this.launch = launch;
    this.next = 0;
    this.failures = 0;
  }
  close() {
    const child = this.child;
    if (!child) return;
    this.child = null;
    child.stdin.end();
    child.kill();
  }
  start(now) {
    const c = this.c;
    const curl = (p) => 'curl --noproxy "*" -fsS --max-time 4 ' + loopback(p) + META;
    const command =
      "while read -r request; do " +
      curl(c.service) +
      '; printf "\\n---\\n"; ' +
      curl(c.reverse) +
      '; printf "\\nEND\\n"; done';
    const child = this.launch(
      path.join(
        process.env.WINDIR || process.env.windir || process.env.SystemRoot,
        "System32",
        "OpenSSH",
        "ssh.exe",
      ),
      [
        "-T",
        "-oStrictHostKeyChecking=yes",
        "-oBatchMode=yes",
        "-oConnectTimeout=10",
        "-oExitOnForwardFailure=yes",
        "-oServerAliveInterval=15",
        "-oServerAliveCountMax=2",
        "-L",
        "127.0.0.1:" + c.forward + ":127.0.0.1:" + c.service,
        "-R",
        "127.0.0.1:" + c.reverse + ":127.0.0.1:" + c.service,
        c.host,
        command,
      ],
      { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
    );
    this.child = child;
    this.next = now + INTERVAL;
    this.failures = 0;
    this.reply = null;
    this.sent = 0;
    const ended = () => {
      if (this.child === child) this.child = null;
    };
    child.on("error", ended);
    child.on("exit", ended);
    child.stdin.on("error", () => {
      if (this.child === child) this.close();
    });
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (data) => {
      if (child !== this.child) return;
      buffer += data;
      if (buffer.length > 140000) {
        this.close();
        return;
      }
      if (!buffer.endsWith("\nEND\n")) return;
      const [far, back] = buffer.slice(0, -5).split("\n---\n");
      const identity = (s) => {
        try {
          return JSON.parse(s).environmentId;
        } catch {
          return null;
        }
      };
      this.reply = { far: identity(far) === c.peer, back: identity(back) === c.local };
      buffer = "";
    });
  }
  tick(enabled, forward, local, now) {
    if (!enabled) {
      this.close();
      return;
    }
    if (!this.child) {
      if (now >= this.next) this.start(now);
      return;
    }
    if (this.sent && !this.reply && now - this.sent < 25000) return;
    if (this.sent) {
      const stale = !this.reply || (this.reply.far && !forward) || (local && !this.reply.back);
      this.failures = stale ? this.failures + 1 : 0;
      if (this.failures >= 2) {
        this.close();
        this.start(now);
        return;
      }
    }
    this.reply = null;
    this.sent = now;
    this.child.stdin.write("check\n");
  }
}

function run({ root, config }) {
  const states = new Map();
  const bridge = config ? new Bridge(config) : null;
  let stopped = false,
    busy = false;
  async function tick() {
    if (stopped || busy) return;
    busy = true;
    try {
      const rows = registered(root);
      const local = fs.readFileSync(path.join(root, "environment-id"), "utf8").trim();
      const enabled = authorized(config, local, rows);
      if (!enabled) bridge?.close();
      const pending = rows.map(async (row) =>
        row.active ? Promise.all(row.urls.map((url) => probe(url, row.id))) : [],
      );
      const localReady = enabled && (await probe(loopback(config.service), local));
      const results = await Promise.all(pending);
      if (stopped) return;
      if (enabled) {
        const i = rows.findIndex((row) => row.id === config.peer);
        bridge.tick(
          authorized(config, local, registered(root)),
          results[i][rows[i].urls.indexOf(loopback(config.forward))],
          localReady,
          Date.now(),
        );
      }
      for (const id of states.keys()) if (!rows.some((row) => row.id === id)) states.delete(id);
      rows.forEach((row, i) => {
        const sample = !row.active ? "expired" : results[i].some(Boolean) ? "online" : "offline";
        const next = advance(states.get(row.id), sample);
        states.set(row.id, { state: next.state, misses: next.misses });
        if (next.event) parentPort.postMessage({ label: row.label, event: next.event });
      });
      const file = path.join(root, "connection-health.json");
      fs.writeFileSync(
        file + ".tmp",
        JSON.stringify({
          pid: process.pid,
          threadId,
          checked: Date.now(),
          ssh: bridge?.child?.pid,
          peers: Object.fromEntries(states),
        }),
      );
      fs.renameSync(file + ".tmp", file);
    } catch (e) {
      parentPort.postMessage({ error: e.code || "unavailable" });
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(tick, INTERVAL);
  parentPort.on("message", (msg) => {
    if (msg === "stop") {
      stopped = true;
      clearInterval(timer);
      bridge?.close();
      parentPort.close();
    }
    if (msg === "resume") void tick();
  });
  process.on("exit", () => bridge?.close());
  void tick();
}
module.exports = { probe, advance, authorized, Bridge, registered };
if (parentPort && workerData?.root) run(workerData);
