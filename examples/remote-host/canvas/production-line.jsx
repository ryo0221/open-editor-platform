import { factoryAutoLayout, factoryBox, factoryPlanBounds } from '@editor-platform/factory/layout';

// A review is a snapshot of the model. Never run the simulation implicitly.
export function ProductionLine({ content }) {
  const positions = factoryAutoLayout(content);
  const { minX, minY, maxX, maxY } = factoryPlanBounds(positions);
  const { w, h } = factoryBox;
  return (
    <figure>
      <figcaption>
        {content.name} · 設備など {content.objects.length} 件 · 接続 {content.links.length} 件
      </figcaption>
      <svg
        role="img"
        aria-label="生産ラインの配置"
        viewBox={[minX, -maxY, maxX - minX, maxY - minY].join(' ')}
      >
        {content.links.map((link) => {
          const a = positions.get(link.from),
            b = positions.get(link.to);
          return (
            <line
              key={link.id}
              x1={a.x}
              x2={b.x}
              y1={-a.y}
              y2={-b.y}
              stroke="#779992"
              strokeWidth="70"
            />
          );
        })}
        {content.objects.map((item, i) => {
          const at = positions.get(item.id);
          return (
            <g key={item.id} transform={'translate(' + at.x + ' ' + -at.y + ')'}>
              <rect x={-w / 2} y={-h / 2} width={w} height={h} rx="170" fill="#12554e" />
              <text textAnchor="middle" fontSize="740" y="250" fill="#fff">
                {i + 1}
              </text>
            </g>
          );
        })}
      </svg>
      <ol>
        {content.objects.map((o) => (
          <li key={o.id}>
            {o.name} · {o.kind}
          </li>
        ))}
      </ol>
    </figure>
  );
}
