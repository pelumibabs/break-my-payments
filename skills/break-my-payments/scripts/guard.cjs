// Loaded into Node apps before their own code (NODE_OPTIONS=--require).
// 1. Calls written for api.stripe.com or api.paystack.co go to the fake provider.
// 2. Any other connection that leaves this machine is refused.
// It covers http, https, tls, net and fetch. It does not cover native add-ons,
// which is why the system-level block is used whenever there is one.
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { syncBuiltinESMExports } = require('node:module');

const PROVIDERS = new Set(['api.stripe.com', 'api.paystack.co']);
const fake = process.env.BMP_PROVIDER_URL && new URL(process.env.BMP_PROVIDER_URL);
const note = (line) => { try { if (process.env.BMP_GUARD_LOG) fs.appendFileSync(process.env.BMP_GUARD_LOG, line + '\n'); } catch {} };

if (fake) {
  const realHttps = { request: https.request };
  const request = (...args) => {
    const callback = typeof args.at(-1) === 'function' ? args.pop() : undefined;
    const url = typeof args[0] === 'string' || args[0] instanceof URL ? new URL(args.shift()) : null;
    const options = args[0] ?? {};
    const host = url?.hostname ?? options.hostname ?? options.host;
    if (!PROVIDERS.has(host)) return realHttps.request(...(url ? [url] : []), options, ...(callback ? [callback] : []));
    note(`redirected ${host}`);
    const { agent, servername, ...rest } = options;
    return http.request({ ...rest, path: options.path ?? url.pathname + url.search,
      protocol: 'http:', host: fake.hostname, hostname: fake.hostname, port: fake.port }, callback);
  };
  https.request = request;
  https.get = (...args) => { const req = request(...args); req.end(); return req; };

  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, 'http://localhost');
    if (!PROVIDERS.has(url.hostname)) return realFetch(input, init);
    note(`redirected ${url.hostname}`);
    const target = fake.origin + url.pathname + url.search;
    return input instanceof Request ? realFetch(new Request(target, input), init) : realFetch(target, init);
  };
}

const isLocal = (host) => host == null || host === '' || host === 'localhost' || host === '127.0.0.1' || host === '::1';
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  // net.connect() passes its arguments on as one already-sorted array.
  const list = Array.isArray(args[0]) ? args[0] : args;
  const options = typeof list[0] === 'object' ? list[0] : { port: list[0], host: typeof list[1] === 'string' ? list[1] : undefined };
  if (options.path || isLocal(options.host)) return realConnect.apply(this, args);
  note(`blocked ${options.host}`);
  process.nextTick(() => this.destroy(Object.assign(new Error('Blocked by Break My Payments: this call would leave your machine'), { code: 'EBLOCKED' })));
  return this;
};

const realListen = net.Server.prototype.listen;
net.Server.prototype.listen = function listen(...args) {
  this.once('listening', () => { const address = this.address(); if (address?.port) note(`listening ${address.port}`); });
  return realListen.apply(this, args);
};
syncBuiltinESMExports();
