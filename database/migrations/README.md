# Migrations

`001_initial.sql` is the executable v0.3 baseline. The runner bootstraps `schema_migrations`, holds
an advisory lock on its DDL connection, records start/completion and checksums, and verifies the
schema. SQL statements are separated by a line containing `-- rep:statement`; do not run the file
manually. Never change a completed migration. Add a new numbered migration and extend the runner's
manifest/verification explicitly when schema evolution is needed. See [database design](../../docs/database.md)
and [Phase 2](../../docs/implementation/phase-02.md).
