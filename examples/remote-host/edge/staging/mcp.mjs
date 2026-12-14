import { worker, json, route, scopes, Response } from './common.mjs';
import { negotiate } from './apps.mjs';
import { streamEndpoint } from '../../stream.mjs';
import { check } from '../../failure.mjs';
export default worker('MCP', async (request, env, url) => {
  const resource = env.MCP_ORIGIN + '/mcp';
  if (
    request.method === 'GET' &&
    ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource'].includes(
      url.pathname,
    )
  )
    return json({
      resource,
      authorization_servers: [env.AUTH_ORIGIN],
      scopes_supported: scopes,
      bearer_methods_supported: ['header'],
    });
  // Per-request closure. Only the stream adapter parses the Authorization scheme.
  let bearer;
  async function call(action, args) {
    const subject = bearer.split('.')[0];
    const response = await route(env, subject, 'agent', { bearer, action, args });
    if (response.status === 401 && !action) return null;
    const data = await response.json();
    check(response.ok, data.error, response.status);
    return data;
  }
  const serve = streamEndpoint({
    resource,
    sign: JSON.stringify,
    withWeb: true,
    verify: ({ token }) => {
      bearer = token;
      return call(null);
    },
    tools(user) {
      const allowed = new Set(['catalog', 'list', 'read', 'history', 'status']);
      if (user.create) allowed.add('create');
      if (user.prepare) allowed.add('prepare');
      return allowed;
    },
    negotiate: (reader, body, request) => negotiate(env.WEB_ORIGIN, reader, body, request),
    dispatch: (_, name, args, _signal, preview) =>
      call(
        name,
        preview && (name === 'status' || name === 'read') ? { ...args, canvas: true } : args,
      ),
  });
  const response = await serve(request);
  if (response.status !== 401) return response;
  return new Response(null, {
    status: 401,
    headers: {
      'Cache-Control': 'no-store',
      'WWW-Authenticate':
        'Bearer resource_metadata="' +
        env.MCP_ORIGIN +
        '/.well-known/oauth-protected-resource/mcp"',
    },
  });
});
