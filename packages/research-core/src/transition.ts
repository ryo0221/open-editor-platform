import { currentTranscripts } from './analysis';
import type { ResearchContent } from './model';

/**
 * Rule K3: what one whole edit or proposal may not do, judged from its start and end only.
 * T1: new evidence quotes the current transcript. T3: a transcript stays while its interview does.
 */
export function researchTransitionProblems(
  before: ResearchContent,
  after: ResearchContent,
): string[] {
  const problems: string[] = [];
  const known = new Set(before.evidence.map((e) => e.id));
  const current = new Set([...currentTranscripts(after).values()].map((t) => t.id));
  for (const { id, source } of after.evidence)
    if (source.kind === 'segment' && !known.has(id) && !current.has(source.transcriptId))
      problems.push(
        `根拠 ${id}: 置き換えられた記録 ${source.transcriptId} には新しい根拠を作れません`,
      );
  const interviews = new Set(after.interviews.map((i) => i.id));
  const transcripts = new Set(after.transcripts.map((t) => t.id));
  for (const { id, interviewId } of before.transcripts)
    if (interviews.has(interviewId) && !transcripts.has(id))
      problems.push(`記録 ${id}: インタビューを残したまま記録だけを削除できません`);
  return problems;
}
