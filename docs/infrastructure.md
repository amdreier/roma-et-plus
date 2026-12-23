# Infrastructure and deployment design

[Design index](README.md) · [Security](security.md) · [Migration](migration.md)

## 1. Physical environment

Two remotely hosted Ubuntu 22.04 laptops, Linux 6.8 and cgroup v2. Wired interconnect verified in both directions (three ICMP packets each, approximately 0.7–0.9 ms mean, zero observed loss; not a reliability benchmark). Web: i7-5557U, 16 GB RAM, 1 TB SSD; Minecraft: i7-7567U, 16 GB RAM, 512 GB NVMe SSD. Preserve current placement; newer CPU better suited to game simulation. Private router topology has double IPv4 NAT, wired VLAN/subnet, Wi-Fi fallback. Exact IPs, interface names, SSH port numbers, router rules and credentials belong in private infrastructure inventory, not this public application repository.

## 2. Cluster topology and ownership

One K3s server on `web` and one agent on `minecraft`, bundled containerd, single control plane, standard Flannel initially. Explicit wired node IP and `flannel-iface` on both; Wi-Fi remains host management fallback, not a redundant cluster link. Pin a supported K3s version, node names and node labels; configure secrets encryption. Check swap policy, forwarding, cgroup, time sync and disk health. Do not blindly disable swap or firewall on remote host; use reviewed, rollback-capable bootstrap. No production Docker daemon required. Shared cluster configuration lives in private `homelab-infrastructure`; REP contains app workload definitions and documents infrastructure contract. Portfolio repo owns independent workload and ingress rules.

```mermaid
flowchart LR
    Internet --> Router[Double NAT / router forwarding]
    Router -->|80/443| Ingress
    Router -->|25565| Guard
    Router -->|Existing SSH unchanged| SSH[Host management]
    subgraph Web[web · K3s server]
      Ingress[Traefik]
      PHP[REP frontend]
      API[Backend]
      DB[(MySQL local PV)]
      Bot[Discord bot]
      Worker[Worker]
      Portfolio[Portfolio]
      Ingress --> PHP --> API --> DB
      Ingress --> Portfolio
      Bot --> API
      Worker --> DB
    end
    subgraph MC[minecraft · K3s agent]
      Guard[nftables guard]
      Game[Minecraft host-network pod]
      Agent[Firewall agent]
      World[(World local PV)]
      Guard --> Game --> World
      Agent --> Guard
    end
    Worker -->|Private RCON| Game
    API -->|Private RCON| Game
    Worker -->|Private lease snapshot| Agent
```

## 3. Workloads

Namespace `rep` for applications; portfolio and ingress separate namespaces. Labels/selectors and default-deny policies per app. Resource values are initial estimates; measure and adjust. CPU requests in millicores; memory in MiB/GiB. Do not set aggressive CPU limits for game/DB; use measured limits only when needed. Reserve sufficient host capacity for K3s/OS.

| Workload | Kind | Node | Replicas | CPU request | Memory request / limit |
|---|---|---|---:|---:|---|
| frontend | Deployment | web | 1 | 100m | 128 / 512 MiB |
| backend | Deployment | web | 1 | 250m | 256 MiB / 1 GiB |
| worker | Deployment, Recreate | web | 1 | 100m | 128 / 512 MiB |
| discord-bot | Deployment, Recreate | web | 1 | 100m | 128 / 512 MiB |
| mysql | StatefulSet | web | 1 | 250m | 512 MiB / 2 GiB |
| minecraft | StatefulSet, hostNetwork candidate | minecraft | 1 | 2 CPUs | 6 / 11 GiB |
| login collector (conditional) | Minecraft sidecar | minecraft | 1 | 50m | 64 / 128 MiB (provisional) |
| firewall-agent | Deployment, Recreate, hostNetwork candidate | minecraft | 1 | 50m | 64 / 128 MiB |
| migration | Job | web | 1 per release | 100m | 128 / 512 MiB |
| portfolio | Independent Deployment | web | 1 | 100m | 128 / 512 MiB |
| Traefik | Bundled chart/config | web | 1 | measure | measure |

Pin image versions/digests; no `latest` in production. Use immutable release tags or digests with Kustomize. Startup/readiness/liveness probes from [operations](operations.md). Set termination grace periods long enough for bounded worker draining and Minecraft world save (initial 120s for game, 45–60s for application processes, test). StatefulSet single pod, never allow simultaneous writers for local PV. Avoid force-delete during partitions. Default service accounts with automount disabled; app-specific RBAC only if required (none for normal runtime). Run non-root except explicitly justified image startup requirements. Set read-only root filesystem when supported, writable tmp/volume mounts explicitly. Container ports are not public exposure by themselves.

## 4. Storage

Explicit static local PVs with `Retain`, node affinity and matching PVCs; storage class `kubernetes.io/no-provisioner`, `WaitForFirstConsumer` where appropriate. Host directories proposed `/srv/rep/mysql`, `/srv/rep/minecraft`, `/srv/ingress/acme`; actual paths private configuration. MySQL and Minecraft volume data never committed. Bind claims explicitly, validate node affinity and ownership before deploying. Local PV size is a scheduling declaration, not a filesystem quota. Monitor free disk and maintain headroom; Minecraft world previously ~7.4 GiB, historical backups separate. Keep old world/backup tree intact until cutover verified. Seed copy uses correct container UID/GID, no root-owned gameplay process. ACME storage persistent and mode 0600; single Traefik instance. Protect retained volume from accidental deletion, verify restore procedures. Long-term scheduled backups deferred, but verified pre-cutover backups mandatory.

## 5. Private service network

Backend/MySQL ordinary ClusterIP; PHP and bot call private backend DNS. Worker connects to DB and private Minecraft/agent endpoints. No NodePort/LoadBalancer for management or DB. Allow required DNS and external Discord HTTPS egress. NetworkPolicy select namespace/pod labels: frontend only from ingress, backend only from frontend/bot and approved collector ingress if enabled (host-network source may require explicitly verified host-path restrictions; dedicated credential enforces route scope), DB only backend/worker/migration; worker and backend only approved Minecraft destinations. Explicit host protection for host-networked game/agent; NetworkPolicy is not sufficient. Validate exact source addresses seen on Minecraft node (pod CIDR or Web node SNAT), restrict to required wired path and source; don't open RCON to all LAN or internet. RCON port legacy 2570 may be retained privately; internal endpoint configured rather than public hostname. Agent bind only wired private address, authenticated worker API; firewall allows only tested internal path. RCON plaintext is a trust-boundary limitation, no public forwarding. API/bot retain separate credentials.

Required host ports (illustrative, verify pinned K3s release):

| Port / path | Access |
|---|---|
| 80/443 TCP | Router → Web ingress; HTTP redirect or ACME challenge |
| 25565 TCP | Router → Minecraft; enforced game guard |
| Existing SSH TCP ports | Preserve existing forwarding, SSH keys and both interfaces until later VPN work |
| 6443 TCP | Private node/admin API access only |
| 8472 UDP (Flannel VXLAN) | Between wired nodes only, never internet |
| 10250 TCP (kubelet) | Only required private cluster paths |
| RCON, agent API, MySQL | Only required private callers, no router forwarding |
| Other management ports / NodePorts | Deny unless explicitly reviewed |

Existing VPN forwarding remains untouched. Keep UFW if compatible with pinned K3s or replace with equivalent reviewed host policy; account for FORWARD chains, pod and service ranges and kube-proxy interactions. No global `nft flush ruleset`, no broad `ufw disable` remotely without alternate verified protection. K3s configuration must avoid overlap with existing LAN/VPN CIDRs. See [K3s requirements](https://docs.k3s.io/installation/requirements) and [networking services](https://docs.k3s.io/networking/networking-services).

## 6. Game-port guard (critical gate)

Preferred Minecraft `hostNetwork: true` on Minecraft node, `dnsPolicy: ClusterFirstWithHostNet`, no hostPort/NodePort duplicate exposure. A Kubernetes-managed agent pinned to same node may use `CAP_NET_ADMIN` only with host networking and other caps dropped, no arbitrary command endpoint. The agent updates elements in a dedicated native nftables set, not static policy. Capability is not inherently scoped to that set; if acceptable least privilege cannot be achieved, host-owned constrained helper is preferred. Guard is host infrastructure, independent of agent pod.

Required packet semantics:

- Static dedicated `inet rep_access` guard installed early at boot before K3s/Minecraft can expose port; host service dependency/preflight ensures failure leaves game stopped or blocked. Default deny new TCP game traffic on every external interface (including IPv6). Native IPv4 only in v1; IPv6 game traffic explicitly blocked. Host-local console/probe exceptions narrowly scoped if necessary.
- For incoming new TCP connections to local game port, require source IPv4 in authorized timeout set. Existing established game flows may continue until disconnect; invalid/untracked/new flows not exempt. Guard drop must be effective regardless of other UFW/K3s accepts. Other base chains may still drop authorized flows; host policy must intentionally permit them. Validate hook ordering relative to conntrack/NAT and selected K3s rules; consider prerouting before any alternate DNAT if needed. Do not treat an nftables `accept` in one base chain as overriding another chain's drop.
- Agent uses nftables atomic batch replacement of only REP set elements, timeouts derived from absolute expiry. Never reset guard while replacing set. Use `execFile`/fixed arguments or safe netlink library, validated IPv4 and numeric expiry, no shell interpolation. Old set survives failed batch, kernel timeout continues during agent downtime. On reboot restore current leases from DB after empty guard active. Host firewall reload must not flush guard; scripts validate expected rules/hooks/priorities/port/IPv6 and established-flow semantics; close game path before unsafe reload and prevent startup when guard absent. Detection cannot prove continuous protection.
- Check agent reachability through private wired network and authenticate worker; no public agent endpoint. Game process runs unprivileged; RCON bound/protected separately. Stop game or close forwarding if guard integrity cannot be established.

**Validation gate:** prove actual source preservation from external client, unauthorized SYN dropped, authorized source reaches whitelist, spoofed HTTP headers cannot authorize another address, IPv6 and alternate interfaces denied, expiry/reboot/pod restart/reload do not create open interval, shared-IP max expiry works, SSH accessible on Ethernet and Wi-Fi. Test from a second unauthorized network, not only same LAN. If host networking fails these gates, evaluate standard pod networking with verified source preservation and pre-DNAT guard, or use host-level agent. No public game cutover until passed.

## 7. Ingress, DNS and TLS

Use bundled Traefik restricted to Web node, one replica with persistent ACME state. Configure ServiceLB placement using node pool/labels; verify source preservation (`externalTrafficPolicy: Local` or alternative verified ingress placement). Do not assume ServiceLB preserves original source merely because setting exists. If source lost, test host-network/host-port ingress alternative with equivalent security. Do not use trusted forwardedHeaders insecure mode. Public ingress exposes only PHP/portfolio routes, no Node service. Keep host Apache until staging route works; release ports 80/443 during controlled cutover. Portfolio `/node` route and extensionless routing preserved or explicitly tested; portfolio Cloudflare proxy independent. ACME DNS-01 preferred given existing Cloudflare DNS setup, scoped DNS credential, or verified HTTP challenge if suitable. Use staging ACME first, then production; persist private certificate state, Cloudflare Full (Strict) after valid origin TLS. Retire Certbot/host Apache only after both sites and renewals verified. See [Traefik forwarded headers](https://doc.traefik.io/traefik/v3.6/reference/install-configuration/entrypoints/) and [ACME](https://doc.traefik.io/traefik/v3.4/https/acme/); use docs matching pinned chart at implementation.

| Public name | Record | Purpose |
|---|---|---|
| amdreier.com | A, proxied | Portfolio |
| www.amdreier.com | CNAME or existing equivalent, proxied | Portfolio alias |
| romaetplus.amdreier.com | A, DNS-only | REP HTTPS and fallback game address |
| mc.amdreier.com | A, DNS-only | Logical game endpoint |
| _minecraft._tcp.romaetplus.amdreier.com | SRV priority 0 weight 0 port 25565 target mc.amdreier.com | Java client uses original familiar hostname |

Same public IPv4 means default game port still works without SRV. Do not add REP/game AAAA initially. Validate actual Java client using original hostname; no forced new address. ddclient remains host systemd service independent of cluster, on both nodes only if public IPv4 discovery and update settings are identical and redundant updates safe. Inspect repeated warnings during implementation; no diagnosis from truncated output. Update new A record, leave SRV static. Certbot lock observed near scheduled renewal, no need to interrupt. Keep existing public SSH and Wi-Fi; VPN/IKEv2 migration deferred. Use timed rollback for firewall changes and verify a second SSH session before committing; physical access available if needed.

## 8. Minecraft container

Use maintained `itzg/minecraft-server` image if supported by exact current version (reported vanilla Java 26.3 / Java 25; verify version/digest in actual registry and server before pinning). Preserve online-mode, whitelist, 10 players, view distance 32, simulation distance 10, world, datapacks, ops/bans, server icon, whitelist file. Pin Minecraft VERSION, container image digest and compatible Java runtime independently; never use LATEST or auto-upgrade on restart. See [operations](operations.md) for explicit upgrade workflow and data rollback. Start JVM with initial 4 GiB / max 8 GiB (memory limit 11 GiB); benchmark actual headroom and tick performance. Enable RCON privately, secret file if supported, use graceful stop/save via image, test termination under Kubernetes. Preserve current gameplay settings unless owner approves changes. See [image configuration](https://docker-minecraft-server.readthedocs.io/en/latest/configuration/server-properties/). No custom plugin planned; command syntax and response behavior are gate-tested. Copy world only after graceful stop or verified consistent snapshot; no live raw copy as sole backup.


If the native login ingestion gate passes, mount only the Minecraft log directory read-only into a non-root collector sidecar and a separate retained cursor/journal volume or directory read-write. Do not grant game world write access, RCON, net admin or DB credentials. Host-network pod implications apply to all its containers; restrict collector transport and credential scope at backend and host boundaries. Collector health and failures must not restart or gate Minecraft gameplay. Persist logs across ordinary pod replacement and document source rotation limits; history retention is independent of source log rotation.

Minecraft version upgrades use a manually initiated, scripted maintenance operation. Stop new public game connections without affecting SSH; stop conflicting backend/bot/worker writers and verify termination, stop the server gracefully (scale to zero or equivalent; prevent unintended restarts), verify a consistent stopped-data backup on separate storage, apply pinned version/image configuration, start and verify with game access still closed. Resume reconciliation and reopen only after compatibility and world checks. An image rollback alone cannot undo world-format changes; restore the complete pre-upgrade data snapshot with all writers stopped.

## 9. Clock, capacity and host-network gates

Validate existing Ubuntu time synchronization and conservative relative clock bounds; agent refuses uncertain new grants, existing kernel timeout expires independently. Test forward/backward corrections and suspend/resume. Verify maximum 4096-address snapshot (provisional) fits kernel and agent byte bounds; no truncation. Agent instance UUID generated each startup, host boot ID diagnostic only; generation provisioned via maintenance. Verify host-network collector isolation as well as agent/game, including file permissions, capabilities and restricted endpoints. Prefer Kubernetes candidate first, host systemd helper if necessary. Guard prevention is required independent of monitoring. Coordinated incompatible release/maintenance uses verified process shutdown, not a pause flag. See [operations](operations.md) for off-machine manual backup and restore requirements.
