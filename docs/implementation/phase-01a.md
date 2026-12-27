# Phase 1A — External integration feasibility

[Design index](../README.md) · [Migration](../migration.md) · [Testing](../testing.md)

**Status:** experiment instructions; no experimental outcome claimed. Phase 1 foundation is complete (owner-reported local/CI success). No change to production, production credentials, actual database, legacy world, router, or public exposure. This phase determines contracts before Phase 2; it is not production adapter development.

## 1. Scope and decisions

Use the exact intended Minecraft version and Java/image when available, a fresh test world, ordinary non-operator authenticated players, an independent Discord test application/guild, and a disposable Linux VM or isolated network namespace. A failed experiment is valid evidence. Do not weaken identity verification or game protection to make a test pass. Optional collection/recovery may be deferred; unresolved required contracts require a targeted design adjustment. No additional broad review.

Record versions, test input, expected/actual results, and schema/contract implications. Shell placeholders in angle brackets must be replaced with your lab values before running commands. Keep raw logs, test account IDs, IPs, credentials, world data and tokens out of Git; use synthetic replacements in committed fixtures. Do not rename real accounts or use actual reset tokens to test leakage. Do not reuse production bot credentials. Do not expose a game port publicly for this phase. Preserve Phase 1 implementation and lockfile.

## 2. Ordered implementation and experiments

### Step 1 — Commit baseline and establish experiment branch

Apply and commit v0.3 documentation first. Start from that commit with clean working tree:

```bash
git status --short
git switch -c phase-01a-feasibility
mkdir -p docs/implementation
```

Use a temporary directory outside the repository for experiments. Below is a POSIX shell sequence suitable for macOS/Linux (on macOS run from the repository root in a shell with Docker Compose). Commands assume you have reviewed and accepted the test server EULA. Set `MC_VERSION` to the exact intended vanilla version (verify existing inventory, not a guessed latest); select a compatible `itzg/minecraft-server` image release/Java tag from [image documentation](https://docker-minecraft-server.readthedocs.io/en/latest/versions/minecraft/). The previous reported version/Java combination is a candidate, not verified.

```bash
LAB=$(mktemp -d "${TMPDIR:-/tmp}/rep-phase1a.XXXXXX")
chmod 700 "$LAB"
cd "$LAB"
# Replace these values before proceeding:
export MC_VERSION='REPLACE_WITH_EXACT_VERSION'
export MC_IMAGE_TAG='REPLACE_WITH_COMPATIBLE_IMAGE_TAG'
# Confirm image and version before pulling:
case "$MC_VERSION:$MC_IMAGE_TAG" in *REPLACE*|*LATEST*|*latest*) echo 'Select explicit versions';; *) docker pull "itzg/minecraft-server:$MC_IMAGE_TAG";; esac
```

Stop if versions are not selected or pull failed. Record the immutable repo digest returned by `docker image inspect "itzg/minecraft-server:$MC_IMAGE_TAG" --format '{{join .RepoDigests "\n"}}'`; set `MC_IMAGE` to the corresponding `itzg/minecraft-server@sha256:...` value. Do not use a floating game version. Use a unique local Compose project name derived from the temporary directory (lowercase alphanumeric/hyphen).

```bash
export MC_IMAGE='REPLACE_WITH_PINNED_REPO_DIGEST'
export COMPOSE_PROJECT_NAME="rep-feasibility-$(openssl rand -hex 4)"
export LAB_RCON_PASSWORD=$(openssl rand -hex 32)
cat > compose.yaml <<'YAML'
services:
  minecraft:
    image: ${MC_IMAGE:?select pinned image digest}
    environment:
      EULA: "TRUE"
      TYPE: VANILLA
      VERSION: ${MC_VERSION:?select exact version}
      ONLINE_MODE: "TRUE"
      ENABLE_WHITELIST: "TRUE"
      ENABLE_RCON: "TRUE"
      RCON_PASSWORD: ${LAB_RCON_PASSWORD:?generate lab secret}
      INIT_MEMORY: 1G
      MAX_MEMORY: 2G
      TZ: UTC
      MOTD: "REP disposable feasibility lab"
    ports:
      - "127.0.0.1:25576:25565"
    volumes:
      - lab-world:/data
    stop_grace_period: 120s
volumes:
  lab-world:
YAML
docker compose config --quiet
docker compose up -d
docker compose logs --tail=50 minecraft
```

Wait for startup success (check logs/status); verify actual server version, `online-mode=true`, whitelist enabled and no host RCON mapping. Check effective properties without printing password:

```bash
docker compose exec -T minecraft sh -c 'grep -E "^(online-mode|white-list|enforce-whitelist|enable-rcon|server-port|level-name)=" /data/server.properties'
docker compose ps
```

If the image rejects the selected version or properties, correct test config using image documentation, record it and restart; do not silently switch versions. Connect Java client to `localhost:25576`. For a second ordinary authenticated player, use a second local client/account or a strictly private test connection (no public router forwarding). If only one account is available, mark recipient exclusivity tests partial until a second recipient can observe. No fake/offline-mode proof of authenticated identity.

### Step 2 — Minecraft RCON, identity and whitelist

Commands below use the bundled RCON CLI inside the lab container; it has access to the disposable secret, not a published RCON port. `mc` accepts only manually written lab commands. Start with read-only commands, then add your test players by their real Minecraft profile names (replace placeholders, never enter credentials). Use non-operators. Record sanitized outputs and command success/failure, not real UUIDs.

```bash
mc() { docker compose exec -T minecraft rcon-cli "$@"; }
mc 'list'
mc 'list uuids'
mc 'whitelist list'
mc 'whitelist add <TEST_PLAYER_A>'
mc 'whitelist add <TEST_PLAYER_B>'
mc 'whitelist list'
```

Before running the B-add command, if possible attempt its connection while not whitelisted (ordinary non-op). Verify rejection; add B and verify successful join. Test repeated add, invalid/nonexistent profile, remove/readback, and re-add. Use `list uuids` and/or `data get entity <TEST_PLAYER_A> UUID` after successful joins. If `data get` returns four signed NBT integers, interpret each modulo 2^32, concatenate in big-endian order and format UUID. Compare with independently observed authenticated UUID. Inspect `/data/whitelist.json` read-only inside the lab for UUID entries; record whether RCON alone establishes identity-level readback, not merely matching a name. If it cannot, document a possible narrowly scoped read-only native observation path (do not expand backend's world-file privileges yet). Operator exemption must not invalidate test.

Test exact UUID private delivery, initially use a harmless marker:

```bash
mc 'tellraw <UUID_A> {"text":"REP_LAB_RECIPIENT_ONLY"}'
```

Check A receives, B does not. Repeat with B, offline A, a known nonexistent UUID, and during A disconnect/reconnect (repeat, record observed behavior; no command may fall back to another identity). Verify syntax and RCON failure responses. Test clickable harmless example using the pinned version's supported text component syntax (e.g. `click_event` versus `clickEvent`, check [text components](https://minecraft.wiki/w/Raw_JSON_text_format)); use `https://example.invalid/#REP_LAB_CANARY` only, do not browse or send a real reset link. Save RCON output locally, inspect logs and console for the canary; check whether command feedback logs reveal it, including potential log files a collector can read. Use distinct markers for plain and URL payload. Repeat with proposed production logging settings (without turning off useful authentication logs). A readable raw credential in collector-accessible logs is not acceptable for recovery. A short code has same issue. Document linking and recovery independently; account linking additionally requires authenticated website confirmation. If recipient targeting or acceptable secret boundary fails, narrow/defer affected capability before Phase 3/4.

```bash
docker compose logs minecraft > "$LAB/container-output.txt"
docker compose exec -T minecraft sh -c 'grep -nF REP_LAB_CANARY /data/logs/latest.log || true'
grep -nF REP_LAB_CANARY "$LAB/container-output.txt" || true
```

Inspect rotated logs if present (compressed files with `zgrep` where available), RCON responses, client observations, and future adapter logger expectations. No raw output in repository. Test typed interpretation of status, invalid command, idempotent/no-change outcome and lost-response readback. CLI is one RCON client, not proof of selected Node client's multipart framing; save large output fixture in Step 3 for later selected adapter comparison.

### Step 3 — Scoreboard identity and core properties

Use only the fresh lab world. Verify actual team identifier versus display labels, color, membership, supported canonical identifier length and normalization. Test online name and UUID inputs separately; compare readback and actual client team affiliation. The commands below are candidates, not guaranteed syntax for every version.

```bash
mc 'team add rep_lab_a'
mc 'team add rep_lab_b'
mc 'team modify rep_lab_a color dark_red'
mc 'team modify rep_lab_a friendlyFire false'
mc 'team join rep_lab_a <TEST_PLAYER_A>'
mc 'team list rep_lab_a'
mc 'team join rep_lab_b <UUID_A>'
mc 'team list rep_lab_a'
mc 'team list rep_lab_b'
```

Observe if A's actual team changes and which member string is listed. Disconnect A; repeat username and UUID assignments (both possible outcomes legitimate), reconnect and inspect. Try `team leave <UUID_A>` and `team leave <TEST_PLAYER_A>` separately after assigning each representation. Include remove nonexistent member, duplicate add, rename display name, remove/create new team; verify unmanaged properties preserved when core properties change, default values on recreated team. For large response create a lab-only team with synthetic entries (e.g. `LabFake0001` through `LabFake0500` in bounded commands), query complete membership, check expected count and list termination; clean up synthetic team. Test allowed 32-character identifier against exact version, record if narrower limit needed.

Persisted representation must be inspected after graceful stop, not inferred from command syntax. Save `/data` copy out of stopped container (`docker compose cp minecraft:/data "$LAB/data-copy"`); find `scoreboard.dat` in copied world and inspect NBT with a local NBT reader such as `nbtlib` in a disposable Python venv (install only if desired). `find "$LAB/data-copy" -name scoreboard.dat -print`; `nbtlib.load(path)` can inspect the compound; look for team entries/players and UUID/name strings. Record path, actual stored values redacted, and check reconnect after restart. Do not use offline-mode accounts to claim online identity guarantees; no need to rename or transfer real usernames just for experiment. If persisted representation name-based, explicitly accept possible temporary name-reuse misassignment for non-sensitive gameplay teams; choose safe observed name resolution, repair stale entries and consider UUID-to-entry observation metadata only if necessary. If unknown, mark unresolved rather than infer UUID semantics. Decide whether verified offline assignment is feasible or defer until online. Restart lab server for next step.

```bash
docker compose stop -t 120 minecraft
docker compose cp minecraft:/data "$LAB/data-copy"
find "$LAB/data-copy" -name scoreboard.dat -print
docker compose up -d minecraft
```

### Step 4 — Native login history proof

Capture sanitized chronological server records for A/B normal joins, disconnect/reconnect, overlapping connection attempts (including two attempts for same identity if possible without account sharing), whitelist rejection, server-list ping, failed/pre-join connection, restart/rotation and partial records. Record whether UUID, username, IP, timestamp and successful join can be associated uniquely; verify source IP is observation from lab network (Docker NAT may differ from production; actual source preservation is a later gate). Check logs across date boundary/rotation using synthetic fixtures if waiting is impractical. Do not count authentication or ping alone as success. Inspect server-generated lines versus player chat lookalikes; use trusted line format, not arbitrary substring. Test that missing evidence is rejected.

For parser design, write a short table of input pattern → required evidence → output/skip. Sketch checkpoint behavior (source file identity, offset, event ID journal, ack then cursor, rotation, missing source, DB restore ahead-of-DB cursor). Capture fixture examples with fake profile names, UUIDs, documentation IPs. If reliable correlation cannot be demonstrated, defer collector; keep independent history schema. No need to implement production parser, journal, or plugin in 1A. No automatic history expiry.

### Step 5 — Discord test guild

Create a new dedicated test application/bot in the [Discord Developer Portal](https://discord.com/developers/applications) and a disposable guild; invite only to that guild, do not grant Administrator, enable Guild Members privileged intent for full REST enumeration. Create representative admin, ordinary, nation-member and unrelated-role test contexts (real voluntary test members if available); configure text/voice/archives categories. Place bot role below admin/Trusted, above nation roles. Test minimal Manage Roles, Manage Channels, View Channel, Read Message History, Send Messages; View Audit Log only if using audit evidence; document actual intent requirements. Keep token out of Git/shell history/arguments. Use the optional read-only probe from the experiment patch, run from the REP repository root in a separate terminal (not the temporary Minecraft directory):

```bash
python3 experiments/phase-01a/discord-readonly.py --guild <TEST_GUILD_ID>
# If View Audit Log is part of the tested policy:
python3 experiments/phase-01a/discord-readonly.py --guild <TEST_GUILD_ID> --audit
```

It prompts for the dedicated token without echoing it, verifies bot is present only in the selected test guild, then checks role/channel reads and paginated member reads. It performs no mutations and prints counts only; compare to test guild actual count. If the API returns a rate limit, stop and honor the deadline.

Manual/UI plus REST observations are sufficient; UI as owner is not proof of bot authorization. For representative REST calls, use bot token, check status and body shape, store sanitized summaries. Test `GET /guilds/{guild_id}/members?limit=1`, then next page `after=<last snowflake>` until a short/empty page, compare complete count in test guild. Test `GET /guilds/{guild_id}/roles`, `/channels`, `/audit-logs` only if permitted. Do not expose IDs or full member list. Test role and text/voice creation with safe initial permission overwrites (deny @everyone view, permit bot/owner necessary access; no member grants initially), assignment/removal to a test member, permission visibility as representative user, role hierarchy protection against privileged role. Confirm ID-based update; never adopt by name alone. For ambiguous creation experiment record a synthetic nonce and `prepared`→`attempted` in local test notes before one creation with temporary nonce name and audit reason; deliberately omit recording returned ID in the *simulated local journal* after verified creation, then inspect guild inventory/audit log for unique trustworthy evidence. No automatic duplicate POST. Ambiguous evidence means block. Verify archival overwrites remove all non-admin access, test ordinary member and member-specific allow overwrites; check active/archived/public/private threads if accessible. If comprehensive empty inspection is infeasible, archive uncertain channels; never delete on absence of direct parent messages alone. No need to delete anything except disposable test resources at cleanup. Record exact permissions matrix and platform-vs-application ownership limitations.

References: [Discord member resources](https://discord.com/developers/docs/resources/guild#list-guild-members), [permissions](https://discord.com/developers/docs/topics/permissions), [channel resources](https://discord.com/developers/docs/resources/channel), [audit logs](https://discord.com/developers/docs/resources/audit-log). Confirm against actual test bot; do not infer permissions from role labels.

### Step 6 — nftables isolated lab

Do NOT run firewall experiments on either production laptop. Use a disposable Ubuntu Linux VM (or an independently isolated Linux environment with required namespace/kernel support; macOS itself does not implement nftables). Install `nftables`, `iproute2`, `python3`, `util-linux` in the VM. Run the optional [lab script](../../experiments/phase-01a/nft-lab.py) from the separate Phase 1A experiment package (if using the documentation-only patch, apply the experiment patch first). It starts a fresh network namespace via `unshare --net`, verifies namespace differs from its parent, and uses only synthetic loopback clients and a private test TCP listener. It never touches production firewall, router, or SSH. Run with administrator access only inside disposable VM:

```bash
sudo apt-get update
sudo apt-get install -y nftables iproute2 python3 util-linux
sudo python3 experiments/phase-01a/nft-lab.py
```

Expected evidence: empty set denies new IPv4 game TCP connection, authorized test source works, unauthorized source/IPv6 denied, rejected batch preserves previous set, atomic replacement removes obsolete authorization, existing established connection remains usable after element expiry, new attempts fail, 4096 synthetic distinct addresses fit test kernel set. Note script tests loopback/namespace, not actual host NAT/UFW/K3s/source IP path, clock/suspend assumptions or production guard. Full host tests are later gates. Namespace/unshare permission error means environment unsupported; use disposable VM, do not add privileged production container. Record kernel and nft versions. Test capacity byte serialization separately in Phase 2/8; snapshot is complete, never truncate. See [atomic replacement](https://wiki.nftables.org/wiki-nftables/index.php/Atomic_rule_replacement) and [element timeouts](https://wiki.nftables.org/wiki-nftables/index.php/Element_timeouts).

### Step 7 — Record outcomes and clean up

Use this results template in `docs/implementation/phase-01a-results.md`. Do not commit actual user IDs/IPs, raw log output, credentials, or world files.

| Gate | Version/setup | Observed evidence (sanitized) | Outcome: pass/narrow/defer/unresolved | Schema/API implication |
|---|---|---|---|---|
| MC-ID exact recipient | | | | |
| MC-SECRET linking/recovery separately | | | | |
| MC-TEAM persisted entries/offline | | | | |
| MC-WL identity readback, non-op | | | | |
| MC-RCON responses / large result | | | | |
| MC-LOG correlation/rotation | | | | |
| DC-PERM member enumeration/permissions | | | | |
| DC-INTENT recovery/archives/threads | | | | |
| NFT-SET atomicity/timeout/capacity | | | | |

Keep only synthetic fixtures and sanitized result report. Delete disposable guild/application or rotate token after testing; no production app changes. In the lab shell only, verify Compose project name and temp directory before removing its disposable volume:

```bash
printf '%s\n' "$COMPOSE_PROJECT_NAME" "$LAB"
# Confirm this is the rep-feasibility-* project in your temporary directory.
case "$COMPOSE_PROJECT_NAME" in
  rep-feasibility-*) docker compose -f "$LAB/compose.yaml" -p "$COMPOSE_PROJECT_NAME" down -v ;;
  *) echo "Unexpected project name; refusing cleanup" ;;
esac
unset LAB_RCON_PASSWORD MC_IMAGE MC_VERSION MC_IMAGE_TAG COMPOSE_PROJECT_NAME
# Remove temporary lab files only after saving sanitized evidence.
cd -
```

Back in REP repository run `npm run check`, PHP tests if needed, `git diff --check`, `git status --short`; commit only reviewed experimental scripts and sanitized result notes. Phase 1 tests must remain green. Do not commit raw lab data. `npm ci` before formatting; run format again if idempotence issue recurs. No production action or schema migration in 1A.

## 3. Exit criteria

- Exact-recipient delivery and secret boundary documented, or affected linking/recovery explicitly deferred/narrowed (no insecure fallback).
- Persisted scoreboard identity and feasible membership contract documented; optional observation metadata decision recorded. Native whitelist identity-level evidence or narrower truthful supported operation documented.
- Real RCON response fixtures and known limitations recorded; selected adapter framing still tested in Phase 6.
- Login log collector feasibility outcome recorded; missing ambiguous records acceptable, no fabricated evidence.
- Discord permissions and ownership/provisioning recovery test outcomes, conservative archive fallback if necessary.
- nftables isolated experiment outcome and remaining production gate noted.
- No unresolved result that materially changes Phase 2 schema/auth contracts; optional unresolved features explicitly scoped out or deferred. Later production-like tests still required. Do not mark any real capability passed from documentation alone.

## Closeout and repeatability

The completed [results](phase-01a-results.md) supersede unresolved experimental assumptions, not production gates. For repeat runs use the UUID execution-context commands documented in the results instead of bare UUID tellraw or offline team joins (bare UUID joins are negative-test cases only). The follow-up `discord-mutation.py` probe checks disposable-guild mutations and basic effective access; archived/private thread completeness remains a later gate.
