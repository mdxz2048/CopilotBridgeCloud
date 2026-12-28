"""Capture the last reported network capabilities of the gateway and bound peers."""
import json
import subprocess
from pathlib import Path

REMOTE = """
import sqlite3, json
fields = ('MappingVariesByDestIP','WorkingIPv6','WorkingUDP','OSHasIPv6',
          'HavePortMap','UPnP','PMP','PCP','PreferredDERP')
db = sqlite3.connect('file:/var/lib/bridge-net/db.sqlite?mode=ro', uri=True)
rows = []
for node, data, updated in db.execute('select id,host_info,updated_at from nodes where deleted_at is null and host_info is not null'):
    info = json.loads(data).get('NetInfo') or {}
    rows.append(dict(node=str(node), updated=updated, network={
        k:info[k] for k in fields if type(info.get(k)) in (bool,int)
    }))
print(json.dumps(rows))
"""
PSQL = ['/usr/local/bin/docker','exec','-i','ai-bridge-prod-postgres-1','sh','-c',
        'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"']


def execute(sql):
    subprocess.run(PSQL, input=sql, text=True, check=True, timeout=20)


def collect():
    execute("""
    DELETE FROM network_diagnostics.events WHERE received_at < now()-interval '7 days';
    DELETE FROM network_diagnostics.snapshots WHERE sampled_at < now()-interval '7 days';
    """)
    output = subprocess.check_output([
        '/usr/bin/ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
        '-o','ConnectTimeout=8','-o','IdentitiesOnly=yes','-i',str(Path.home()/'.ssh/gcp_vm'),
        'mdxz@35.212.137.1','sudo -n python3 -'
    ], input=REMOTE, text=True, timeout=25)
    data = json.dumps(json.loads(output)).encode().hex()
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
