// Exclusively for the local Miniflare test. Synthetic consent, no public routes.
import { OAuthAuthorizationServer } from '@cloudflare/workers-oauth-provider';
import { snapshot, publish } from './publication.mjs';
import { ProductStore } from './product-store.mjs';
import { generations } from './token-policy.mjs';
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
    if (action === 'snapshot' || action === 'publish') {
      return reply(
        await this.guarded(subject, async () => {
          if (action === 'snapshot')
            return snapshot(this.env.DB, subject, await this.proposalDeadlines(subject));
          const deadline =
            args.author?.role === 'agent'
              ? (await this.proposalDeadlines(subject)).get(args.author.id)
              : undefined;
          return publish(this.env.DB, subject, args, deadline);
        }),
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
      async (env, exchange) => {
        const api = server.getOAuthApi(env);
        const current = async (token) => {
          const auth = await server.validateToken(resource, token, env);
          return (await env.current(auth)) ? auth : null;
        };
        if (action === 'issue') {
          // This internal driver simulates prior login and consent.
          const { identityEpoch, productEpoch } = (await generations(this.env.DB, subject)) ?? {};
          if (!identityEpoch || identityEpoch !== args.loginEpoch) return null;
          const { clientId } = await api.createClient({
            redirectUris: [callback],
            clientName: 'test',
            tokenEndpointAuthMethod: 'none',
          });
          const scope = args.scope ?? ['oep:read', 'oep:prepare'];
          const params = new URLSearchParams({
            client_id: clientId,
            redirect_uri: callback,
            response_type: 'code',
            scope: scope.join(' '),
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
            scope,
            metadata: { delegation },
            props: {
              identityEpoch,
              productEpoch,
              delegation,
              artifacts: args.artifacts ?? [],
              offline: args.offline === true,
            },
          });
          return { clientId, delegation, code: new URL(auth.redirectTo).searchParams.get('code') };
        }
        if (action === 'seedRefresh') {
          // Test only: simulate a grant issued under a different provider default.
          // Only redeem codes here. Refreshes always use the actual issuer below.
          const seed = new OAuthAuthorizationServer({
            issuer,
            resources: [resource],
            clientIdMetadataDocumentEnabled: false,
            scopesSupported: ['oep:read', 'oep:prepare', 'oep:create'],
            accessTokenTTL: 300,
            refreshTokenTTL: 3600,
          });
          const res = await seed.fetch(
            new Request(issuer + '/oauth/token', {
              method: 'POST',
              body: new URLSearchParams({
                client_id: args.clientId,
                grant_type: 'authorization_code',
                code: args.code,
                code_verifier: args.verifier,
                redirect_uri: callback,
                resource,
              }),
            }),
            env,
            this.ctx,
          );
          const { access_token: token, refresh_token: refresh } = await res.json();
          return { token, refresh };
        }
        if (action === 'exchange' || action === 'refresh') {
          const fields =
            action === 'exchange'
              ? {
                  code: args.code,
                  code_verifier: args.verifier,
                  grant_type: 'authorization_code',
                  redirect_uri: callback,
                }
              : { grant_type: 'refresh_token', refresh_token: args.refresh };
          const result = await exchange({ client_id: args.clientId, ...fields });
          if (result.token && !(await current(result.token)))
            return { status: 400, error: 'invalid_grant', paused };
          return { ...result, paused };
        }
        if (action === 'reader') {
          if (args.resource !== resource) return null;
          const auth = await current(args.token);
          if (!auth?.scope.includes('oep:read')) return null;
          const { delegation, artifacts, identityEpoch, productEpoch } = auth.props;
          if (!Array.isArray(artifacts) || !artifacts.every((id) => typeof id === 'string'))
            return null;
          // Only an activated delegation can read. Resolve the current owner
          // and intersect with the consented IDs, never a client-supplied list.
          const row = await this.env.DB.prepare(
            `
            SELECT g.subject AS owner, (SELECT json_group_array(a.id) FROM artifact a
              WHERE a.owner=g.subject AND a.product=g.product
              AND (a.id IN (SELECT value FROM json_each(?)) OR EXISTS (
                SELECT 1 FROM host_event h WHERE h.subject=g.subject AND h.action='create'
                AND h.actor='agent/'||g.id AND h.artifact=a.id))) AS ids
            FROM access_grant g JOIN identity i ON i.id=g.subject
            JOIN entitlement e ON e.subject=g.subject AND e.product=g.product
            WHERE g.id=? AND g.subject=? AND g.product='oep' AND g.active=1
              AND i.epoch=? AND e.epoch=? AND e.enabled=1
              AND NOT EXISTS(SELECT 1 FROM identity_hold WHERE subject=g.subject)`,
          )
            .bind(JSON.stringify(artifacts), delegation, subject, identityEpoch, productEpoch)
            .first();
          return (
            row && {
              id: delegation,
              owner: row.owner,
              role: 'agent',
              identityEpoch,
              productEpoch,
              create: auth.scope.includes('oep:create'),
              prepare: auth.scope.includes('oep:prepare'),
              scope: JSON.parse(row.ids).sort(),
              expires: auth.expiresAt * 1000,
            }
          );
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
      args.pause ? pause : undefined,
    );
    return reply(data);
  }
}
export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
};
