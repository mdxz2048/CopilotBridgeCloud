"""Private mTLS endpoint for the Mac enrollment service. Never log enrollment data."""
import http.server, json, os, ssl, subprocess, pathlib, threading, re, time
from concurrent.futures import ThreadPoolExecutor

ROOT = pathlib.Path("/var/lib/bridge-broker")
lock = threading.Lock()
def hs(*args):
    p = subprocess.run(["/usr/local/bin/bridge-headscale","-c","/etc/bridge-net/config.yaml",*args,"-o","json"],
                       capture_output=True,timeout=8,check=True)
    return json.loads(p.stdout or b"null")

def handle(action, data):
    bid = data["binding"]
    if not re.fullmatch("[0-9a-f-]{36}",bid): raise ValueError()
    record=ROOT / bid
    if action=="issue":
        if record.exists(): raise ValueError()
        key=hs("preauthkeys","create","--ephemeral","--tags","tag:probe","--expiration","3m")
        record.write_text(str(key["id"]))
        return {"id":str(key["id"]), "key":key["key"]}
    if not record.exists():
        if action=="revoke":return {"ok":True}
        raise ValueError()
    kid=record.read_text().strip()
    if not kid.isdigit(): raise ValueError()
    def nodes():
        return [n for n in (hs("nodes","list") or []) if str((n.get("pre_auth_key") or {}).get("id"))==kid
                and n.get("tags")==["tag:probe"]]
    if action=="verify":
        return {"ok":any(str(n["id"])==data.get("node") for n in nodes()),"id":kid}
    if action=="revoke":
        keys=hs("preauthkeys","list") or []
        if any(str(k["id"])==kid and not k.get("used") for k in keys):
            hs("preauthkeys","expire","--id",kid)
        for n in nodes():
            hs("nodes","delete","--identifier",str(n["id"]),"--force")
        if nodes(): raise ValueError()
        record.unlink()
        return {"ok":True}
    raise ValueError()

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        try:
            length=int(self.headers["Content-Length"])
            if self.path not in ("/issue","/verify","/revoke") or not 0<length<=1024:raise ValueError()
            data=json.loads(self.rfile.read(length))
            with lock: result=handle(self.path[1:],data)
            body=json.dumps(result).encode()
        except Exception as e:
            print("request rejected",type(e).__name__,flush=True)
            self.send_error(503);return
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Length",str(len(body)))
        self.end_headers()
        self.wfile.write(body)

if __name__=="__main__":
    tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version=ssl.TLSVersion.TLSv1_3
    tls.load_cert_chain("/etc/bridge-broker/broker.crt","/etc/bridge-broker/broker.key")
    tls.load_verify_locations("/etc/bridge-broker/mac-ca.crt")
    tls.verify_mode=ssl.CERT_REQUIRED
    class Server(http.server.ThreadingHTTPServer):
        def get_request(self):
            sock,addr=super().get_request()
            sock.settimeout(5)
            if addr[0]!=os.environ["MAC_ADDR"]:
                sock.close()
                raise OSError()
            return tls.wrap_socket(sock,server_side=True),addr
    Server((os.environ["BROKER_ADDR"],9445),Handler).serve_forever()
