# Repo meta — paste-ready (owner click, PAT cannot set these)

Verified 2026-12-23 14:31 CST (growth lane): About still says "Personal
landing page", homepage still points at `yaegerbomb42.github.io/winkit/`
(200, but not the product), topics are empty, 0 stars, 0 forks.
Live checks same minute: winkit.live 200, /og.png 200, /llms.txt 200,
api health ok at main 41dc49c4, vmAttach:false. The agent PAT gets `403 Resource not accessible by personal
access token` on topics/description — this is a 2-minute owner tap.

GitHub repo → About (gear icon, top right of repo home):

- Description: `Type what you want. Watch the robot work. Walk away. Come back. Done. Winkit is a 24/7 agent harness: free providers or your own compute, verified output or honest UNCERTAIN.`
- Website: `https://winkit.live`
- Topics (type each, press Enter): `ai-agent`, `local-llm`, `ollama`,
  `claude-code`, `computer-use`, `browser-use`, `agent-harness`,
  `local-first`
- Uncheck "Releases" / "Packages" if empty; check nothing else.

Settings → General → Social preview → Edit → upload `assets/og-card.png`
(1200×630, also served at https://winkit.live/og.png). Without this,
every shared link renders a blank card.

Why it matters: topics + description are how strangers find the repo in
GitHub search; the social preview is what every HN/Reddit/X share shows.
README first screen (done, lane/stranger-readme) does the rest.
