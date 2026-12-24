import { ResearchError } from './model';
import type { Segment } from './model';
import { researchLimits } from './shape';

const interviewer = new Set(['i', 'インタビュアー', 'interviewer']);
const timed = /^\[(?:(\d{1,3}):)?(\d{1,2}):([0-5]\d)\]\s*(.*)$/;
const spoken = /^([^:：]{1,60})[:：]\s*(.*)$/;

/**
 * Pasted text as segments: one `[time] speaker: text` per line, with the time optional. A line
 * without a speaker continues the one before it. Segments are numbered within the transcript.
 */
export function parseTranscript(source: string): Segment[] {
  const segments: Segment[] = [];
  const refuse = (line: number, reason: string): never => {
    throw new ResearchError(`記録 ${line}行目`, '', reason);
  };
  source
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
    .forEach((raw, i) => {
      const line = raw.trim();
      if (!line) return;
      const time = timed.exec(line);
      const rest = time ? time[4]! : line;
      const voice = spoken.exec(rest);
      const last = segments.at(-1);
      if (!time && !voice && last) {
        last.text += `\n${line}`;
        if (last.text.length > researchLimits.segmentText)
          refuse(i + 1, '1つの発言は20,000文字以下にしてください');
        return;
      }
      const label = voice ? voice[1]!.trim() : '';
      const text = voice ? voice[2]! : rest;
      let startMs: number | undefined;
      if (time) {
        const minutes = Number(time[2]);
        if (time[1] !== undefined && minutes > 59) refuse(i + 1, '時刻の分は59以下にしてください');
        startMs = ((Number(time[1] ?? 0) * 60 + minutes) * 60 + Number(time[3])) * 1000;
      }
      if (text.length > researchLimits.segmentText)
        refuse(i + 1, '1つの発言は20,000文字以下にしてください');
      if (segments.length >= researchLimits.segments)
        refuse(i + 1, '1つの記録の発言は5,000件以下にしてください');
      segments.push({
        id: `s${segments.length + 1}`,
        speaker: interviewer.has(label.toLowerCase()) ? 'interviewer' : 'participant',
        label,
        ...(startMs === undefined ? {} : { startMs }),
        text,
      });
    });
  if (!segments.length) throw new ResearchError('記録', '', '発言がありません');
  return segments;
}
