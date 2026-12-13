// Exclusively for the in-memory Miniflare test. Synthetic consent, no public routes.
import { Authorization, server, issuer, resource } from './oauth-storage.mjs';
const { Request, Response, URL, URLSearchParams } = globalThis;
const callback = 'https://client.example/return';
export class TestIssuer extends Authorization {
  async fetch(request) {
    const { action, args } = await request.json();
    const data = await this.transact(async (env, ctx) => {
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
        const auth = await api.completeAuthorization({
          request: req,
          userId: 'synthetic',
          scope: ['oep:read', 'oep:prepare'],
          metadata: {},
          props: { identityEpoch: 1, productEpoch: 1, delegation: globalThis.crypto.randomUUID() },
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
        return { status: res.status, token: access_token, error };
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
    });
    return Response.json(data);
  }
}
export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
};
