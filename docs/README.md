# Roma Et Plus — design review

**Revision:** 0.3 · Final review amendments · Design baseline for implementation

This directory is the reviewed design baseline for replacing the existing Roma Et Plus (REP) application. It is intended to be committed under `docs/` in the new `roma-et-plus` repository. No code, production credentials, live infrastructure changes, or executable migrations are included. The portfolio website and shared infrastructure remain separate repositories; this set describes their interfaces with REP, not their private configuration.

## Reading order

| Document | Purpose |
|---|---|
| [Requirements](requirements.md) | Scope, user-visible behavior, invariants, acceptance |
| [Architecture](architecture.md) | Processes, state ownership, communication and failure modes |
| [Database](database.md) | Logical schema, constraints, locking, transactions |
| [API](api.md) | HTTP contracts and authorization |
| [Security](security.md) | Trust boundaries, identity, passwords, tokens, IP handling |
| [Synchronization](synchronization.md) | Durable work, retries, resource lifecycle, reconciliation |
| [Infrastructure](infrastructure.md) | K3s, storage, network, DNS, TLS and firewall |
| [Repository](repository.md) | Layout, packages, dependencies, engineering conventions |
| [Operations](operations.md) | CLI, logging, health, automation and runbooks |
| [Testing](testing.md) | Tests, fixtures, failure injection and release gates |
| [Migration](migration.md) | Proposed ordered implementation, cutover and rollback |
| [Review and references](review.md) | Decision register, unresolved validations, source references |

## Status conventions

- **Required:** agreed project or behavior requirement. Changing it needs owner review.
- **Design:** recommended implementation in this revision, subject to review.
- **Gate:** assumption or integration property to verify before its dependent production step. Failure requires revising the design, not ignoring the test.
- **Deferred:** deliberately outside the initial release.

Unmarked implementation details are design proposals, not claims that the implementation already exists. The documents form a single specification; cross-references avoid duplicated rules. Requirements take precedence over implementation preferences. Record changes in short ADRs when they alter a significant decision.

## Engineering principles

Single authoritative owner for each kind of state; correctness under partial failure; shared domain logic; least privilege; fail-safe behavior; repeatable operations; reproducibility; observability; testability; minimal complexity; documentation alongside implementation; extensibility without speculation. Prefer controlled operational sequencing over distributed coordination when exclusive control can be verified; runtime concurrency and ambiguous remote outcomes still require explicit handling.

## Review workflow

Review the behavior in `requirements.md`, the resource ownership and failure model in `architecture.md` and `synchronization.md`, and the safety gates in `infrastructure.md` first. Use `review.md` as the decision checklist. Phase 1 foundation passed local and CI checks (owner reported). Revision 0.3 incorporates both independent reviews and the owner’s decisions. Phase 1A schema-affecting feasibility is complete (owner-reported experiments and reviewed evidence; see [results](implementation/phase-01a-results.md)). Next: Phase 2 database implementation. Real production acceptance gates remain. No further broad review required. No production work is authorized by this baseline.

## Revision 0.2 changes

Adds website login metadata, conditional vanilla Minecraft login collection with no automatic IP-history retention limit, CLI help, a fresh password pepper, end-to-end trace correlation, unversioned internal routes with contract headers, fast firewall queue processing and bounded confirmation, and controlled Minecraft upgrades. See [review register](review.md) for decisions and gates. The original scope and production safety gates remain in force.

## Revision 0.3 changes

See [review disposition](review.md) for the final review decisions, [migration](migration.md) for the new phase order, and [Phase 1A](implementation/phase-01a.md) for experiments. No production changes are implied. The [Phase 1A closeout](implementation/phase-01a-results.md) records the experimentally narrowed contracts incorporated into this baseline.
