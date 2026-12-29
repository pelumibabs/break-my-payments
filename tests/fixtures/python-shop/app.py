# A bookshop in Python with SQLite. It checks webhook signatures and sets its own
# price, but a double click pays twice and a repeated webhook delivers again.
# With NO_WEBHOOK=1 it delivers straight after the charge, and answers a failed
# payment with a redirect and "please try again", as many real shops do.
# With SOLD_OUT=<amount> it refunds that much when a payment arrives, instead of delivering.
import hashlib, hmac, json, os, re, secrets, sqlite3, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PRICE = 1299
NO_WEBHOOK = os.environ.get("NO_WEBHOOK")
SOLD_OUT = os.environ.get("SOLD_OUT")
SESSIONS = {}

def db():
    con = sqlite3.connect(os.environ["DATABASE"], timeout=10)
    con.execute("CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, status TEXT, intent TEXT)")
    con.execute("CREATE TABLE IF NOT EXISTS downloads(order_id INTEGER)")
    return con

def stripe(path, fields):
    req = urllib.request.Request(os.environ["STRIPE_BASE"] + path, urllib.parse.urlencode(fields).encode(),
                                 {"Authorization": "Bearer " + os.environ["STRIPE_KEY"]})
    return json.load(urllib.request.urlopen(req))

def buy():
    with db() as con:
        order_id = con.execute("INSERT INTO orders(status) VALUES('pending')").lastrowid
    intent = stripe("/v1/payment_intents", {"amount": PRICE, "currency": "gbp", "confirm": "true",
                                            "payment_method": "pm_card_visa", "metadata[order]": order_id})
    with db() as con:
        con.execute("UPDATE orders SET intent=? WHERE id=?", (intent["id"], order_id))
        if NO_WEBHOOK:
            con.execute("INSERT INTO downloads VALUES(?)", (order_id,))
    return order_id

def signed(raw, header):
    at = re.search(r"t=(\d+)", header or "")
    if not at:
        return False
    want = hmac.new(os.environ["WEBHOOK_SECRET"].encode(), at[1].encode() + b"." + raw, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(want, v) for v in re.findall(r"v1=(\w+)", header))

class App(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def reply(self, status, body="", headers={}):
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body.encode())

    def do_GET(self):
        sid, token = secrets.token_hex(8), secrets.token_hex(8)
        SESSIONS[sid] = token
        self.reply(200, f"<form method=post action=/buy><input name=token value={token}></form>", {"Set-Cookie": f"sid={sid}; Path=/"})

    def do_POST(self):
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        if self.path == "/buy":
            form = urllib.parse.parse_qs(raw.decode())
            sid = re.search(r"sid=(\w+)", self.headers.get("Cookie", ""))
            if not sid or SESSIONS.get(sid[1]) != form.get("token", [""])[0]:
                return self.reply(403, "bad token")
            try:
                return self.reply(302, headers={"Location": f"/orders/{buy()}"})
            except Exception:
                if NO_WEBHOOK:
                    return self.reply(302, headers={"Location": "/?message=please+try+again"})
                return self.reply(500, "payment failed")
        if not signed(raw, self.headers.get("Stripe-Signature")):
            return self.reply(400, "bad signature")
        event = json.loads(raw)
        if event["type"] == "payment_intent.succeeded":
            order_id = event["data"]["object"]["metadata"]["order"]
            if SOLD_OUT:
                stripe("/v1/refunds", {"payment_intent": event["data"]["object"]["id"], "amount": SOLD_OUT})
                return self.reply(200, "refunded")
            with db() as con:
                con.execute("UPDATE orders SET status='paid' WHERE id=?", (order_id,))
                con.execute("INSERT INTO downloads VALUES(?)", (order_id,))
        self.reply(200, "ok")

db()
ThreadingHTTPServer(("127.0.0.1", int(os.environ["PORT"])), App).serve_forever()
