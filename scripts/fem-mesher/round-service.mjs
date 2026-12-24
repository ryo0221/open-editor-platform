// Private compute service. A trusted, authenticated reverse proxy supplies
// the public Origin unchanged. No files or commands are taken from the client.
import { createServer } from 'node:http';
import { URL } from 'node:url';
import process from 'node:process';
import { roundingHost } from '../dev/round-host.mjs';
import { femDevelopmentMesher } from '../dev/fem-mesher.mjs';

const origin = new URL(process.env.SIMP_ROUND_ORIGIN);
if (
  origin.origin !== process.env.SIMP_ROUND_ORIGIN ||
  (origin.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(origin.hostname))
)
  throw Error('Expected a fixed HTTPS origin');
const handlers = [];
const adapter = {
  middlewares: {
    use: (path, fn) =>
      handlers.push(
        typeof path === 'function'
          ? path
          : (req, res, next) => (req.url === path ? fn(req, res) : next()),
      ),
  },
};
process.env.SIMP_ROUND_HOST = '1';
roundingHost().configureServer(adapter);
if (process.env.FEM_MESHER_SERVICE === '1') femDevelopmentMesher().configureServer(adapter);
const server = createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  let i = 0;
  const next = () => {
    const handler = handlers[i++];
    if (handler) return handler(req, res, next);
    res.writeHead(404).end();
  };
  next();
});
server.requestTimeout = 15000;
server.listen(Number(process.env.SIMP_ROUND_PORT ?? 4198), '127.0.0.1');
