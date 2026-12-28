"""Capture the last reported network capabilities of the gateway and bound peers."""
import json
import subprocess
from pathlib import Path

REMOTE = """
import sqlite3, json, ipaddress, hashlib
fields = ('MappingVariesByDestIP','WorkingIPv6','WorkingUDP','OSHasIPv6',
          'HavePortMap','UPnP','PMP','PCP','PreferredDERP')
db = sqlite3.connect('file:/var/lib/bridge-net/db.sqlite?mode=ro', uri=True)
rows = []
for node, data, updated, endpoints in db.execute('select id,host_info,updated_at,endpoints from nodes where deleted_at is null and host_info is not null'):
    info = json.loads(data).get('NetInfo') or {}
    public = set()
    local = 0
    for ep in json.loads(endpoints or '[]') or []:
        try:
            ip = ipaddress.ip_address(ep.rsplit(':',1)[0])
        except ValueError:
            continue
        if ip.version == 4:
            if ip.is_global:
                public.add(hashlib.sha256(ep.encode()).hexdigest()[:16])
            else:
                local += 1
    rows.append(dict(node=str(node), updated=updated, network=dict(
        publicV4=sorted(public), privateV4Count=local, **{
        k:info[k] for k in fields if type(info.get(k)) in (bool,int)
    })))
print(json.dumps(rows))
"""
PSQL = ['/usr/local/bin/docker','exec','-i','ai-bridge-prod-postgres-1','sh','-c',
        'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"']


def execute(sql):
    subprocess.run(PSQL, input=sql, text=True, check=True, timeout=20)


PI = """
import json, subprocess
native = None
try:
    st = json.loads(subprocess.check_output(['tailscale','status','--json'],timeout=5))
    active = [p for p in (st.get('Peer') or {}).values() if p.get('Active')]
    native = dict(running=st.get('BackendState')=='Running', active=len(active),
                  directV4=sum(bool(p.get('CurAddr')) and p['CurAddr'].count(':')==1 for p in active))
except (ValueError,subprocess.SubprocessError,OSError):
    pass
logs = subprocess.run(['journalctl','--user','-u','bridge-gw','--since','5 minutes ago',
                       '-o','cat','--grep','^bridge-diagnostic ','-n','5000'],capture_output=True,text=True,timeout=6)
rows = []
for line in logs.stdout.splitlines():
    if line.startswith('bridge-diagnostic '):
        try:
            rows.append(json.loads(line.split(' ',1)[1]))
        except ValueError:
            pass
print(json.dumps([native,rows]))
"""


def gateway():
    output = subprocess.check_output([
        '/usr/bin/ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
        '-o','ConnectTimeout=6','192.168.0.100','python3 -'
    ], input=PI, text=True, timeout=20)
    native, rows = json.loads(output)
    data = json.dumps(rows).encode().hex()
    execute(f"""
    INSERT INTO network_diagnostics.gateway(device_id,node_id,measured_at,payload)
    SELECT b.device_id,b.stable_node_id,to_timestamp((item->>'end')::bigint/1000.0),item-'node'
    FROM jsonb_array_elements(convert_from(decode('{data}','hex'),'UTF8')::jsonb) item
    JOIN public.network_bindings b ON b.stable_node_id=item->>'node' AND b.status='BOUND'
    WHERE to_timestamp((item->>'end')::bigint/1000.0) BETWEEN greatest(b.created_at,now()-interval '7 days') AND now()+interval '1 minute'
    ON CONFLICT DO NOTHING;
    """)
    return native


def collect():
    execute("""
    DELETE FROM network_diagnostics.gateway WHERE measured_at < now()-interval '7 days';
    DELETE FROM network_diagnostics.events WHERE received_at < now()-interval '7 days';
    DELETE FROM network_diagnostics.snapshots WHERE sampled_at < now()-interval '7 days';
    """)
    try:
        native = gateway()
    except (ValueError, subprocess.SubprocessError, OSError):
        import sys
        print("Gateway diagnostics unavailable", file=sys.stderr)
        native = None
    output = subprocess.check_output([
        '/usr/bin/ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
        '-o','ConnectTimeout=8','-o','IdentitiesOnly=yes','-i',str(Path.home()/'.ssh/gcp_vm'),
        'mdxz@35.212.137.1','sudo -n python3 -'
    ], input=REMOTE, text=True, timeout=25)
    rows = json.loads(output)
    for row in rows:
        if row['node'] == '1':
            row['network']['native'] = native
    data = json.dumps(rows).encode().hex()
    execute(f"""
    INSERT INTO network_diagnostics.snapshots(node_id,device_id,source_updated_at,network)
    SELECT n.node,b.device_id,n.updated,n.network
    FROM jsonb_to_recordset(convert_from(decode('{data}','hex'),'UTF8')::jsonb)
         AS n(node text,updated timestamptz,network jsonb)
    LEFT JOIN public.network_bindings b ON b.stable_node_id=n.node AND b.status='BOUND'
    WHERE n.node='1' OR b.device_id IS NOT NULL
    ON CONFLICT DO NOTHING;
    """)


if __name__ == '__main__':
    collect()
