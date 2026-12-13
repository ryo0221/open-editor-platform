// Exclusively for the local Miniflare test. Synthetic consent, no public routes.
import { ProductStore } from './product-store.mjs';
import { server, issuer, resource, unavailable } from './oauth-storage.mjs';
const { Request, Response, URL, URLSearchParams } = globalThis;
const callback = 'https://client.example/return';
function reply(data) {
  return data === unavailable
    ? Response.json({ error: 'revocation-pending' }, { status: 503 })
    : Response.json(data);
}
export class TestIssuer extends ProductStore {
  async fetch(request) {
    const { action, args, subject } = await request.json();
    // Trusted test driver supplies the simulated verified identity. Never
    // derive it from public request data in a deployed Host.
    if (action === 'finish' || action === 'lookup') {
      if (args.job.subject !== subject) return new Response(null, { status: 403 });
      return reply(
        await (action === 'finish'
          ? this.finish(args.job, args.measurement)
          : this.lookup(args.job)),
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
      subject,
      async (env, ctx) => {
        const api = server.getOAuthApi(env);
        const epoch = () =>
          this.env.DB.prepare(
            'SELECT epoch FROM identity WHERE id=? AND NOT EXISTS (SELECT 1 FROM identity_hold WHERE subject=identity.id)',
          )
            .bind(subject)
            .first('epoch');
        const current = async (token) => {
          const auth = await server.validateToken(resource, token, env);
          return auth && auth.userId === subject && auth.props.identityEpoch === (await epoch())
            ? auth
            : null;
        };
        if (action === 'issue') {
          // This internal driver simulates prior login and consent.
          const identityEpoch = await epoch();
          if (!identityEpoch || identityEpoch !== args.loginEpoch) return null;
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
            userId: subject,
            scope: ['oep:read', 'oep:prepare'],
            metadata: { delegation },
            props: { identityEpoch, productEpoch: 1, delegation },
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
          if (access_token && !(await current(access_token)))
            return { status: 400, error: 'invalid_grant', paused };
          return { status: res.status, token: access_token, error, paused };
        }
        if (action === 'principal' || action === 'valid') {
          const auth = await current(args.token);
          if (action === 'valid') return !!auth;
          if (!auth?.scope.includes('oep:prepare')) return null;
          return { ...auth.props, subject: auth.userId, product: 'oep', expiresAt: auth.expiresAt };
        }
        if (action === 'revoke') {
          const { items } = await api.listUserGrants(subject);
          for (const g of items) await api.revokeGrant(g.id, subject);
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
