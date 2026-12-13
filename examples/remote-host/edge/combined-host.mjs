// Local driver composition only. Neither endpoint is bound to a socket.
import { URL } from 'node:url';
import { check } from '../isolation.mjs';
import { streamEndpoint } from '../read-mcp.mjs';
import { signer } from '../store.mjs';
import { workspace } from './workspace.mjs';
import { reviewWeb } from './review-web.mjs';

export function combinedHost({ call, db, account, secret, subject, beforePublish }) {
  const origin = 'https://review.example';
  const resource = 'https://mcp.example/mcp';
  const sign = signer(secret);
  // Only the trusted test driver fixes the issuer route. No caller controls
  // the subject, the author, the tool set, the session ID or the web origin.
  const dispatch = workspace({ call, origin, secret, inputs: { timeZone: 'UTC' }, beforePublish });
  const mcp = streamEndpoint({
    resource,
    sign,
    withWeb: true,
    verify: (args) => call('reader', args, 200, subject),
    tools(user) {
      const tools = new Set(['catalog', 'list', 'read', 'history', 'status']);
      if (user.prepare) tools.add('prepare');
      if (user.create) tools.add('create');
      return tools;
    },
    dispatch(user, action, args, signal) {
      check(user.role === 'agent', 'forbidden', 403);
      return dispatch(user, action, args, signal);
    },
  });
  check(new URL(resource).origin !== origin, 'invalid-origin');
  return { mcp, resource, origin, ...reviewWeb({ origin, db, account, sign, dispatch }) };
}
