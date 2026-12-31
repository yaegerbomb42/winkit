import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { profiles } from "../../server/src/season/routes";
import { openStore } from "../../server/src/season/store";

it("signs up and restores a profile through the menu endpoints", async () => {
  const dir = mkdtempSync(join(tmpdir(), "winkit-http-")), store = openStore(dir);
  const app = express(); app.use(profiles(store));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((ok, fail) => { server.once("listening", ok); server.once("error", fail); });
    const port = (server.address() as { port: number }).port;
    const post = (path: string, data: object) => fetch("http://127.0.0.1:" + port + "/account/" + path, { method: "POST", body: JSON.stringify(data) });
    const pass = "f".repeat(32), creds = { name: "Test_Pilot", password: "a very long example" };
    expect((await post("signup", { ...creds, pass, password: "short" })).status).toBe(400);
    expect((await post("signup", { ...creds, pass, career: { xp: 1300 } })).status).toBe(200);
    expect((await post("login", { ...creds, password: "wrong password" })).status).toBe(401);
    const r = await post("login", { ...creds, name: "test_pilot" });
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toMatchObject({ pass, career: { xp: 1300 } });
    expect(await (await post("sync", { pass, career: { xp: 1550 } })).json()).toMatchObject({ career: { xp: 1550 } });
  } finally { server.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});
