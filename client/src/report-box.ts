import { REPORT_LIMITS } from "@winkit/shared";
import { sendReport } from "./reports";

/** Survives the panel, which closes by itself when a match starts. */
let draft = "";

/** The panel in which a player describes what went wrong. */
export function openReport(name: string, about: string, back: () => void): HTMLElement {
  const t = document.createElement("template"), max = REPORT_LIMITS.text;
  t.innerHTML = `<div class="screen dimmed"><form class="panel report"><h2>Report a bug</h2><p class="sub">What happened, and what were you doing? Your name, browser and match state are sent along. Leave out anything private.</p>
    <textarea maxlength="${max}" aria-label="What went wrong" placeholder="The bow would not reload after I left the car"></textarea><p class="count"></p><p class="error" role="alert"></p>
    <div class="row"><button class="btn go send">Send</button><button type="button" class="btn back">Back</button></div></form></div>`;
  const n = t.content.firstElementChild as HTMLElement, find = <T extends HTMLElement>(q: string) => n.querySelector<T>(q)!;
  const area = find<HTMLTextAreaElement>("textarea"), go = find<HTMLButtonElement>(".send"), said = find(".error");
  const count = () => { draft = area.value; find(".count").textContent = `${draft.length} / ${max}`; go.disabled = !draft.trim(); };
  area.value = draft; area.oninput = count; count(); find(".back").onclick = back;
  find<HTMLFormElement>("form").onsubmit = async (e) => {
    e.preventDefault(); go.disabled = true; said.textContent = "Sending…";
    const problem = await sendReport(draft, name, about); if (problem) { said.textContent = problem; go.disabled = false; return; }
    draft = ""; find("h2").textContent = "Thank you"; find(".sub").textContent = "Your report has been sent."; for (const x of [area, find(".count"), said, go]) x.remove(); find(".back").focus();
  };
  return n;
}
