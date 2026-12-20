# Domain and repo (2026-12-19)
- Domain: winkit.live (Spaceship, $2.27). DNS: A @/www/api -> 147.224.158.118 (owner sets).
- Hosting: all-VPS (Oracle): apex/www static site, api.winkit.live daemon, NPM new hosts + Let's Encrypt; never touch sslip 55.conf. sslip health URL remains fallback until api TLS verified.
- Repo rename yaegerbomb42/yaegerbomb42.github.io -> yaegerbomb42/winkit: owner approved now, API rename returned 403 (fine-grained PAT lacks Administration write). Owner click: GitHub repo Settings > General > Repository name = winkit > Rename. GitHub redirects old git/web URLs; github.io user site stops. Then update clones: git remote set-url origin https://github.com/yaegerbomb42/winkit.git
