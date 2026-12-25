import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
export const designAiEndpoint: string;
export interface DesignAiConnection {
  kind: 'ai' | 'recorded';
  provider: string;
  model: string;
  complete(
    request: { task: string; input: unknown; system: string; user: string; schema: unknown },
    signal?: AbortSignal,
  ): Promise<unknown>;
}
export function recordedConnection(recording: unknown): DesignAiConnection;
export function anthropicConnection(options: {
  client: unknown;
  format(schema: unknown): unknown;
  model: string;
  effort?: string;
}): DesignAiConnection;
export function designAiConnection(
  env?: Record<string, string | undefined>,
): Promise<{ connection?: DesignAiConnection; reason?: string }>;
export function createDesignAi(options: {
  connect():
    | Promise<{ connection?: DesignAiConnection; reason?: string }>
    | { connection?: DesignAiConnection; reason?: string };
  maxCalls?: number;
  bodyBytes?: number;
  /** The names this server may be opened under (default: this machine's own). */
  hosts?: string[];
}): { handle(req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> };
export function designAiHost(options?: { env?: Record<string, string | undefined> }): Plugin;
