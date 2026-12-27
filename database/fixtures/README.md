# Fixtures

Synthetic fixtures are generated in `tests/integration/database.integration.mjs`. Cases use
rollback or targeted cleanup in the isolated lab. No production seeding, real credentials, user
records, or legacy imports belong here. A real owner seed procedure is deferred to the CLI/domain
implementation and migration preparation phases.
