import {
  ReferenceError,
  svgReferenceProjection,
  type ReferenceAdapter,
} from '@editor-platform/artifact-references';
import { drawingSvg, textLines, type Drawing } from '@editor-platform/editor-core';
import {
  aggregate,
  aggregateReason,
  decimalText,
  findingReader,
  findingStates,
  missingCount,
  percentText,
  prioritizedActions,
  researchInvalidReason,
  type AggregateResult,
  type NamedView,
  type ResearchContent,
} from '@editor-platform/research-core';

const width = 800;
const margin = 20;
const ink = '#253044';

/** Drawings stacked from top to bottom on one page. */
class Page {
  private y = margin;
  private readonly drawings: Drawing[] = [];
  private add(drawing: Omit<Drawing, 'id'>) {
    this.drawings.push({ id: `research-${this.drawings.length}`, ...drawing });
  }
  text(text: string, fontSize = 15, bold = false) {
    const inner = width - 2 * margin;
    const height = textLines(text, inner, { fontSize, bold }).length * fontSize * 1.5 + 4;
    this.add({
      kind: 'text',
      bounds: { x: margin, y: this.y, width: inner, height },
      text,
      fill: ink,
      typography: { fontSize, bold, padding: 0 },
    });
    this.y += height + 6;
  }
  bars(rows: readonly { label: string; count: number; percent: number | null }[]) {
    const labelWidth = 220;
    for (const row of rows) {
      const lines = textLines(row.label, labelWidth, { fontSize: 14 }).length;
      const height = Math.max(30, lines * 14 * 1.5 + 4);
      const line = (x: number, w: number, text: string) =>
        this.add({
          kind: 'text',
          bounds: { x, y: this.y, width: w, height },
          text,
          fill: ink,
          typography: { fontSize: 14, padding: 0 },
        });
      line(margin, labelWidth, row.label);
      const bar = (w: number, fill: string) =>
        this.add({
          kind: 'shape',
          bounds: { x: 250, y: this.y + 3, width: w, height: 20 },
          text: '',
          fill,
          strokeWidth: 0,
        });
      bar(400, '#e8efeb');
      if (row.percent) bar(4 * row.percent, '#2b8876');
      line(665, 115, `${row.count}件 ${percentText(row.percent)}`);
      this.y += height + 2;
    }
  }
  /** `weights` share the width between the columns; without them every column is equal. */
  table(header: string[], rows: string[][], weights = header.map(() => 1)) {
    if (rows.length > 100 || header.length > 30)
      throw new ReferenceError('error', '参照表示は100行・30列までです。');
    const all = [header, ...rows];
    const total = weights.reduce((sum, w) => sum + w, 0);
    const columnWidths = weights.map((w) => (w / total) * (width - 2 * margin));
    const fontSize = 13;
    const rowHeights = all.map(
      (row, r) =>
        Math.max(
          ...row.map(
            (cell, c) => textLines(cell, columnWidths[c]! - 14, { fontSize, bold: r === 0 }).length,
          ),
        ) *
          fontSize *
          1.5 +
        14,
    );
    const height = rowHeights.reduce((sum, h) => sum + h, 0);
    this.add({
      kind: 'table',
      bounds: { x: margin, y: this.y, width: width - 2 * margin, height },
      text: '',
      fill: ink,
      typography: { fontSize, padding: 6 },
      table: { header: true, rows: all, columnWidths, rowHeights },
    });
    this.y += height + 10;
  }
  /** Rated actions as their numbers in a grid: impact upwards, effort to the right. */
  grid(points: readonly { number: number; impact: number; effort: number }[]) {
    const [left, cell] = [60, 130];
    const typography = { fontSize: 16, bold: true, color: ink, padding: 6 };
    // Three numbers a line, so that no number is broken in two.
    const numbersAt = (impact: number, effort: number) => {
      const numbers = points
        .filter((p) => p.impact === impact && p.effort === effort)
        .map((p) => p.number);
      const lines: string[] = [];
      for (let at = 0; at < numbers.length; at += 3)
        lines.push(numbers.slice(at, at + 3).join('・'));
      return lines;
    };
    for (let impact = 5; impact >= 1; impact--) {
      const y = this.y;
      const most = Math.max(...[1, 2, 3, 4, 5].map((effort) => numbersAt(impact, effort).length));
      const row = Math.max(44, most * 16 * 1.5 + 16);
      this.add({
        kind: 'text',
        bounds: { x: margin, y, width: 34, height: row },
        text: String(impact),
        fill: ink,
        typography: { fontSize: 14, align: 'center', verticalAlign: 'middle', padding: 0 },
      });
      for (let effort = 1; effort <= 5; effort++)
        this.add({
          kind: 'shape',
          bounds: { x: left + (effort - 1) * cell, y, width: cell, height: row },
          text: numbersAt(impact, effort).join('\n'),
          fill:
            impact >= 4 && effort <= 2
              ? '#e2f2ea'
              : impact <= 2 && effort >= 4
                ? '#faf4e6'
                : '#ffffff',
          stroke: '#c5d3cd',
          strokeWidth: 1,
          typography,
        });
      this.y += row;
    }
    for (let effort = 1; effort <= 5; effort++)
      this.add({
        kind: 'text',
        bounds: { x: left + (effort - 1) * cell, y: this.y, width: cell, height: 26 },
        text: String(effort),
        fill: ink,
        typography: { fontSize: 14, align: 'center', padding: 2 },
      });
    this.y += 34;
  }
  svg(title: string) {
    return drawingSvg(
      this.drawings,
      { x: 0, y: 0, width, height: Math.ceil(this.y + margin - 6) },
      '#ffffff',
      title,
    );
  }
}

function aggregatePage(content: ResearchContent, view: NamedView, result: AggregateResult): Page {
  const page = new Page();
  const { counts, question, statistics, cross } = result;
  const target = result.conditions.base === 'target';
  page.text(view.label || question.text, 20, true);
  page.text(question.text);
  const versions = content.questionSets.filter((s) => view.questionSetIds.includes(s.id));
  const labels = new Map(content.study.attributes.map((a) => [a.key, a.label]));
  const filters = view.filters.map((f) => `${labels.get(f.attribute)}: ${f.values.join('・')}`);
  page.text(
    `版: ${versions.map((s) => s.label).join('、')} / 対象: ${filters.join('、') || '全参加者'}`,
    13,
  );
  page.text(
    `対象 n=${counts.target}・有効 n=${counts.valid}・欠損 n=${missingCount(counts)}・除外 n=${counts.excluded}・回答票なし n=${counts.noResponse}`,
    13,
  );
  if (cross) {
    const axis = cross.question?.text ?? labels.get(cross.attribute ?? '') ?? '';
    page.table(
      [axis, ...result.rows.map((r) => r.label), ...(target ? ['除外', '欠損'] : []), '分母'],
      cross.rows.map((row) => [
        row.label,
        ...row.cells.map((c) => `${c.count}件`),
        ...(target ? [`${row.excluded}件`, `${row.missing}件`] : []),
        String(row.denominator),
      ]),
    );
    return page;
  }
  if (result.rows.length) {
    page.bars(result.rows);
    page.text(
      `割合の分母: ${target ? '対象' : '有効回答'} ${result.denominator}件${question.type === 'multi' ? '（複数選択のため合計は100%を超えることがあります）' : ''}`,
      13,
    );
  }
  if (statistics) {
    const value = (n: number | null) => (n === null ? '—' : String(n));
    page.table(
      ['平均', '中央値', '最小', '最大'],
      [
        [
          decimalText(statistics.mean),
          decimalText(statistics.median),
          value(statistics.min),
          value(statistics.max),
        ],
      ],
    );
  }
  return page;
}

function findingsPage(content: ResearchContent): Page {
  const page = new Page();
  const read = findingReader(content);
  const counter = { unchecked: '未確認', checked: '確認済み', 'checked-none': '確認済み' } as const;
  page.text(`${content.study.title} 発見`, 20, true);
  page.table(
    ['発見', '限定条件', '支持', '反証', '状態'],
    content.findings.map((finding) => {
      const status = read.status(finding);
      return [
        finding.statement || '（文が未入力）',
        finding.qualification || '—',
        `${status.supportCount}件`,
        `${status.counterCount}件（${counter[status.counter]}）`,
        findingStates[status.state],
      ];
    }),
    [5, 4, 1.2, 2.2, 2.4],
  );
  return page;
}

function priorityPage(content: ResearchContent): Page {
  const page = new Page();
  const { rated, unrated } = prioritizedActions(content);
  const numbers = new Map(content.actions.map((a, i) => [a.id, i + 1]));
  page.text(`${content.study.title} 施策優先順位`, 20, true);
  page.text('縦: 影響（1〜5） 横: 工数（1〜5） 数字: 施策の番号', 13);
  page.grid(
    rated.map((a) => ({
      number: numbers.get(a.id)!,
      impact: a.impact!,
      effort: a.effort!,
    })),
  );
  page.table(
    ['施策', '影響', '工数', '発見'],
    [...rated, ...unrated].map((a) => [
      `${numbers.get(a.id)}. ${a.title || '（名前なし）'}`,
      String(a.impact ?? '未評価'),
      String(a.effort ?? '未評価'),
      `${a.findingIds.length}件`,
    ]),
    [6, 1.2, 1.2, 1.2],
  );
  return page;
}

/**
 * A saved research study as a picture: the result of one named view, the list of findings or the
 * priority chart. Always a fixed version; every number comes from the model's own analysis.
 */
export const researchReferenceAdapter: ReferenceAdapter = {
  domain: 'research',
  modes: ['fixed'],
  validate(snapshot) {
    const reason = researchInvalidReason(snapshot.content);
    if (reason) throw new ReferenceError('error', `リサーチの保存版が不正です（${reason}）。`);
    if (snapshot.dependencies.length)
      throw new ReferenceError('error', 'Research has no dependencies');
  },
  project(snapshot, target) {
    const content = snapshot.content as ResearchContent;
    if (!target.columnIds && !target.rowIds && !target.nodeIds && !target.featureIds) {
      if (target.kind === 'research-aggregate') {
        const view = content.namedViews.find((v) => v.id === target.viewId);
        if (!view)
          throw new ReferenceError('missing-target', '引用した名前付き集計が保存版にありません。');
        const result = aggregate(content, view);
        if (result.status !== 'ok') throw new ReferenceError('error', aggregateReason(result));
        const title = view.label || result.question.text;
        return svgReferenceProjection(aggregatePage(content, view, result).svg(title), title);
      }
      if (target.kind === 'research-findings' && target.viewId === 'findings') {
        const title = `${content.study.title} 発見`;
        return svgReferenceProjection(findingsPage(content).svg(title), title);
      }
      if (target.kind === 'research-priority' && target.viewId === 'actions') {
        const title = `${content.study.title} 施策優先順位`;
        return svgReferenceProjection(priorityPage(content).svg(title), title);
      }
    }
    throw new ReferenceError(
      'unsupported',
      '名前付き集計、発見の一覧、施策の優先順位を引用できます。',
    );
  },
};
