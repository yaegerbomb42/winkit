import { isPass } from "@winkit/shared";
import { myPass, usePass, dropPass } from "./season";
import type { Career, Rewards } from "./rewards";

type Save = { name: string; career: Career; pass?: string };
const GUEST = "winkit.previousGuest", CAREER = "winkit.career";
async function request(path: string, data: object): Promise<Save | null> {
  const response = await fetch("/account/" + path, {
    method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(data),
    signal: AbortSignal.timeout(12000), redirect: "error", cache: "no-store", keepalive: path === "sync",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Save unavailable.");
  return result;
}

let owner = "", label: HTMLButtonElement | undefined;
let pending = 0;
async function sync(rewards: Rewards) {
  const pass = myPass(), nonce = ++pending;
  try {
    const saved = await request("sync", { pass, career: rewards.career });
    if (pass !== myPass() || nonce !== pending) return;
    owner = saved?.name ?? "";
    if (saved) {
      for (const k of Object.keys(saved.career) as (keyof Career)[]) rewards.career[k] = Math.max(rewards.career[k], saved.career[k]);
      localStorage.setItem(CAREER, JSON.stringify(rewards.career));
    }
    if (label) label.disabled = false;
    if (label) label.textContent = owner ? "Account · " + owner : "Log in / Sign up";
    return true;
  } catch { if (label && nonce === pending) { label.disabled = false; label.textContent = "Account · Retry sync"; }
    return false; }
}

export function accountButton(anchor: HTMLElement, rewards: Rewards, show: (n: HTMLElement) => void, back: () => void) {
  if (window.top !== window || !window.isSecureContext) return;
  if (!label) {
    window.addEventListener("winkit-bank", () => void sync(rewards));
    window.addEventListener("storage", e => { if (e.key === "winkit.pass" || e.key === null) location.reload(); });
  }
  const b = label = document.createElement("button");
  b.className = "btn"; b.textContent = "Log in / Sign up"; anchor.before(b);
  b.disabled = true; void sync(rewards);
  b.onclick = async () => {
    if (!await sync(rewards) || !b.isConnected) return;
    const n = document.createElement("div");
    n.className = "screen dimmed";
    n.innerHTML = `<div class="panel stack" style="max-width:440px">
      <div class="row"><h2>Account</h2><button class="btn fit back">Back</button></div>
      <p class="sub"></p>
      <form class="stack">
        <label>Username<input name="username" autocomplete="username" type="text" required pattern="[A-Za-z0-9_]{3,24}" maxlength="24" placeholder="3–24 letters, numbers or _"></label>
        <label>Password<input name="password" type="password" required minlength="12" maxlength="128" autocomplete="current-password" placeholder="At least 12 characters" style="width:100%;padding:10px 12px;background:#0005;border:1px solid var(--line);user-select:text"></label>
        <button class="btn go" type="submit"></button>
        <button class="btn switch" type="button"></button>
      </form>
      <button class="btn logout" hidden>Log out on this device</button><p class="error" role="alert"></p></div>`;
    const form = n.querySelector("form")!, submit = form.querySelector("button")!, toggle = n.querySelector<HTMLButtonElement>(".switch")!;
    const info = n.querySelector(".sub")!, error = n.querySelector(".error")!, logout = n.querySelector<HTMLButtonElement>(".logout")!;
    const close = n.querySelector<HTMLButtonElement>(".back")!;
    close.onclick = back;
    let signup = false;
    function draw() {
      form.style.display = owner ? "none" : "grid"; logout.hidden = !owner;
      info.textContent = owner ? "Signed in as " + owner + ". Season, skins and career sync across devices." :
        signup ? "Keep this guest’s progress. Save your password somewhere safe. There is no email reset." :
        "Restore your saved progress. Log out to return to this device’s guest.";
      submit.textContent = signup ? "Sign up" : "Log in";
      toggle.textContent = signup ? "Already registered? Log in" : "Create an account";
      form.querySelector<HTMLInputElement>("[name=password]")!.autocomplete = signup ? "new-password" : "current-password";
    }
    toggle.onclick = () => { signup = !signup; error.textContent = ""; draw(); };
    logout.onclick = () => {
      try {
        const guest = JSON.parse(localStorage.getItem(GUEST) || "null");
        if (guest && isPass(guest.pass)) { localStorage.setItem(CAREER, JSON.stringify(guest.career)); usePass(guest.pass); }
        else { localStorage.removeItem(CAREER); dropPass(); }
        localStorage.removeItem(GUEST); location.reload();
      } catch { error.textContent = "Allow browser storage to log out."; }
    };
    form.onsubmit = async e => {
      e.preventDefault(); const pass = myPass(), data = new FormData(form);
      submit.disabled = toggle.disabled = close.disabled = true;
      error.textContent = "";
      try {
        if (localStorage.getItem("winkit.pass") !== pass) throw new Error("Allow browser storage to save your login.");
        const saved = await request(signup ? "signup" : "login", {
          name: data.get("username"), password: data.get("password"), ...(signup && { pass, career: rewards.career }),
        });
        if (!saved || !isPass(saved.pass) || pass !== myPass()) throw new Error("Please reopen your account.");
        if (saved.pass !== pass && !owner) localStorage.setItem(GUEST, JSON.stringify({ pass, career: rewards.career }));
        localStorage.setItem(CAREER, JSON.stringify(saved.career)); usePass(saved.pass); location.reload();
      } catch (err) {
        error.textContent = err instanceof Error ? err.message : "Try again later.";
        submit.disabled = toggle.disabled = close.disabled = false;
      }
    };
    draw(); show(n);
  };
}
