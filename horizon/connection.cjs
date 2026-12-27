const { Worker } = require("node:worker_threads");
const { app, Notification, powerMonitor } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

exports.start = function (root) {
  let worker,
    stopping = false,
    retry;
  function launch() {
    if (stopping) return;
    let config;
    if (process.platform === "win32") {
      try {
        config = JSON.parse(
          fs.readFileSync(path.join(root, "managed-tunnel.json"), "utf8").replace(/^\uFEFF/, ""),
        );
      } catch (e) {
        if (e.code !== "ENOENT") console.warn("Horizon bridge configuration unavailable");
      }
    }
    worker = new Worker(path.join(__dirname, "connection-worker.cjs"), {
      workerData: { root, config },
    });
    worker.on("message", ({ event, label, error }) => {
      if (stopping) return;
      if (error) {
        console.warn("Horizon link check:", error);
        return;
      }
      const suffix = {
        online: " reconnected.",
        offline: " is unreachable. Retrying automatically.",
        expired: " needs a new link. Open Sharing & access.",
      }[event];
      if (suffix && Notification.isSupported()) {
        try {
          new Notification({ title: "Horizon Studio", body: label + suffix }).show();
        } catch {
          console.warn("Connection notification unavailable");
        }
      }
    });
    worker.on("error", (e) => console.warn("Connection worker failed", e.code));
    worker.once("exit", () => {
      worker = null;
      if (!stopping) retry = setTimeout(launch, 5000);
    });
    worker.unref();
  }
  const resume = () => worker?.postMessage("resume");
  app.once("will-quit", () => {
    stopping = true;
    clearTimeout(retry);
    powerMonitor.off("resume", resume);
    worker?.postMessage("stop");
  });
  powerMonitor.on("resume", resume);
  launch();
};
