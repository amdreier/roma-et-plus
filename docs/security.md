# Security design

[Design index](README.md) · [API](api.md) · [Infrastructure](infrastructure.md)

## 1. Threat model

Public internet clients may spoof forwarding headers, submit arbitrary inputs, brute-force or spam accounts, steal leaked reset URLs, exploit CSRF/XSS, and probe game/management ports. Website users may attempt cross-user mutations or identity theft. External integrations can fail or return ambiguous results. A compromised process may misuse its own credentials. The owner, physical hosts, router administration and Kubernetes administrator are trusted; the design does not promise resistance to full host or cluster compromise. IP filtering reduces unauthenticated game-port exposure, but open registration means a determined scanner can obtain an authorization lease; it is not proof of player identity or a DDoS defense.

| Boundary | Controls |
|---|---|
| Internet → website | TLS, ingress source validation, request limits, no public DB/backend, CSRF, output escaping |
| Browser → identity | Strong hash, opaque cookie, short-lived challenges, one-use tokens, auth-version revocation |
| Frontend/bot/collector → backend | Distinct random service credentials, route scopes, NetworkPolicy, no UID trust from browser |
| Worker → external systems | Least privilege, resource ownership checks, bounded calls, authenticated agent snapshots |
| Host network | Static deny guard, dedicated timed set, private RCON/API, preserve SSH and recovery paths |
| Operator → production | Restricted kubeconfig, SSH keys, explicit admin CLI commands, audit logs, no public admin API |

## 2. Passwords and authentication

No legacy hash or pepper compatibility. A fresh mandatory 32-byte random pepper is provisioned for the new installation. Compute HMAC-SHA256 keyed by the pepper over the exact UTF-8 password bytes, then use the binary HMAC output as input to asynchronous built-in Node scrypt, 16–32 random salt bytes, 32-byte derived key; proposed work factor `N=131072, r=8, p=1`, `maxmem` at least 192 MiB per operation. This follows the scrypt option in [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). Benchmark on Web CPU and container memory before committing resource values. Encode a versioned format such as `scrypt$v1$p1$131072$8$1$<base64url salt>$<base64url hash>`; enforce an allowlist of versions and bounds before deriving. Constant-time comparison of equal-length buffers. The pepper generation ID (`p1`) identifies a key, not the key itself. Decode a 64-hex-character secret to 32 bytes; validate on startup, fail closed on missing/unknown key, never silently fall back to unpeppered hashing. Keep pepper separate from DB backups and in backend/owner CLI secret storage only; test uses unrelated key. Loss of pepper requires password resets. Rotation is explicit: reset affected passwords or support an approved temporary old/new-key transition and rehash after successful authentication; do not assume hashes can be converted offline. No automatic multi-key rotation machinery in initial release.

Proposed password policy: minimum 15 characters, maximum 128 Unicode code points and 512 UTF-8 bytes, no truncation or mandatory composition, permit spaces and password managers, reject known common passwords with a small local blocklist if maintained. Do not normalize password bytes silently. Require matching confirmation in PHP form. Generic invalid login, including unknown users and pending setup, with bounded dummy hashing to reduce timing differences. Concurrency semaphore (initially 2 hashing operations) with bounded queue and rejection on overload; do not increase libuv concurrency without memory budgeting.

Apply per-source and source/account abuse limits for public login/signup/reset/challenge actions. **Design choice:** start with bounded in-process sliding windows plus coarse ingress limiting for the initial single replica, fail closed when limits storage is full, acknowledge restart resets counters; add durable database-backed limits if abuse requires. Initial tunables: login 5 failures/source-account and 20 attempts/source per 15 min, signup 5/source/hour, recovery 3/account and 10/source/hour, link issuance 5/user/hour, verification guesses 10/user-or-source/15 min. Apply IP-based limits only to trustworthy source; bot uses Discord ID limits. Avoid hard account-wide lockout; account-wide signals may apply bounded progressive mitigation, not indefinite attacker-triggered denial. Bound key cardinality/TTL and hashing queue; test fabricated usernames and shared-source users. Backoff and generic responses. Do not store raw passwords in telemetry, query parameters, error objects, crash dumps or tracing.

## 3. Sessions and CSRF

Generate 32 random bytes encoded base64url, store SHA-256 digest only, hard expiry 24 hours from issuance (not sliding). `__Host-rep_session` cookie: Secure, HttpOnly, SameSite=Lax, Path=/, no Domain, Max-Age no longer than server expiry. Node returns token only to trusted PHP for setting cookie. Clear on logout and expired session; logout uses same user lock as authenticated mutations. Never use localStorage. Reset increments auth_version and deletes sessions in one transaction; login verifies password outside transaction then rechecks version/hash inside. Session-authenticated mutations lock user and recheck session/version before committing. Guest preference is a separate nonprivileged cookie; never acts as identity. Login/logout are POST.

PHP issues a signed double-submit CSRF token: random nonce in a Secure, HttpOnly, SameSite=Lax host cookie, hidden token with HMAC under a frontend-only secret bound to nonce, action and session digest (or preauth context). Compare constant-time, rotate on login/logout, verify exact Origin when present and fall back to same-origin Referer for browser form submissions; reject missing/untrusted origin evidence for unsafe methods. CSRF on signup, login, reset, link confirmations, logout and all mutations; reject malformed methods and external redirect destinations. Backend accepts only scoped service-authenticated calls and enforces all domain authorization. No CORS for application routes. PHP templates escape all untrusted text/attribute contexts; no string concatenation into JS or styles; color from fixed catalog. Content Security Policy (self, no inline scripts where possible), `frame-ancestors 'none'`, nosniff, HSTS after TLS validated, `Referrer-Policy: no-referrer` on token pages and `Cache-Control: no-store` on authenticated/token responses.

## 4. External identity verification and recovery

All challenge/reset secrets: 32 random bytes, base64url, only SHA-256 digest in database; one current token per user per purpose, constant-time digest comparison if needed, database UTC expiry, transactionally consumed. Proposed expiry: 15 minutes for linking/reset; operator setup 24 hours only if explicitly configured, otherwise 15 minutes. New token invalidates old token. Use URL fragment where practicable (token read into form by minimal local JS, clear browser history fragment immediately); otherwise use query parameter with strict log redaction/no third-party assets, no referrer, and redirect to clean URL after placing token in protected form context. GET never consumes token. Test Minecraft clickable URLs with selected version; if fragment unsuitable, use redacted query path. Never echo token on error. Raw token only in intended one-time delivery, never outbox, DB, analytics or general logs.

Discord linking: website generates challenge bound to requested Discord username; slash interaction supplies actual authenticated Discord snowflake and canonical username. Compare expected username according to platform rules; token proves website-account authorization, caller identity proves Discord control. Reject existing mappings, mismatch and wrong guild. Recovery slash command resolves caller by linked snowflake, replies ephemerally with token link. Name changes update cached metadata only, not mapping.

Minecraft linking: resolve requested online username to authenticated UUID; deliver only to exact UUID at command execution. Phase 1A demonstrated `execute as <uuid> if entity @s[type=minecraft:player] run tellraw @s <serialized component>` on vanilla 26.3; bare UUID `tellraw` is rejected. Never fall back to a username or broad selector. Empty RCON feedback is not a delivery receipt. Confirmation requires authenticated website account matching token owner. Recovery uses linked UUID directly, never a previously observed name or broad selector. Phase 1A confirms recipient isolation, offline non-delivery, reconnect and clickable synthetic URL delivery; successful synthetic canary not seen in inspected output. Retain separate production linking/recovery gates for actual URL handling and secret exposure in persistent/rotated logs, container output, RCON feedback, adapter/trace and collector-accessible files. Malformed command errors may echo credentials; never log raw sensitive commands or feedback. A short code is still a usable credential, not a solution to log exposure. If exact identity or acceptable secrecy cannot be established, defer affected Minecraft linking/recovery feature; Discord and operator recovery remain. No recovery lease grant. Public recovery response stays generic. Raw credential delivery after invalidation is harmless if token no longer usable; never persist raw tokens for retries.

### Single invalidation policy

Locking and version checks follow [database](database.md). Recovery issuance revalidates observed association, auth_version and identity_revision under user lock; challenge issuance with external work also rechecks initiating session. All token consumption verifies current versions and one-use expiry under user lock. Actual identity changes increment identity_revision, password changes/reset and explicit all-session revocation increment auth_version. No version change for cached names or membership changes.

| Event | Sessions | Recovery token | Identity challenges |
|---|---|---|---|
| Login | Preserve existing; issue new | Preserve | Preserve |
| Ordinary logout | Revoke current only | Preserve | Preserve until expiry/cancel; Discord token is independent short-lived capability, Minecraft confirmation still requires live same-user session |
| Password change/reset or explicit all-session revoke | Revoke all | Invalidate | Invalidate |
| Link/unlink/reassign | Preserve | Invalidate | Invalidate both |
| New recovery request | Preserve | Replace previous | Preserve |
| New challenge | Preserve | Preserve | Replace same-purpose challenge |
| Explicit challenge cancellation | Preserve | Preserve | Invalidate selected challenge |
| User deletion | Delete | Delete | Delete |

Administrative setup uses the same version binding. Do not hold user locks during delivery; reissue deliberately on ambiguous outcome.

## 5. Trusted client IP

REP initially IPv4-only, DNS-only; portfolio Cloudflare proxying independent. Traefik must see original source through ServiceLB/ingress and strip/ignore incoming untrusted forwarded headers. PHP obtains verified IPv4 only from configured trusted ingress hop, never raw `HTTP_CLIENT_IP`, leftmost arbitrary XFF, CF header or browser field. NetworkPolicy restricts PHP inbound to ingress. Use exact trusted proxy logic and canonical IPv4 conversion (normalize IPv4-mapped IPv6, reject ambiguous lists, malformed strings, loopback/private/reserved public source for access leases). PHP forwards only verified address to backend under frontend credential on login, network status and source-rate-limited routes. Missing source evidence uses a conservative shared limiter bucket rather than trusting an arbitrary header. Backend independently validates shape and accepted public unicast range. If identity uncertain, do not authorize a network; login can succeed with diagnostic message. Verify source preservation and spoof resistance externally before public exposure. Do not infer IPv4 from a native IPv6 visitor. No public API-key fallback on ingress.

## 6. Credentials and privilege

| Principal | Access |
|---|---|
| PHP | Frontend API key, CSRF HMAC key; no DB, RCON, Discord or agent secret |
| Backend/CLI | Domain DB user, frontend/bot/collector key verifier, password pepper, RCON secret; no Discord token or net admin |
| Bot | Discord token, bot service key; no DB, RCON or agent credential |
| Worker | Restricted domain projections and lease reads, write scoped integration/outbox metadata only; Discord token, RCON and agent credentials; no auth credential/history reads or domain writes |
| Login collector (conditional) | Read-only Minecraft logs, private checkpoint storage, scoped ingestion credential; no DB, pepper, RCON or firewall access |
| Agent | Agent credential, host NET_ADMIN if required; no DB or Discord secret |
| Migration Job | Schema-owner DB credential, not mounted in runtime workloads |
| Ingress/DDNS | Only respective certificate/DNS credentials; no application secrets |

Use separate high-entropy bearer keys, validate presence at startup, compare in constant time, rotation via coordinated release. Kubernetes Secrets restricted by RBAC and encrypted at rest; avoid secrets in Git, command arguments, shell history, build layers and test fixtures. Mount files where supported. NetworkPolicy default deny with DNS and explicit per-component flows; hostNetwork and host services need host firewall protection, not policy assumptions. Use non-root containers, read-only root filesystem where feasible, drop capabilities, no privilege escalation, resource limits and no automatic service-account tokens for apps. Agent `CAP_NET_ADMIN` is broad within host networking, not kernel-enforced set-only authority; if risk unacceptable, use root-owned narrowly constrained host helper instead. No Docker socket, broad hostPath or full privileged pod. Discord bot no Administrator, managed role below Trusted/administrators, minimal manage roles/channels, view/read history/send where necessary; channel overwrite checks and deny unrelated operations. Do not assign unrelated roles even if names match.

## 7. Sensitive data handling

Roster names intentionally public by owner decision; internal snowflakes, UUIDs, IP lease details and reset/session digests not exposed. Structured logs redact authorization headers, cookies, credentials, challenge URLs, query strings on token pages, RCON raw commands/results and user input where sensitive. Use trace/request IDs and numeric domain IDs, not raw IPs in routine logs. Keep Minecraft login history private to owner; no automatic retention limit by owner decision, monitor storage growth and support deliberate future deletion policy. Historical IPs do not authorize access and are not exposed to linked users or public rosters. Protect logs, checkpoints, DB backups and owner CLI output as sensitive data. Collector parses only allowlisted native server event records; do not persist or forward chat, commands, reset links or raw log lines. Treat log content as untrusted input, do not accept player-generated text as authentication evidence. Secrets previously exposed publicly must be rotated promptly; otherwise owner plans rotation before final production cutover. Test and production use separate credentials, guild and world. Protect backups and operator CLI output. Owner CLI mutations produce an audit record in structured logs (not a tamper-proof ledger); retain logs according to operator policy. See [operations](operations.md).

## 8. External and firewall limits

External permission changes cannot be atomic with MySQL; even a rechecked grant may race a removal. Do not use nation roles or gameplay teams as privileged security boundaries. Use a single trusted frontend IP header; source address may differ from game traffic. Guard protection is preventive: require effective policy before game listener is reachable, preserve across reload or close the game path first. Detection alone is not proof of continuous protection. Trusted root is outside threat model. Agent must establish conservative relative clock bounds before new grants; refuse uncertain new grants, existing kernel timers expire without agent. Suspend/resume and clock correction are real deployment gates. See [synchronization](synchronization.md).
