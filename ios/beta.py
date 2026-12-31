"""Sign the local Bridge build with an existing Xcode profile and publish via admin API."""
import argparse
import base64
import datetime
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile
import uuid

ROOT = Path(__file__).resolve().parent


def request(route, body=None):
    origin = os.environ['BRIDGE_API'].rstrip('/')
    if not re.fullmatch(r'https://[\w.-]+(?::\d+)?|http://(?:127\.0\.0\.1|localhost):\d+', origin):
        raise ValueError('Set BRIDGE_API to the HTTPS origin of Bridge Cloud')
    req = urllib.request.Request(origin + '/api/v1/admin/ios/' + route,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={'Content-Type': 'application/json'})
    req.add_unredirected_header('Authorization', 'Bearer ' + os.environ['BRIDGE_ADMIN_TOKEN'])
    with urllib.request.urlopen(req, timeout=60) as response:
        return json.load(response)


def sign(profile_path, publish):
    profile = plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', profile_path]))
    team = profile['TeamIdentifier'][0]
    ent = profile['Entitlements']
    bundle = ent['application-identifier'].split('.', 1)[1]
    if not re.fullmatch(r'com\.copilotbridge\.remote(?:\.[A-Za-z0-9-]+)?', bundle):
        raise ValueError('Select an explicit Bridge provisioning profile')
    expires = profile['ExpirationDate']
    devices = profile.get('ProvisionedDevices', [])
    if not devices or expires <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None):
        raise ValueError('Missing devices or expired provisioning profile')
    identities = subprocess.check_output(['security', 'find-identity', '-v', '-p', 'codesigning'], text=True)
    fingerprints = [hashlib.sha1(cert).hexdigest().upper() for cert in profile['DeveloperCertificates']]
    identity = next((fp for fp in fingerprints if fp in identities), None)
    if not identity:
        raise ValueError('No matching signing identity in Keychain')
    output = ROOT / 'build/beta'
    output.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=output) as tmp:
        folder = Path(tmp)
        app = folder / 'Payload/Bridge.app'
        shutil.copytree(ROOT / 'build/device/Payload/Bridge.app', app)
        info = plistlib.loads((app / 'Info.plist').read_bytes())
        info['CFBundleIdentifier'] = bundle
        info['BridgeWindowsBeta'] = True
        (app / 'Info.plist').write_bytes(plistlib.dumps(info))
        shutil.copyfile(profile_path, app / 'embedded.mobileprovision')
        keys = ['application-identifier', 'com.apple.developer.team-identifier', 'get-task-allow']
        rights = {key: ent[key] for key in keys if key in ent}
        rights['keychain-access-groups'] = [ent['application-identifier']]
        plist = folder / 'entitlements.plist'
        plist.write_bytes(plistlib.dumps(rights))
        subprocess.run(['codesign', '--force', '--sign', identity, '--entitlements', plist,
                        '--generate-entitlement-der', app], check=True)
        subprocess.run(['codesign', '--verify', '--strict', '--deep', app], check=True)
        archive = folder / 'Bridge.ipa'
        with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as ipa:
            for file in app.rglob('*'):
                if file.is_file():
                    ipa.write(file, file.relative_to(folder))
        binary = archive.read_bytes()
        digest = hashlib.sha256(binary).hexdigest()
        build = int(info['CFBundleVersion'])
        target = output / f'Bridge-{team}-{build}-{digest[:16]}.ipa'
        archive.replace(target)
        print(f'{target.name} · {len(devices)} device(s) · expires {expires} UTC')
        if publish:
            result = request('publish', dict(team=team, bundle=bundle, devices=devices, build=build,
                             version=info['CFBundleShortVersionString'], expiresAt=expires.isoformat()+'Z',
                             ipa=base64.b64encode(binary).decode()))
            if result['sha256'] != digest:
                raise ValueError('Uploaded artifact mismatch')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('list')
    decision = commands.add_parser('decide')
    decision.add_argument('application')
    decision.add_argument('team', help='Team ID or revoke')
    signing = commands.add_parser('sign')
    signing.add_argument('profiles', nargs='+', type=Path)
    signing.add_argument('--publish', action='store_true')
    args = parser.parse_args()
    if args.command == 'list':
        print(json.dumps(request('applications'), indent=2))
    elif args.command == 'decide':
        print(request('decision', dict(id=args.application, team=None if args.team == 'revoke' else args.team)))
    else:
        for path in args.profiles:
            trace = str(uuid.uuid4())
            def log(result, detail=''):
                if args.publish:
                    try:
                        request('sign-log', dict(trace=trace, result=result, detail=detail))
                    except Exception as error:
                        print('Sign log upload failed:', type(error).__name__)
            log('start')
            try:
                sign(path, args.publish)
            except Exception as error:
                log('error', type(error).__name__)
                raise
            log('ok')
