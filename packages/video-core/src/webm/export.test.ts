import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportWebmOpus, type WebmOpusExportPort, type WebmOpusPcm } from './export';
import { fixturePcm } from './verification/pcm';

const source = Uint8Array.of(1, 2, 3);
const native = Object.freeze({ version: 'native-1' });
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oep-webm-'));
  await writeFile(join(dir, 'source'), source);
  await writeFile(join(dir, 'native'), JSON.stringify(native));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function makePort(originUs = 0) {
  let ids = 0;
  return {
    reserve: vi.fn(async () => {
      const reservation = `run-${++ids}`;
      await writeFile(join(dir, reservation), 'reserved');
      return reservation;
    }),
    encode: vi.fn(async (pcm: WebmOpusPcm) => ({
      audio: {
        channels: pcm.planes.length,
        preSkip: 312,
        originUs,
        // Packet payloads here exercise admission and mux only. The independent fixture
        // verifier uses real libopus and libvpx packets.
        packets: Array.from({ length: Math.ceil((pcm.planes[0].length + 312) / 960) }, () =>
          Uint8Array.of(0xfc, 1),
        ),
      },
    })),
    finalize: vi.fn(async (id: string, bytes: Uint8Array) => {
      await writeFile(join(dir, `${id}.partial`), bytes);
      await rename(join(dir, `${id}.partial`), join(dir, `${id}.webm`));
      await writeFile(join(dir, `${id}.receipt`), 'accepted');
    }),
    recordUnaccepted: vi.fn(async (id: string, { status }) => {
      await rm(join(dir, `${id}.partial`), { force: true });
      await writeFile(join(dir, id), status);
    }),
  } satisfies WebmOpusExportPort<string>;
}

async function expectOriginals() {
  expect(await readFile(join(dir, 'source'))).toEqual(Buffer.from(source));
  expect(await readFile(join(dir, 'native'), 'utf8')).toBe(JSON.stringify(native));
}

describe('WebM/Opus admission', () => {
  it.each([
    ['G01', 1, 0],
    ['G02', 1, 125_000],
    ['G03', 17, 0],
    ['G04', 17, 125_000],
    ['G05', 648, 0],
    ['G06', 648, 125_000],
    ['48 kHz boundary', 959, 0],
  ])('rejects %s before any reservation', async (_id, samples, originUs) => {
    const port = makePort(originUs);
    await expect(exportWebmOpus(fixturePcm(samples, 48000), port)).rejects.toThrow('960 samples');
    expect(port.reserve).not.toHaveBeenCalled();
    expect(port.encode).not.toHaveBeenCalled();
    expect(port.finalize).not.toHaveBeenCalled();
    expect(port.recordUnaccepted).not.toHaveBeenCalled();
    expect((await readdir(dir)).sort()).toEqual(['native', 'source']);
    await expectOriginals();
  });

  it.each([960, 961])('writes the %i-sample output', async (samples) => {
    const port = makePort();
    await expect(exportWebmOpus(fixturePcm(samples, 48000), port)).resolves.toBe('run-1');
    expect((await readdir(dir)).sort()).toEqual([
      'native',
      'run-1',
      'run-1.receipt',
      'run-1.webm',
      'source',
    ]);
  });

  it.each([
    [881, 959],
    [882, 960],
    [883, 962],
  ])('checks the converted length of %i input samples at 44.1 kHz', async (input, converted) => {
    const pcm = fixturePcm(input, 44100);
    expect(pcm.planes.map((plane) => plane.length)).toEqual([converted, converted]);
    const port = makePort();
    if (converted < 960) {
      await expect(exportWebmOpus(pcm, port)).rejects.toThrow('960 samples');
      expect(port.reserve).not.toHaveBeenCalled();
      expect((await readdir(dir)).sort()).toEqual(['native', 'source']);
      await expectOriginals();
    } else {
      await expect(exportWebmOpus(pcm, port)).resolves.toBe('run-1');
      expect(port.encode).toHaveBeenCalledWith(pcm, undefined);
    }
  });

  it('writes a 10-second mix containing a 17-sample clip', async () => {
    const port = makePort();
    const planes = [new Float32Array(480_000), new Float32Array(480_000)] as const;
    fixturePcm(17, 48000).planes.forEach((clip, channel) => planes[channel].set(clip, 48_000));
    const pcm = { sampleRate: 48000, planes } as const;
    await expect(exportWebmOpus(pcm, port)).resolves.toBe('run-1');
    expect(port.encode).toHaveBeenCalledWith(pcm, undefined);
  });
});

describe('reserved WebM/Opus output', () => {
  it('records a finalize failure and removes the partial', async () => {
    const port = makePort();
    const failure = new Error('Failed to finalize');
    port.finalize.mockImplementation(async (id, bytes) => {
      await writeFile(join(dir, `${id}.partial`), bytes);
      throw failure;
    });
    await expect(exportWebmOpus(fixturePcm(960, 48000), port)).rejects.toBe(failure);
    expect(port.recordUnaccepted).toHaveBeenCalledExactlyOnceWith('run-1', {
      status: 'failed',
      cause: failure,
    });
    expect(await readFile(join(dir, 'run-1'), 'utf8')).toBe('failed');
    expect((await readdir(dir)).sort()).toEqual(['native', 'run-1', 'source']);
    await expectOriginals();
  });

  it('records a cancellation while an already reserved output is being encoded', async () => {
    const port = makePort();
    const controller = new AbortController();
    const reason = new Error('Cancelled');
    port.encode.mockImplementation(async () => {
      controller.abort(reason);
      return { audio: { channels: 2, preSkip: 0, originUs: 0, packets: [] } };
    });
    await expect(exportWebmOpus(fixturePcm(960, 48000), port, controller.signal)).rejects.toBe(
      reason,
    );
    expect(port.finalize).not.toHaveBeenCalled();
    expect(port.recordUnaccepted).toHaveBeenCalledExactlyOnceWith('run-1', {
      status: 'cancelled',
      cause: reason,
    });
    expect(await readFile(join(dir, 'run-1'), 'utf8')).toBe('cancelled');
    expect((await readdir(dir)).sort()).toEqual(['native', 'run-1', 'source']);
    await expectOriginals();
  });
});
