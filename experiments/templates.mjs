// First-task templates a stranger can run immediately: complete prompts,
// no [bracket] blanks, no signup. Distinct from the longer fill-in templates
// already on the landing.

export const FIRST_TASK_TEMPLATES = [
  {
    id: "hello-brief",
    title: "5-bullet local LLM brief",
    preset: "10m",
    prompt:
      "Write a 5-bullet brief on what a local LLM can do on a typical laptop today. Lead with the short answer, keep each bullet concrete, and say plainly what you could not verify.",
  },
  {
    id: "landing-outline",
    title: "One-page landing outline",
    preset: "10m",
    prompt:
      "Draft a one-page landing outline for a small local-first tool: headline, three sections, and a single call to action. No signup wall. Plain language.",
  },
  {
    id: "pr-checklist",
    title: "PR review checklist",
    preset: "10m",
    prompt:
      "List 8 concrete checks for reviewing a pull request, then apply them to a tiny invented diff. Mark each check pass, fail, or unknown. Do not claim a test ran unless you actually ran it.",
  },
];

function hasBracketBlank(text) {
  const open = text.indexOf("[");
  if (open < 0) return false;
  return text.indexOf("]", open + 1) > open + 1;
}

export function isRunnablePrompt(prompt) {
  const text = String(prompt || "").trim();
  return text.length >= 24 && !hasBracketBlank(text);
}

export function firstTaskById(id) {
  return FIRST_TASK_TEMPLATES.find((t) => t.id === id) || null;
}
