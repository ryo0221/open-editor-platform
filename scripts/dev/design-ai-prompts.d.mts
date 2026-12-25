export function designAiRequest(
  task: unknown,
  input: unknown,
):
  | { ok: true; system: string; user: string; schema: Record<string, unknown> }
  | { ok: false; reason: string };
