# Winkit — one-command entrypoints (humans + agents). VPS ops live in ops/.
NODE ?= node
VPS := $(NODE) ops/scripts/vps.mjs

.PHONY: help doctor health status inventory backup shell deploy-winkit deploy-site logs restart winkit-local winkit-local-vm winkit-local-down check storage-scan repo proof proof-recover paired-proof stranger scorecard verify-live vps-audit release-proof rollback-release stranger-live demo funnel dead-buttons benchmark

help: ## list targets
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | sed 's/:.*## /\t/'

doctor: ## live health of all services (HTTPS + SSH + TLS + disk)
	$(VPS) doctor

health: ## HTTPS health endpoints only
	$(VPS) health

status: ## docker compose ls + ps on the VPS
	$(VPS) status

inventory: ## read-only VPS inventory probe
	$(VPS) inventory

backup: ## list weekly VPS backups
	$(VPS) backup

shell: ## ssh yaeger-vps (AGENT=1 for the agent user)
	$(VPS) shell $(if $(AGENT),--agent)

deploy-winkit: ## deploy winkit daemon (branch flow; MODE=repo for rsync path)
	$(VPS) deploy winkit $(if $(MODE),--mode $(MODE))

deploy-site: ## deploy static site to the VPS (served at winkit.live)
	$(VPS) deploy site --mode repo

winkit-local: ## start Winkit locally on host (daemon :7777 + web :3000, VM on demand), open browser
	node server/winkit/scripts/local-up.mjs $(EXTRA)

winkit-local-vm: ## like winkit-local + ensure Docker engine up first (bigger VM headroom recommended)
	node server/winkit/scripts/local-up.mjs --vm $(EXTRA)

winkit-local-down: ## stop the local Winkit stack (volumes kept)
	node server/winkit/scripts/local-up.mjs --down

logs: ## make logs S=winkit N=200
	$(VPS) logs $(S) $(N)

restart: ## make restart S=winkit
	$(VPS) restart $(S)

check: ## offline repo checks (bridge, env+secrets, storage scan)
	$(NODE) ops/scripts/repo.mjs check

oss-check: ## step 98 license policy + THIRD_PARTY_NOTICES freshness
	$(NODE) ops/scripts/oss-notices.mjs --check

storage-scan: ## scan server/ + assets/ for persistence touchpoints
	$(NODE) ops/scripts/audit-storage.mjs

repo: ## unified CLI: make repo CMD="check" (list|check|storage|doctor|...)
	$(NODE) ops/scripts/repo.mjs $(CMD)

proof: ## live end-to-end proof (ARGS="--target vps" or "--target local --computer")
	$(NODE) ops/scripts/proof.mjs run $(ARGS)

proof-recover: ## reconcile interrupted runs (ARGS="--input runs.json" or "--target vps")
	$(NODE) ops/scripts/proof.mjs recover $(ARGS)

paired-proof: ## one-command paired VM/companion proof (detect daemon/companion/Ollama/Claude, start container, screen+action verify)
	$(NODE) ops/scripts/paired-proof.mjs $(ARGS)

stranger: ## headless stranger test + honest scorecard (wiring vs live)
	$(NODE) ops/scripts/stranger-score.mjs $(ARGS)

scorecard: ## weekly strategist scorecard (ARGS="--input metrics.json")
	$(NODE) ops/scripts/weekly-scorecard.mjs $(ARGS)

benchmark: ## token-efficiency benchmark (famous-job scorecard; ARGS="--input runs.json --target-success 0.8")
	$(NODE) evals/telemetry/run.mjs $(ARGS)

vps-audit: ## read-only Winkit-only VPS audit, report-first (ops/DEPLOY-AUTOMATION.md)
	$(VPS) audit $(ARGS)

verify-live: ## verify live commit=main, root VM markers, llms/og, mission, VM/Claude (no deploy; ops/REDEPLOY.md)
	$(VPS) verify $(ARGS)

release-proof: ## deploy site+daemon from main and verify it (operator approval required)
	$(VPS) release $(ARGS)

rollback-release: ## restore the previous recorded release (ARGS="--dry-run" to preview)
	$(VPS) rollback $(ARGS)

stranger-live: ## fresh-browser stranger walk (visit only unless ARGS="--submit")
	$(NODE) ops/scripts/stranger-live.mjs $(ARGS)

demo: ## record the demo (ARGS="--video demo.webm" or "--shots DIR")
	$(NODE) ops/scripts/demo-record.mjs $(ARGS)

funnel: ## read funnel visit/connect/first/second (ARGS="--file FILE" or "--url URL --token T")
	$(NODE) ops/scripts/funnel.mjs $(ARGS)

dead-buttons: ## sweep index.html for interactive elements with no handler
	$(NODE) ops/scripts/dead-buttons.mjs --file index.html $(ARGS)
