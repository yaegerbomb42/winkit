import net from "node:net";

// Ask the kernel for an unused port instead of guessing a range that may
// collide with ephemeral client sockets during parallel test runs.
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Test servers must never outlive a test run: an orphan holding the step's
// stdout pipe keeps CI (and `node --test`) waiting forever.
export async function stopChild(child, { timeoutMs = 3000 } = {}) {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try { child.kill("SIGTERM"); } catch {}
  const timedOut = await Promise.race([
    exited.then(() => false),
    delay(timeoutMs).then(() => true),
  ]);
  if (timedOut) {
    try { child.kill("SIGKILL"); } catch {}
    await Promise.race([exited, delay(1000)]);
  }
  child.stdout?.destroy?.();
  child.stderr?.destroy?.();
  child.unref?.();
}
