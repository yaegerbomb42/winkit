# Wonderments — one-command entrypoints (humans + agents). VPS ops live in ops/.
NODE ?= node
VPS := $(NODE) ops/scripts/vps.mjs
API_URL ?= http://127.0.0.1:3099

.PHONY: help doctor health check-api status inventory backup shell deploy-api deploy-winkit deploy-stickshot deploy-dweebs deploy-gamewithfam logs restart winkit-local winkit-local-vm winkit-local-down test-api check api-routes storage-scan wonderments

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

deploy-api: ## deploy yaeger-api from server/yaeger-api
	$(VPS) deploy yaeger-api

deploy-winkit: ## deploy winkit daemon (branch flow; MODE=repo for rsync path)
	$(VPS) deploy winkit $(if $(MODE),--mode $(MODE))

deploy-stickshot: ## deploy stickshot-mp
	$(VPS) deploy stickshot-mp

deploy-dweebs: ## deploy dweebs-server
	$(VPS) deploy dweebs-server

deploy-gamewithfam: ## deploy gamewithfam-server
	$(VPS) deploy gamewithfam-server

check-api: ## smoke-gate a running API (health, readiness, metrics, MP lobby, writes)
	node ops/scripts/check-api.mjs $(API_URL)

test-api: ## run yaeger-api tests (MP core: limits, reconnect, room GC, origin policy)
	cd server/yaeger-api && npm test

winkit-local: ## start Winkit locally on host (daemon :7777 + web :3000, VM on demand), open browser
	node server/winkit/scripts/local-up.mjs $(EXTRA)

winkit-local-vm: ## like winkit-local + ensure Docker engine up first (bigger VM headroom recommended)
	node server/winkit/scripts/local-up.mjs --vm $(EXTRA)

winkit-local-down: ## stop the local Winkit stack (volumes kept)
	node server/winkit/scripts/local-up.mjs --down

logs: ## make logs S=yaeger-api N=200
	$(VPS) logs $(S) $(N)

restart: ## make restart S=winkit
	$(VPS) restart $(S)

check: ## offline repo checks (bridge, env+secrets, API-route drift, storage scan)
	$(NODE) ops/scripts/wonderments.mjs check

api-routes: ## regenerate ops/api-routes.json + ops/API-ROUTES.md from server/yaeger-api/server.mjs
	$(NODE) ops/scripts/api-routes.mjs --write

storage-scan: ## scan server/ + assets/ for persistence touchpoints
	$(NODE) ops/scripts/audit-storage.mjs

wonderments: ## unified CLI: make wonderments CMD="api mp" (list|check|api|storage|doctor|...)
	$(NODE) ops/scripts/wonderments.mjs $(CMD)
