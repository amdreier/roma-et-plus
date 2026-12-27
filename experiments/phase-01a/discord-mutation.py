#!/usr/bin/env python3
"""Disposable REP Discord feasibility probe; never use a production bot."""
import argparse
import getpass
import json
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request

API = 'https://discord.com/api/v10'
VIEW, SEND, HISTORY, CONNECT = (1 << i for i in (10, 11, 16, 20))
ADMIN, MANAGE_CHANNELS, AUDIT, MANAGE_ROLES = (1 << i for i in (3, 4, 7, 28))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('guild_id', help='Disposable test guild ID')
    parser.add_argument('--member', help='Optional consenting non-admin test member ID')
    args = parser.parse_args()
    for value in (args.guild_id, args.member):
        if value is not None and (not value.isascii() or not value.isdecimal()):
            parser.error('IDs must be decimal snowflakes')
    guild = args.guild_id
    token = getpass.getpass('Test bot token: ').strip()
    if not token:
        raise SystemExit('Missing token')
    marker = 'rep-lab-' + secrets.token_hex(5)
    base = '/guilds/' + guild

    def api(method, path, body=None, reason=None):
        headers = {'Authorization': 'Bot ' + token, 'User-Agent': 'DiscordBot (REP disposable feasibility lab, 0.1)'}
        if reason:
            headers['X-Audit-Log-Reason'] = urllib.parse.quote(reason, safe='')
        if body is not None:
            headers['Content-Type'] = 'application/json'
        req = urllib.request.Request(API + path, data=None if body is None else json.dumps(body).encode(), headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=15) as res:
                data = res.read()
                return json.loads(data) if data else None
        except urllib.error.HTTPError as exc:
            # Do not print headers, bodies, or token. Do not retry mutations.
            retry = exc.headers.get('Retry-After')
            raise RuntimeError(f'{method} {path.split("?")[0]}: HTTP {exc.code}' + (f'; Retry-After={retry}' if retry else '')) from None
        except (urllib.error.URLError, TimeoutError):
            raise RuntimeError(f'{method} {path.split("?")[0]}: transport failure; mutation outcome may be unknown') from None

    me = api('GET', '/users/@me')
    guilds = api('GET', '/users/@me/guilds?limit=200')
    if not me.get('bot') or [g['id'] for g in guilds] != [guild]:
        raise SystemExit('Refusing: bot must belong only to the specified disposable guild')
    info = api('GET', base)
    roles = {r['id']: r for r in api('GET', base + '/roles')}
    bot_member = api('GET', base + '/members/' + me['id'])

    def permissions(member):
        bits = int(roles[guild]['permissions'])
        for rid in member['roles']:
            bits |= int(roles[rid]['permissions'])
        return bits

    bits = permissions(bot_member)
    required = VIEW | SEND | HISTORY | CONNECT | MANAGE_CHANNELS | AUDIT | MANAGE_ROLES
    if bits & ADMIN or me['id'] == info['owner_id']:
        raise SystemExit('Refusing: remove Administrator from the test bot first')
    if bits & required != required:
        missing = [name for name, bit in [('View Channels', VIEW), ('Send Messages', SEND), ('Read Message History', HISTORY), ('Connect', CONNECT), ('Manage Channels', MANAGE_CHANNELS), ('View Audit Log', AUDIT), ('Manage Roles', MANAGE_ROLES)] if not bits & bit]
        raise SystemExit('Missing test bot permissions: ' + ', '.join(missing))
    if args.member:
        member = api('GET', base + '/members/' + args.member)
        if member['user'].get('bot') or args.member == info['owner_id'] or permissions(member) & ADMIN:
            raise SystemExit('Use an ordinary non-admin human test member, not the owner or bot')
    print(f'Test guild: {info["name"]}; resource marker: {marker}')
    if input('Confirm this is disposable; type TEST: ') != 'TEST':
        raise SystemExit('Cancelled')

    created = []
    role_id = None
    def overwrite(id_, typ, allow=0, deny=0):
        return {'id': id_, 'type': typ, 'allow': str(allow), 'deny': str(deny)}

    def check(condition, label):
        if not condition:
            raise RuntimeError(label + ': FAILED')
        print(label + ': PASS')

    try:
        role = api('POST', base + '/roles', {'name': marker, 'permissions': '0', 'mentionable': False}, marker)
        role_id = role['id']
        print('Created test role:', role_id)
        check(any(r['id'] == role_id and r['name'] == marker for r in api('GET', base + '/roles')), 'Role readback')
        for kind, typ, grant in [('text', 0, VIEW | SEND | HISTORY), ('voice', 2, VIEW | CONNECT)]:
            overwrites = [overwrite(guild, 0, deny=VIEW), overwrite(role_id, 0, allow=grant), overwrite(me['id'], 1, allow=grant)]
            channel = api('POST', base + '/channels', {'name': marker + '-' + kind, 'type': typ, 'permission_overwrites': overwrites}, marker)
            cid = channel['id']
            created.append(cid)
            print('Created test channel:', cid)
            actual = api('GET', '/channels/' + cid)
            normalize = lambda items: {(x['id'], int(x['type']), int(x['allow']), int(x['deny'])) for x in items}
            check(normalize(actual['permission_overwrites']) == normalize(overwrites), kind + ' private overwrites readback')
        text_id = created[0]
        message = api('POST', '/channels/' + text_id + '/messages', {'content': 'Synthetic REP test message', 'allowed_mentions': {'parse': []}})
        messages = api('GET', '/channels/' + text_id + '/messages?limit=10')
        check(any(m['id'] == message['id'] for m in messages), 'Read message history')
        if args.member:
            input('Verify ordinary test member cannot see test channels before grant; press Enter: ')
            api('PUT', base + '/members/' + args.member + '/roles/' + role_id, reason=marker)
            check(role_id in api('GET', base + '/members/' + args.member)['roles'], 'Member role grant readback')
            input('Verify member can see text/voice channels; press Enter: ')
        else:
            print('SKIP member grant/revoke and effective access: no ordinary test member supplied')
        # Simulate recovery using creation marker + audit actor + action + target ID.
        expected = {(30, role_id), *((10, cid) for cid in created)}
        for attempt in range(5):
            audit = api('GET', base + '/audit-logs?limit=50')
            recovered = {(e['action_type'], e.get('target_id')) for e in audit['audit_log_entries'] if e.get('user_id') == me['id'] and e.get('reason') == marker}
            if expected <= recovered:
                break
            time.sleep(2)
        check(expected <= recovered, 'Audit evidence for exact creation IDs')
        archive = [overwrite(guild, 0, deny=VIEW), overwrite(me['id'], 1, allow=VIEW | SEND | HISTORY)]
        api('PATCH', '/channels/' + text_id, {'name': marker + '-archived', 'permission_overwrites': archive}, marker)
        actual = api('GET', '/channels/' + text_id)
        check(normalize(actual['permission_overwrites']) == normalize(archive), 'Archive overwrites readback')
        if args.member:
            input('While member still has role, verify archive hidden and voice still visible; press Enter: ')
            api('DELETE', base + '/members/' + args.member + '/roles/' + role_id, reason=marker)
            check(role_id not in api('GET', base + '/members/' + args.member)['roles'], 'Member role revoke readback')
            input('Verify voice channel now hidden; press Enter: ')
        print('Mutation probe finished; only explicitly created synthetic resources will be deleted.')
    finally:
        for cid in reversed(created):
            try:
                api('DELETE', '/channels/' + cid, reason=marker + '-cleanup')
                print('Deleted test channel:', cid)
            except Exception as exc:
                print('Cleanup needs manual inspection:', cid, str(exc))
        if role_id:
            try:
                api('DELETE', base + '/roles/' + role_id, reason=marker + '-cleanup')
                print('Deleted test role:', role_id)
            except Exception as exc:
                print('Cleanup needs manual inspection:', role_id, str(exc))
        print('Inspect guild for any remaining resources with marker:', marker)


if __name__ == '__main__':
    main()
