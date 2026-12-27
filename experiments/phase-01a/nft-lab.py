#!/usr/bin/env python3
"""Disposable Linux VM only: isolated namespace nftables behavior experiment.

No production host, no real network, no external connectivity. Run as root in a
throwaway VM; the outer invocation launches a separate network namespace.
"""
import argparse
import ipaddress
import json
import os
import platform
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path


def run(*args, data=None, ok=True):
    proc = subprocess.run(args, input=data, text=True, capture_output=True,
                          timeout=15, check=False)
    if ok and proc.returncode:
        raise RuntimeError(f"{args[0]} failed: {proc.stderr.strip()}")
    return proc


def nft(batch):
    return run('nft', '-f', '-', data=batch)


def replacement(elements):
    command = 'flush set inet rep_lab allowed\n'
    if elements:
        command += 'add element inet rep_lab allowed { ' + ', '.join(elements) + ' }\n'
    return command


def echo(conn):
    with conn:
        try:
            while True:
                data = conn.recv(64)
                if not data:
                    return
                conn.sendall(data)
        except OSError:
            return


def accept(sock):
    while True:
        try:
            conn, _ = sock.accept()
            threading.Thread(target=echo, args=(conn,), daemon=True).start()
        except OSError:
            return


def listener(family, address):
    s = socket.socket(family, socket.SOCK_STREAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if family == socket.AF_INET6:
        s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
    s.bind((address, 25565))
    s.listen(16)
    threading.Thread(target=accept, args=(s,), daemon=True).start()
    return s


def connect(source, allowed, family=socket.AF_INET):
    s = socket.socket(family, socket.SOCK_STREAM)
    s.settimeout(1.0)
    s.bind((source, 0))
    target = '127.0.0.1' if family == socket.AF_INET else '::1'
    try:
        s.connect((target, 25565))
    except (TimeoutError, ConnectionRefusedError):
        s.close()
        if allowed:
            raise AssertionError(f'expected allowed source {source}')
        return None
    if not allowed:
        s.close()
        raise AssertionError(f'unexpected connection from {source}')
    check_echo(s)
    return s


def check_echo(s):
    s.sendall(b'rep-lab')
    data = b''
    while len(data) < 7:
        chunk = s.recv(7 - len(data))
        if not chunk:
            raise AssertionError('echo closed unexpectedly')
        data += chunk
    assert data == b'rep-lab', data


def check_new(source, allowed, family=socket.AF_INET):
    s = connect(source, allowed, family)
    if s is not None:
        s.close()


def inside(parent_ns):
    current = os.readlink('/proc/self/ns/net')
    if current == parent_ns or current == os.readlink('/proc/1/ns/net'):
        raise RuntimeError('Refusing to run outside a new network namespace')
    # A fresh namespace may also contain kernel-created default tunnel devices.
    # Permit only the observed default names and only while administratively down,
    # unaddressed and without routes. Never weaken the namespace identity check.
    default_tunnels = {'gre0', 'erspan0', 'ip_vti0', 'ip6tnl0', 'ip6gre0',
                       'gretap0', 'lo', 'sit0', 'ip6_vti0', 'tunl0'} - {'lo'}
    links = json.loads(run('ip', '-j', 'link', 'show').stdout)
    names = {link['ifname'] for link in links}
    if 'lo' not in names or names - ({'lo'} | default_tunnels):
        raise RuntimeError(f'Unexpected interfaces: {names}')
    for link in links:
        if link['ifname'] != 'lo' and ('UP' in link['flags'] or
                                      'LOWER_UP' in link['flags']):
            raise RuntimeError('Unexpected active non-loopback interface')
    for addr in json.loads(run('ip', '-j', 'address', 'show').stdout):
        if addr['ifname'] != 'lo' and addr.get('addr_info'):
            raise RuntimeError('Unexpected non-loopback address')
    for family in ('-4', '-6'):
        routes = json.loads(run('ip', '-j', family, 'route', 'show', 'table', 'all').stdout)
        for route in routes:
            if route.get('dev') not in (None, 'lo') or route.get('nexthops'):
                raise RuntimeError('Unexpected non-loopback route')
            if route.get('dst') == 'default' and route.get('type', 'unicast') == 'unicast':
                raise RuntimeError('Unexpected default route')
    run('ip', 'link', 'set', 'lo', 'up')
    print(f'Linux {platform.release()}; {run("nft", "--version").stdout.strip()}')
    # IPv6 denial is tested against a listening IPv6 socket, not a missing service.
    with listener(socket.AF_INET, '127.0.0.1') as v4, listener(socket.AF_INET6, '::1') as v6:
        nft('''table inet rep_lab {
    set allowed { type ipv4_addr; flags timeout; size 4096; }
    chain game_input {
        type filter hook input priority 0; policy accept;
        tcp dport 25565 meta nfproto ipv6 drop
        tcp dport 25565 ct state established accept
        tcp dport 25565 ct state new ip saddr @allowed accept
        tcp dport 25565 drop
    }
}
''')
        a, b = '127.0.0.2', '127.0.0.3'
        check_new(a, False)
        check_new('::1', False, socket.AF_INET6)
        print('PASS empty guard denies IPv4 and IPv6')
        nft(replacement([f'{a} timeout 60s']))
        check_new(a, True)
        check_new(b, False)
        print('PASS authorized source only')
        # A failing complete batch must not commit the flush. Use valid syntax
        # but refer to a nonexistent set. This may be rejected by nft userspace
        # before kernel submission; result is still useful but not proof of all
        # kernel-level failure classes.
        bad = run('nft', '-f', '-', data='flush set inet rep_lab allowed\n'
                  'add element inet rep_lab missing { 127.0.0.3 timeout 60s }\n', ok=False)
        assert bad.returncode != 0, 'invalid batch unexpectedly succeeded'
        check_new(a, True)
        check_new(b, False)
        print('PASS rejected batch leaves previous authorization intact')
        nft(replacement([f'{b} timeout 60s']))
        check_new(a, False)
        check_new(b, True)
        print('PASS complete replacement removes previous source')
        nft(replacement([f'{a} timeout 5s']))
        with connect(a, True) as existing:
            # No running agent refreshes the timeout; wait past expiry.
            time.sleep(6)
            check_echo(existing)
            check_new(a, False)
        print('PASS kernel expiry blocks new flow; established flow survives')
        addresses = [f'{ipaddress.IPv4Address(int(ipaddress.IPv4Address("198.18.0.0")) + i)} timeout 120s'
                     for i in range(4096)]
        nft(replacement(addresses))
        result = run('nft', '-j', 'list', 'set', 'inet', 'rep_lab', 'allowed')
        rows = json.loads(result.stdout)['nftables']
        sets = [x['set'] for x in rows if 'set' in x]
        assert len(sets) == 1 and len(sets[0].get('elem', [])) == 4096, 'capacity/readback mismatch'
        print('PASS 4096 distinct synthetic addresses fit the test set')
        nft(replacement([]))
        check_new(a, False)
        check_new(b, False)
    print('Isolated experiment passed; host/K3s/NAT/clock/suspend gates remain untested.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inside', metavar='PARENT_NAMESPACE', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if sys.platform != 'linux' or os.geteuid() != 0:
        parser.error('run as root only inside a disposable Linux VM')
    for binary in ('nft', 'ip', 'unshare'):
        if not shutil.which(binary):
            parser.error(f'missing {binary}')
    if args.inside:
        inside(args.inside)
    else:
        parent = os.readlink('/proc/self/ns/net')
        cmd = ['unshare', '--net', '--', sys.executable, str(Path(__file__).resolve()),
               '--inside', parent]
        raise SystemExit(subprocess.call(cmd))


if __name__ == '__main__':
    main()
