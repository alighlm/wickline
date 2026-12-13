VPS_HOST ?= ali@157.180.118.195
VPS_DIR ?= /home/ali/services/wickline

.PHONY: deploy-vps
deploy-vps:
	@test "$$(git branch --show-current)" = main || { echo 'Deploy from main only' >&2; exit 1; }
	@git diff --quiet && git diff --cached --quiet || { echo 'Commit tracked changes before deploying' >&2; exit 1; }
	@commit=$$(git rev-parse HEAD); \
	 git ls-files -z | rsync -a --from0 --files-from=- \
	   -e 'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes' \
	   ./ $(VPS_HOST):$(VPS_DIR)/ && \
	 ssh -o BatchMode=yes -o StrictHostKeyChecking=yes $(VPS_HOST) \
	   "$(VPS_DIR)/ops/vps/wickline/deploy-source.sh $$commit"
