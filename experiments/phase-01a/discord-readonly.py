#!/usr/bin/env python3
"""Read-only permission and pagination observations for a disposable Discord guild."""
import argparse
import getpass
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = 'https://discord.com/api/v10'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--guild', required=True, help='Disposable guild snowflake, never production')
    parser.add_argument('--audit', action='store_true', help='Also test View Audit Log access')
    args = parser.parse_args()
    if not re.fullmatch(r'[0-9]{17,20}', args.guild):
        parser.error('expected a guild snowflake')
    if input('Confirm this is a disposable TEST guild (type TEST): ') != 'TEST':
        parser.error('not confirmed')
    token = getpass.getpass('Dedicated test bot token (not stored): ')
    if not token or '\n' in token or '\r' in token:
        parser.error('invalid token')

    opener = urllib.request.build_opener(NoRedirect)

    def fetch(path):
        # Only fixed Discord REST origin, GET, no raw output or auto retries.
        req = urllib.request.Request(BASE + path, headers={
            'Authorization': 'Bot ' + token,
            'User-Agent': 'DiscordBot (https://github.com/amdreier/roma-et-plus, 0.1)',
        })
        try:
            with opener.open(req, timeout=15) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as exc:
            print(f'HTTP {exc.code} for test request: {path}; retry-after={exc.headers.get("Retry-After", "not supplied")}', file=sys.stderr)
            raise SystemExit(1) from None
        except (OSError, ValueError):
            print('Test request failed; inspect local connection without exposing token.', file=sys.stderr)
            raise SystemExit(1) from None

    # Ensure test bot is not shared with other guilds before any guild-specific request.
    guilds = fetch('/users/@me/guilds?limit=2')
    if not isinstance(guilds, list) or len(guilds) != 1 or guilds[0].get('id') != args.guild:
        parser.error('bot must be present only in the specified disposable guild')
    prefix = '/guilds/' + args.guild
    roles = fetch(prefix + '/roles')
    channels = fetch(prefix + '/channels')
    print(f'roles readable: {len(roles)}; channels readable: {len(channels)}')
    # Deliberately small page to demonstrate cursor progression in a tiny guild.
    seen = set()
    after = '0'
    pages = 0
    while True:
        members = fetch(prefix + '/members?' + urllib.parse.urlencode({'limit': 1, 'after': after}))
        pages += 1
        if not isinstance(members, list) or len(members) > 1:
            parser.error('unexpected pagination response')
        if not members:
            break
        uid = members[0]['user']['id']
        if uid in seen or int(uid) <= int(after):
            parser.error('pagination did not advance')
        seen.add(uid)
        after = uid
        if pages >= 100:
            parser.error('unexpectedly large test guild; stop without claiming complete enumeration')
    print(f'member pagination: {len(seen)} unique members, {pages} pages (compare to actual guild count)')
    if args.audit:
        result = fetch(prefix + '/audit-logs?limit=1')
        print(f'audit log readable: {isinstance(result.get("audit_log_entries"), list)}')
    print('Read-only observations complete. Mutations, effective access, intent recovery and threads still require manual test.')


if __name__ == '__main__':
    main()
