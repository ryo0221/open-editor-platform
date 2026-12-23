import { execFile } from 'node:child_process';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../fem-mesher/round-auto.py', import.meta.url));
export function roundingHost() {
  let busy = false;
  return {
    name: 'simp-rounding',
    apply: 'serve',
    configureServer(server) {
      if (process.env.SIMP_ROUND_HOST !== '1') return;
      server.middlewares.use('/__simp-round', async (req, res) => {
        const fail = (code, message) => {
          res.statusCode = code;
          res.end(JSON.stringify({ error: message }));
        };
        res.setHeader('Content-Type', 'application/json');
        if (
          req.method !== 'POST' ||
          req.headers['content-type'] !== 'application/json' ||
          !['http', 'https'].some((p) => req.headers.origin === p + '://' + req.headers.host) ||
          !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
        )
          return fail(403, 'ローカル専用です');
        if (busy) return fail(409, '別の計算が実行中です');
        const chunks = [];
        let size = 0;
        try {
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 1500000) return fail(413, '入力サイズ上限');
            chunks.push(chunk);
          }
          if (busy) return fail(409, '別の計算が実行中です');
          busy = true;
          const child = execFile(
            'python3',
            [script],
            {
              timeout: 90000,
              maxBuffer: 12000000,
              env: { ...process.env, OPENBLAS_NUM_THREADS: '1' },
            },
            (err, stdout) => {
              busy = false;
              if (err) return fail(422, 'CadQuery の環境、形状または計算上限を確認してください');
              res.end(stdout);
            },
          );
          res.on('close', () => {
            if (!res.writableEnded) child.kill();
          });
          child.stdin.on('error', () => {
            /* execFile reports early exit */
          });
          child.stdin.end(Buffer.concat(chunks));
        } catch {
          fail(400, '入力を確認してください');
        }
      });
    },
  };
}
