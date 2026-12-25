import {
  defaultFaceLabels,
  type DesignProposer,
  type FaceLabels,
  type ProposerInput,
  type RequirementExtractor,
} from '@editor-platform/simulation-core';

/**
 * The Playground's side of its design AI service (execution-design.md §6.2, U1): the one way
 * both the requirement reader and the proposer reach a model. The service runs on the Host's
 * server (scripts/dev/design-ai-host.mjs) with the model and its key; this module sends a task
 * with its data and passes the answer on as data that is not trusted. What comes back is
 * checked by `parseRequirementDraft` and `validateProposal` like any other reader's or
 * proposer's output.
 */
export const designAiEndpoint = '/__design-ai';

export type DesignAiStatus =
  | { available: true; kind: 'ai' | 'recorded'; provider: string; model: string }
  | { available: false; reason: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const label = (v: unknown) =>
  typeof v === 'string' && /^[\p{L}\p{N}_.:/@ -]{1,80}$/u.test(v) ? v : undefined;

/** What the service says of itself. Anything else than a well-formed answer is "none". */
export function readDesignAiStatus(raw: unknown): DesignAiStatus {
  if (!isRecord(raw)) return { available: false, reason: 'no-service' };
  const provider = label(raw.provider);
  const model = label(raw.model);
  if (raw.available === true && (raw.kind === 'ai' || raw.kind === 'recorded') && provider && model)
    return { available: true, kind: raw.kind, provider, model };
  return { available: false, reason: label(raw.reason) ?? 'no-service' };
}

export interface DesignAiClient {
  status(signal?: AbortSignal): Promise<DesignAiStatus>;
  /** The model's answer to a task. Throws `Error('design-ai-<code>')` when there is none. */
  complete(task: 'extract' | 'propose', input: unknown, signal?: AbortSignal): Promise<unknown>;
}

export function designAiClient(
  fetcher: typeof fetch = (...args) => fetch(...args),
  endpoint = designAiEndpoint,
): DesignAiClient {
  return {
    async status(signal) {
      try {
        const response = await fetcher(`${endpoint}/status`, { signal });
        // A static build answers this path with a page or a 404: there is no service.
        if (!response.ok || !response.headers.get('content-type')?.includes('json'))
          return { available: false, reason: 'no-service' };
        return readDesignAiStatus(await response.json());
      } catch {
        return { available: false, reason: 'no-service' };
      }
    },
    async complete(task, input, signal) {
      const response = await fetcher(`${endpoint}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task, input }),
        signal,
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      if (!response.ok || !isRecord(body) || !('output' in body)) {
        const code = isRecord(body) ? (label(body.code) ?? label(body.error)) : undefined;
        throw Error(`design-ai-${code ?? response.status}`);
      }
      return body.output;
    },
  };
}

const points = (s: string) => Array.from(s);
/**
 * Where `quote` stands in `text`, in code points, when it stands there exactly once. A quote
 * that is not in the text, or is there twice, gives no place: the item is then left for the
 * user (`parseRequirementDraft` lists it as open).
 */
export function quoteSpan(text: string, quote: unknown): [number, number] | undefined {
  if (typeof quote !== 'string' || !quote) return undefined;
  const first = text.indexOf(quote);
  if (first < 0 || text.indexOf(quote, first + 1) >= 0) return undefined;
  const from = points(text.slice(0, first)).length;
  return [from, from + points(quote).length];
}

/**
 * The service's answer to `extract` as the raw draft `parseRequirementDraft` reads: each
 * `quote` becomes the span it has in the text. Nothing is corrected here; what does not have
 * this shape is passed on as it is and refused there.
 */
export function quotedRequirementDraft(text: string, raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const placed = (item: unknown): unknown => {
    if (!isRecord(item)) return item;
    const { quote, ...rest } = item;
    const span = quoteSpan(text, quote);
    return span ? { ...rest, span } : rest;
  };
  const each = (v: unknown, map: (item: unknown) => unknown) => (Array.isArray(v) ? v.map(map) : v);
  const out: Record<string, unknown> = { ...raw };
  // An objective is a statement, not a number the text is read again for: without a place in
  // the text there is nothing to hold it to, so it is left for the user.
  if ('objective' in raw)
    out.objective =
      isRecord(raw.objective) && !quoteSpan(text, raw.objective.quote)
        ? null
        : placed(raw.objective);
  if ('constraints' in raw) out.constraints = each(raw.constraints, placed);
  if ('loads' in raw)
    out.loads = each(raw.loads, (l) => {
      const load = placed(l);
      if (!isRecord(load) || !isRecord(load.direction)) return load;
      const { x, y, z } = load.direction;
      return { ...load, direction: [x, y, z] };
    });
  if ('fixtures' in raw)
    out.fixtures = each(raw.fixtures, (f) => {
      const fixture = placed(f);
      return isRecord(fixture) ? { ...fixture, kind: 'fixed' } : fixture;
    });
  if (isRecord(raw.material)) {
    const material: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw.material))
      if (value !== null) material[key] = isRecord(value) ? placed(value) : value;
    out.material = material;
  }
  return out;
}

/** The requirement reader that asks the service. */
export function aiRequirementExtractor(
  client: DesignAiClient,
  labels: FaceLabels = defaultFaceLabels,
): RequirementExtractor {
  return async (text) =>
    quotedRequirementDraft(text, await client.complete('extract', { text, roles: labels }));
}

/**
 * The service's answer to `propose` as the proposal `validateProposal` reads. The unmet
 * constraints are the parent's own, as measured: they are taken from the input, not from the
 * model. A prediction the model left empty is left out.
 */
export function measuredProposal(input: ProposerInput, raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const out: Record<string, unknown> = { ...raw };
  const parent = input.generations.find((g) => g.id === raw.parent);
  if (parent?.unmet) out.unmet = [...parent.unmet];
  if (isRecord(raw.predicted))
    out.predicted = Object.fromEntries(Object.entries(raw.predicted).filter(([, v]) => v !== null));
  return out;
}

/** The proposer that asks the service. */
export function aiDesignProposer(client: DesignAiClient): DesignProposer {
  return async (input, signal) =>
    measuredProposal(input, await client.complete('propose', input, signal));
}

/**
 * The name a record keeps for what answered: `recorded:<name>` for a replay, so it is told
 * from a model's answer wherever the record is read.
 */
export const designAiName = (status: Extract<DesignAiStatus, { available: true }>) =>
  status.kind === 'recorded' ? `recorded:${status.model}` : `ai:${status.provider}/${status.model}`;

const unavailable: Record<string, string> = {
  'no-key': 'AI を呼ぶサービスに鍵が設定されていません。',
  'no-sdk': 'AI を呼ぶサービスの部品がサーバーに入っていません。',
  'no-recording': '再生する記録をサーバーが読めません。',
  'unknown-provider': 'AI を呼ぶサービスの接続先の設定を読めません。',
};
/** Why the AI ways cannot be used here, as the panels say it. */
export const designAiUnavailableText = (status: Extract<DesignAiStatus, { available: false }>) =>
  unavailable[status.reason] ?? 'この Host に AI を呼ぶサービスが設定されていないので使えません。';

/** How the service's way is named in a list of ways: a replay never reads as an AI. */
export const designAiLabel = (status: Extract<DesignAiStatus, { available: true }>) =>
  status.kind === 'recorded'
    ? `記録の再生（AI を呼ばない。${status.model}）`
    : `AI（${status.model}）`;
