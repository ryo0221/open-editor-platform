// Exclusively for the local Miniflare test. Synthetic consent, no public routes.
import { finish, lookup } from './product-store.mjs';
import { Authorization, server, issuer, resource, unavailable } from './oauth-storage.mjs';
const { Request, Response, URL, URLSearchParams } = globalThis;
const callback = 'https://client.example/return';
function reply(data) {
  return data === unavailable
    ? Response.json({ error: 'revocation-pending' }, { status: 503 })
    : Response.json(data);
}
export class TestIssuer extends Authorization {
  async fetch(request) {
    const { action, args } = await request.json();
    // Test harness only. An in-flight job can already hold an old principal.
    // Serialize both lookup and final save with revocation, even after restart.
    if (action === 'finish' || action === 'lookup') {
      if (args.job.subject !== 'synthetic' || args.job.product !== 'oep')
        throw Error('wrong issuer');
      return reply(
        await this.guarded(() =>
          action === 'finish'
            ? finish(this.env.DB, args.job, args.measurement)
            : lookup(this.env.DB, args.job),
        ),
      );
    }
    let paused = false;
    const pause = async (key) => {
      if (!paused && key.startsWith('grant:')) {
        paused = true;
        await globalThis.scheduler.wait(160);
      }
    };
    const data = await this.transact(
      'synthetic',
      async (env, ctx) => {
        const api = server.getOAuthApi(env);
        if (action === 'issue') {
          const { clientId } = await api.createClient({
            redirectUris: [callback],
            clientName: 'test',
            tokenEndpointAuthMethod: 'none',
          });
          const params = new URLSearchParams({
            client_id: clientId,
            redirect_uri: callback,
            response_type: 'code',
            scope: 'oep:read oep:prepare',
            resource,
            state: 'test-state',
            code_challenge_method: 'S256',
            code_challenge: args.challenge,
          });
          const req = await api.parseAuthRequest(new Request(issuer + '/authorize?' + params));
          const delegation = globalThis.crypto.randomUUID();
          const auth = await api.completeAuthorization({
            request: req,
            userId: 'synthetic',
            scope: ['oep:read', 'oep:prepare'],
            metadata: { delegation },
            props: { identityEpoch: 1, productEpoch: 1, delegation },
          });
          return { clientId, code: new URL(auth.redirectTo).searchParams.get('code') };
        }
        if (action === 'exchange') {
          const res = await server.fetch(
            new Request(issuer + '/oauth/token', {
              method: 'POST',
              body: new URLSearchParams({
                client_id: args.clientId,
                code: args.code,
                code_verifier: args.verifier,
                resource,
                grant_type: 'authorization_code',
                redirect_uri: callback,
              }),
            }),
            env,
            ctx,
          );
          const { access_token, error } = await res.json();
          return { status: res.status, token: access_token, error, paused };
        }
        if (action === 'principal') {
          const auth = await server.validateToken(resource, args.token, env);
          if (!auth || !auth.scope.includes('oep:prepare')) return null;
          return { ...auth.props, subject: auth.userId, product: 'oep', expiresAt: auth.expiresAt };
        }
        if (action === 'valid') return !!(await server.validateToken(resource, args.token, env));
        if (action === 'revoke') {
          const { items } = await api.listUserGrants('synthetic');
          for (const g of items) await api.revokeGrant(g.id, 'synthetic');
          return items.length;
        }
        throw Error('unknown fixture');
      },
      action === 'exchange' && args.pause ? pause : undefined,
    );
    return reply(data);
  }
}
export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
};
