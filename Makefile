# Wonderments — one-command entrypoints (humans + agents). VPS ops live in ops/.
NODE ?= node
VPS := $(NODE) ops/scripts/vps.mjs

.PHONY: help doctor health status inventory backup shell deploy-api deploy-winkit deploy-stickshot deploy-dweebs deploy-gamewithfam logs restart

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

logs: ## make logs S=yaeger-api N=200
	$(VPS) logs $(S) $(N)

restart: ## make restart S=winkit
	$(VPS) restart $(S)
