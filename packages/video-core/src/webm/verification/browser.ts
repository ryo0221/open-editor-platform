import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, firefox } from 'playwright';

async function main() {
  const [, , directory, engine = 'chrome', executablePath] = process.argv;
  assert(directory && (engine === 'chrome' || engine === 'firefox'));
  const browser = await (engine === 'chrome' ? chromium : firefox).launch({
    executablePath,
    channel: engine === 'chrome' && !executablePath ? 'chrome' : undefined,
  });
  try {
    const page = await browser.newPage();
    const result = [];
    for (const [id, origin, frames, flashes, seekFrames] of [
      ['G11', 0, 25, [0, 12, 24], [12, 11, 24, 0]],
      ['G12', 0.125, 25, [0, 12, 24], [12, 11, 24, 0]],
      ['FLASH-BEEP', 0, 125, [12, 37, 87], [37, 36, 87, 86, 12]],
    ] as const) {
      await page.setContent(
        '<input type="file"><video muted playsinline></video><canvas></canvas>',
      );
      await page.locator('input').setInputFiles({
        name: `${id}.webm`,
        mimeType: 'video/webm',
        buffer: await readFile(join(directory, `${id}.webm`)),
      });
      const observed = await page.evaluate(
        async (seekSeconds) => {
          const input = document.querySelector('input')!;
          const video = document.querySelector('video')!;
          const canvas = document.querySelector('canvas')!;
          const context = canvas.getContext('2d')!;
          function event(name: string, timeoutMs = 7000) {
            return new Promise<void>((resolve, reject) => {
              const stop = () => {
                video.removeEventListener('error', fail);
                video.removeEventListener(name, done);
                clearTimeout(timer);
              };
              const fail = () => {
                stop();
                reject(new Error(`${name}: ${video.error?.message ?? 'timeout'}`));
              };
              const done = () => {
                stop();
                resolve();
              };
              const timer = setTimeout(fail, timeoutMs);
              video.addEventListener(name, done);
              video.addEventListener('error', fail);
            });
          }
          function readFrame(metadata: VideoFrameCallbackMetadata) {
            context.drawImage(video, 0, 0);
            return {
              ptsSeconds: metadata.mediaTime,
              flash: context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[0] > 128,
            };
          }
          const framePtsSeconds: number[] = [];
          const flashPtsSeconds: number[] = [];
          const present = (_now: number, metadata: VideoFrameCallbackMetadata) => {
            if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
              canvas.width = video.videoWidth;
              canvas.height = video.videoHeight;
            }
            const frame = readFrame(metadata);
            framePtsSeconds.push(frame.ptsSeconds);
            if (frame.flash) flashPtsSeconds.push(frame.ptsSeconds);
            callback = video.requestVideoFrameCallback(present);
          };
          let callback = video.requestVideoFrameCallback(present);
          const loaded = event('loadeddata');
          video.src = URL.createObjectURL(input.files![0]);
          await loaded;
          // Leave enough presentation time to observe each decoded frame in the callback.
          video.playbackRate = 0.5;
          const completed = event('ended', 20000);
          await video.play();
          await completed;
          video.cancelVideoFrameCallback(callback);
          const ended = video.ended;
          const { totalVideoFrames, droppedVideoFrames } = video.getVideoPlaybackQuality();

          function seekFrame(requestSeconds: number) {
            const seeked = event('seeked');
            const presented = new Promise<ReturnType<typeof readFrame>>((resolve, reject) => {
              const handle = video.requestVideoFrameCallback((_now, metadata) => {
                clearTimeout(timer);
                resolve(readFrame(metadata));
              });
              const timer = setTimeout(() => {
                video.cancelVideoFrameCallback(handle);
                reject(new Error(`No frame presented after seek to ${requestSeconds}s`));
              }, 7000);
            });
            video.currentTime = requestSeconds;
            return Promise.all([seeked, presented]).then(([, frame]) => ({
              requestSeconds,
              ...frame,
            }));
          }
          const seeks = [];
          for (const requestSeconds of seekSeconds) {
            seeks.push(await seekFrame(requestSeconds));
          }
          URL.revokeObjectURL(video.src);
          return {
            duration: video.duration,
            width: canvas.width,
            height: canvas.height,
            playbackRate: video.playbackRate,
            frames: framePtsSeconds.length,
            totalVideoFrames,
            droppedVideoFrames,
            framePtsSeconds,
            flashPtsSeconds,
            seeks,
            ended,
          };
        },
        seekFrames.map((frame) => origin + (frame + 0.5) / 25),
      );
      const pts = (frame: number) => Math.round((origin + frame / 25) * 1e6) / 1e6;
      assert.equal(observed.droppedVideoFrames, 0, `${id} dropped frame count`);
      assert.equal(observed.frames, observed.totalVideoFrames, `${id} frame count from Chrome`);
      assert.equal(observed.frames, frames, `${id} presented frame count`);
      assert.deepEqual(observed.framePtsSeconds, Array.from({ length: frames }, (_, i) => pts(i)));
      assert.deepEqual(observed.flashPtsSeconds, flashes.map(pts));
      assert.deepEqual(
        observed.seeks.map(({ ptsSeconds, flash }) => ({ ptsSeconds, flash })),
        seekFrames.map((frame) => ({ ptsSeconds: pts(frame), flash: flashes.some((i) => i === frame) })),
      );
      assert(observed.width === 128 && observed.height === 72);
      assert(Math.abs(observed.duration - (origin + frames / 25)) < 0.001);
      assert(observed.ended);
      result.push({ id, ...observed });
    }
    console.log(JSON.stringify({ engine, version: browser.version(), rows: result }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
