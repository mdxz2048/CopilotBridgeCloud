"""Run from a protected release directory on Mac. The production API remains untouched."""
import subprocess as sp, os, json, pathlib
root=pathlib.Path.cwd()
def docker(*args,**kw):
    return sp.check_output(['docker',*args],**kw).decode().strip()
def inspect(name):
    return json.loads(docker('inspect',name))[0]
prod=inspect('ai-bridge-prod-api-1')
caddy=inspect('ai-bridge-prod-caddy-1')
env=dict(e.split('=',1) for e in prod['Config']['Env'] if '=' in e)
safe={k:env[k] for k in ('DATABASE_URL','ACCESS_SECRET','PUBLIC_BASE_URL')}
# The API config module checks these values on load. No provider or refresh secrets are used.
safe.update(REFRESH_TOKEN_PEPPER=os.urandom(32).hex(),PROVIDER_MASTER_KEY=os.urandom(32).hex(),
            BROKER_ADDR=os.environ['BROKER_ADDR'],GATEWAY_ID=os.environ['GATEWAY_ID'],
            GATEWAY_IP=os.environ['GATEWAY_IP'],NETWORK_ENABLED='1')
base=['--network','ai-bridge-prod_default','--restart','unless-stopped','--cap-drop','ALL',
      '--security-opt','no-new-privileges','--log-opt','max-size=5m','--log-opt','max-file=2']
def mount(src,dest):
    return ['-v',str(root/src)+':'+dest+':ro']
if __name__=='__main__':
    files=mount('network-service.ts','/workspace/apps/api/src/network-service.ts')
    for name in ['network.ts','schema.ts','index.ts']:
        files+=mount('db/'+name,'/workspace/packages/db/src/'+name)
    files+=mount('control','/run/control')
    docker('run','-d','--name','bridge-network',*base,*files,
      *[f'--env={k}' for k in safe],'-w','/workspace/apps/api',prod['Image'],
      'node_modules/.bin/tsx','src/network-service.ts',env={**os.environ,**safe})
    docker('run','-d','--name','bridge-network-edge',*base,
      *mount('Caddyfile','/etc/caddy/Caddyfile'),*mount('edge','/run/edge'),
      '-p',os.environ['LAN_ADDR']+':9443:9443','-p',os.environ['MAC_ADDR']+':14882:14882',caddy['Image'])
    if 'bridge-uplink' not in docker('network','ls','--format','{{.Name}}').splitlines():
        docker('network','create','bridge-uplink')
    for name in ['bridge-network','bridge-network-edge']:
        docker('network','connect','bridge-uplink',name)
