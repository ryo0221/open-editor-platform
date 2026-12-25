import type { Locator } from '@playwright/test';
/** Sample the composited viewport, including anything obscuring the model. */
export async function viewportPixels(stage: Locator, channel?: 0 | 1 | 2) {
  const png = await stage.screenshot({ scale: 'css' });
  return stage.evaluate(
    async (el, { data, channel }) => {
      const image = await createImageBitmap(
        new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }),
      );
      const { width: w, height: h } = image;
      const ctx = new OffscreenCanvas(w, h).getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      image.close();
      const screen = el.getBoundingClientRect();
      const rgba = ctx.getImageData(0, 0, w, h).data;
      const blocked = new Uint8Array(w * h);
      for (const label of el.querySelectorAll('.cae-legend,.cae-peak,.cae-peak span,.cae-note')) {
        const r = label.getBoundingClientRect();
        const x0 = Math.max(0, Math.floor(r.left - screen.left) - 6),
          x1 = Math.min(w, Math.ceil(r.right - screen.left) + 6);
        if (x0 >= x1) continue;
        for (
          let y = Math.max(0, Math.floor(r.top - screen.top) - 6);
          y < Math.min(h, Math.ceil(r.bottom - screen.top) + 6);
          y++
        )
          blocked.fill(1, y * w + x0, y * w + x1);
      }
      let left = w,
        right = -1,
        top = h,
        bottom = -1,
        count = 0,
        available = 0;
      function coloured(i: number) {
        const [r, g, b] = [rgba[4 * i], rgba[4 * i + 1], rgba[4 * i + 2]];
        if (channel !== undefined) {
          const c = [r, g, b];
          return c.every((v, k) => k === channel || c[channel]! > v + 60);
        }
        return Math.max(r, g, b) - Math.min(r, g, b) >= 48;
      }
      for (let i = 0; i < w * h; i++) {
        if (blocked[i]) continue;
        available++;
        // Ignore the thin coloured viewport axes.
        if (
          !coloured(i) ||
          (channel === undefined &&
            (!coloured(i - w) || !coloured(i + w) || !coloured(i - 1) || !coloured(i + 1)))
        )
          continue;
        count++;
        const x = i % w,
          y = Math.floor(i / w);
        left = Math.min(x, left);
        right = Math.max(x, right);
        top = Math.min(y, top);
        bottom = Math.max(y, bottom);
      }
      return {
        count,
        available,
        w,
        h,
        edge: Math.min(left, top, w - 1 - right, h - 1 - bottom),
        fill: Math.max((right - left + 1) / w, (bottom - top + 1) / h),
      };
    },
    { data: png.toString('base64'), channel },
  );
}
