.PHONY: setup dev dev-down status smoke-test check test build lint typecheck format php-lint
setup:
	npm install
	npm run setup:local
dev:
	docker compose up --build --wait --wait-timeout 180
dev-down:
	docker compose down
status:
	docker compose ps
smoke-test:
	bash scripts/smoke.sh
check:
	npm run check
	bash scripts/php-lint.sh
test:
	npm test
build:
	npm run build
lint:
	npm run lint
typecheck:
	npm run typecheck
format:
	npm run format
php-lint:
	bash scripts/php-lint.sh

.PHONY: db-setup db-migrate db-status db-down test-integration
db-setup:
	npm run db:setup
db-migrate:
	npm run db:migrate
db-status:
	npm run db:status
db-down:
	npm run db:down
test-integration:
	npm run test:integration
