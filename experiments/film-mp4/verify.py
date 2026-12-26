"""Independent A6a checks from 94465b23, also applied separately to oracle.mp4."""
import argparse
from array import array
from fractions import Fraction
from hashlib import sha256
import json
import math
from pathlib import Path
import struct
import subprocess
import sys

parser = argparse.ArgumentParser()
parser.add_argument('--out', required=True, type=Path)
output = parser.parse_args().out.resolve()
browser = json.loads((output / 'browser.json').read_text(encoding='utf-8'))
WIDTH, HEIGHT, FPS, RATE, SECONDS = 320, 180, 24, 48000, 10
FRAME_BYTES = WIDTH * HEIGHT * 3 // 2
FLASHES = [48, 120, 192]
MARKS = [0, 96000, 240000, 384000, 475904]
STRIPES = [(32, 128, 128), (96, 90, 160), (144, 170, 85), (208, 128, 128)]


commands = []


def run(*command):
    commands.append(list(command))
    result = subprocess.run(command, cwd=output, capture_output=True, timeout=60)
    if result.returncode or result.stderr:
        raise RuntimeError(result.stderr.decode(errors='replace').strip() or
                           f'{command[0]} exited with {result.returncode}')
    return result.stdout


def status(passed, **measurements):
    return dict(status='PASS' if passed else 'FAIL', **measurements)


def skip(reason):
    return dict(status='NOT RUN', reason=reason)


def ffprobe(name, *options):
    return json.loads(run('ffprobe', '-v', 'error', *options, '-of', 'json', name))


def decode_video(name, seek=False):
    seek_input = ['-ss', '4'] if seek else []
    seek_output = ['-ss', '1', '-t', '1'] if seek else []
    stream = [
        '-map', '0:v:0', '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough', '-threads', '1',
        '-f', 'rawvideo',
    ]
    return run('ffmpeg', '-nostdin', '-hide_banner', '-v', 'error', '-xerror', *seek_input,
               '-threads', '1', '-i', name, *seek_output, *stream, 'pipe:1')


def decode_audio(name, window=None):
    seek = ['-ss', '4', '-copyts'] if window else []
    trim = ['-af', f'atrim=start_pts={window[0]}:end_pts={window[1]}'] if window else []
    return run('ffmpeg', '-nostdin', '-hide_banner', '-v', 'error', '-xerror', '-ignore_editlist', '1',
               *seek, '-threads', '1', '-i', name, '-map', '0:a:0', *trim,
               '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1')


def boxes(data):
    offset = 0
    while offset < len(data):
        size, kind = struct.unpack_from('>I4s', data, offset)
        header = 8
        if size == 1:
            size, = struct.unpack_from('>Q', data, offset + header)
            header += 8
        if size == 0:
            size = len(data) - offset
        if size < header or offset + size > len(data):
            raise ValueError(f'Invalid box extent: {kind!r}')
        yield kind, data[offset + header:offset + size]
        offset += size


def only(children, kind):
    matches = [payload for key, payload in children if key == kind]
    if len(matches) != 1:
        raise ValueError(f'Expected one {kind!r} box')
    return matches[0]


def header_time(payload):
    if payload[0] == 0:
        return struct.unpack_from('>II', payload, 12)
    if payload[0] == 1:
        return struct.unpack_from('>IQ', payload, 20)
    raise ValueError('Unknown timing header version')


def edit_list(payload):
    table = only(list(boxes(payload)), b'elst')
    version, size = struct.unpack_from('>II', table)
    fields = {0: '>Iihh', 0x01000000: '>Qqhh'}.get(version)
    if not fields or len(table) != 8 + size * struct.calcsize(fields):
        raise ValueError('Invalid elst table')
    return [dict(durationMovieTicks=d, mediaStartTicks=t, rate=[whole, part])
            for d, t, whole, part in struct.iter_unpack(fields, table[8:])]


def inspect_mp4(data):
    top = list(boxes(memoryview(data)))
    brands = only(top, b'ftyp')
    media = only(top, b'mdat')
    movie = list(boxes(only(top, b'moov')))
    movie_scale, movie_duration = header_time(only(movie, b'mvhd'))
    if len(brands) < 8 or not media or not movie_scale:
        raise ValueError('Missing MP4 brands, media payload or movie timescale')
    tracks = {}
    for kind, payload in movie:
        if kind != b'trak':
            continue
        track = list(boxes(payload))
        media_boxes = list(boxes(only(track, b'mdia')))
        scale, duration = header_time(only(media_boxes, b'mdhd'))
        handler = bytes(only(media_boxes, b'hdlr')[8:12]).decode('ascii')
        if not scale or handler in tracks:
            raise ValueError('Invalid timescale or duplicate track handler')
        info = list(boxes(only(media_boxes, b'minf')))
        table = list(boxes(only(info, b'stbl')))
        stsd = only(table, b'stsd')
        descriptions = list(boxes(stsd[8:]))
        stts = only(table, b'stts')
        timing = list(struct.iter_unpack('>II', stts[8:]))
        stsz = only(table, b'stsz')
        sample_size, sample_count = struct.unpack_from('>II', stsz, 4)
        if (len(descriptions) != 1 or struct.unpack_from('>I', stsd, 4)[0] != len(descriptions)
                or not sample_count or any(not count or not delta for count, delta in timing)
                or struct.unpack_from('>I', stts, 4)[0] != len(timing)
                or len(stsz) != 12 + (0 if sample_size else 4 * sample_count)
                or sum(count for count, delta in timing) != sample_count
                or sum(count * delta for count, delta in timing) != duration):
            raise ValueError(f'Inconsistent {handler} sample tables')
        edits = [edit_list(raw) for key, raw in track if key == b'edts']
        tkhd = only(track, b'tkhd')
        if tkhd[0] not in (0, 1) or len(edits) > 1:
            raise ValueError(f'Invalid {handler} track header or edit list')
        tk_duration, = struct.unpack_from('>I' if tkhd[0] == 0 else '>Q', tkhd, 20 if tkhd[0] == 0 else 28)
        tracks[handler] = dict(codec=descriptions[0][0].decode('ascii'), mediaTimescale=scale,
                               mediaDurationTicks=duration, trackDurationMovieTicks=tk_duration,
                               sampleCount=sample_count, sampleTiming=timing, edits=edits[0] if edits else [])
    return dict(majorBrand=bytes(brands[:4]).decode('ascii'), movieTimescale=movie_scale,
                movieDurationTicks=movie_duration, tracks=tracks)


def clock(frame, base):
    return int(frame['pts']) * base


def read_checks(name, data):
    checks = {}
    streams = ffprobe(name, '-show_streams', '-show_format')
    packets = ffprobe(name, '-show_packets')['packets']
    frames = ffprobe(name, '-show_frames')['frames']
    for kind, value in [('streams', streams), ('packets', packets), ('frames', frames)]:
        (output / f'{name}.{kind}.json').write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')
    audio_expected = name != 'h264-only.mp4'
    expected = [('video', 'h264', 'avc1')] + ([('audio', 'aac', 'mp4a')] if audio_expected else [])
    actual = [(s['codec_type'], s['codec_name'], s['codec_tag_string']) for s in streams['streams']]
    observed = {}
    for track in streams['streams']:
        track_packets = [p for p in packets if p['stream_index'] == track['index']]
        observed[track['codec_type']] = {
            'startPts': track.get('start_pts'), 'durationTicks': track.get('duration_ts'),
            'timeBase': track['time_base'], 'profile': track.get('profile'),
            'packets': len(track_packets),
            'initialPacketPts': track_packets[0].get('pts') if track_packets else None,
            'lastPacketPts': track_packets[-1].get('pts') if track_packets else None,
            'packetSideData': [p['side_data_list'] for p in track_packets if 'side_data_list' in p],
        }
    mp4 = inspect_mp4(data)
    handlers = {'video': 'vide', 'audio': 'soun'}
    parsed = [(key, track['codec']) for key, track in mp4['tracks'].items()]
    agreement = actual == expected and parsed == [(handlers[kind], tag) for kind, _, tag in actual]
    scale = mp4['movieTimescale']
    duration = Fraction(mp4['movieDurationTicks'], scale)
    agreement &= duration == Fraction(streams['format']['duration'])
    if agreement:
        agreement = all(Fraction(observed[kind]['timeBase']) == Fraction(1, mp4['tracks'][handlers[kind]]['mediaTimescale'])
                        for kind, _, _ in actual)
    checks['container'] = status(agreement and 'mp4' in streams['format']['format_name'].split(','),
                                 streams=actual, formatDurationSeconds=streams['format'].get('duration'),
                                 tracks=observed, isoBmff=mp4)
    return streams['streams'], frames, packets, checks, mp4


def video_checks(name, v, frames, packets, checks):
    raw = decode_video(name)
    base = Fraction(v['time_base'])
    checks['videoDecode'] = status(
        v['width'] == WIDTH and v['height'] == HEIGHT and v['pix_fmt'] == 'yuv420p'
        and len(raw) == FRAME_BYTES * FPS * SECONDS,
        decodedFrames=len(raw) // FRAME_BYTES, decodedBytes=len(raw), width=v['width'], height=v['height'],
        pixelFormat=v['pix_fmt'], level=v.get('level'), profile=v.get('profile'),
    )
    pts = [clock(frame, base) for frame in frames]
    expected_pts = [Fraction(i, FPS) for i in range(FPS * SECONDS)]
    pkt_pts = [clock(packet, base) for packet in packets]
    pkt_dts = [int(packet['dts']) * base for packet in packets]
    pkt_durations = [int(packet['duration']) * base for packet in packets]
    checks['videoPts'] = status(pts == pkt_pts == pkt_dts == expected_pts
                                and pkt_durations == [Fraction(1, FPS)] * len(expected_pts),
                                framePtsCount=len(pts), packetPtsCount=len(pkt_pts),
                                firstPts=str(pts[0]) if pts else None, lastPts=str(pts[-1]) if pts else None,
                                maxFramePtsErrorSeconds=max((float(abs(a - b)) for a, b in zip(pts, expected_pts)), default=None),
                                packetDurationSeconds=sorted({str(n) for n in pkt_durations}))
    flashes, color_error = [], 0
    first_colors = None
    for i in range(len(raw) // FRAME_BYTES):
        start = i * FRAME_BYTES
        colors = []
        for x in [40, 120, 200, 280]:
            y = start + 90 * WIDTH + x
            u = start + WIDTH * HEIGHT + 45 * (WIDTH // 2) + x // 2
            colors.append((raw[y], raw[u], raw[u + WIDTH * HEIGHT // 4]))
        if first_colors is None:
            first_colors = colors
        if all(y >= 224 for y, _, _ in colors):
            flashes.append(i)
        expected = [(235, 128, 128)] * 4 if i in FLASHES else STRIPES
        color_error = max(color_error, *(abs(a - b) for c, e in zip(colors, expected) for a, b in zip(c, e)))
    color = [v.get(key) for key in ('color_range', 'color_space', 'color_transfer', 'color_primaries')]
    checks['sdrPixels'] = status(color == ['tv', 'bt709', 'bt709', 'bt709'] and color_error <= 6
                                 and flashes == FLASHES and len(raw) == FRAME_BYTES * FPS * SECONDS,
                                 colorTags=color, firstFrameYUV=first_colors, maxChannelError=color_error,
                                 flashFrames=flashes)
    expected_window = raw[5 * FPS * FRAME_BYTES:6 * FPS * FRAME_BYTES]
    seek = decode_video(name, seek=True)
    checks['videoSeek'] = status(len(seek) == FPS * FRAME_BYTES and seek == expected_window,
                                 seekInputSeconds=4, compareSeconds=[5, 6], comparedFrames=len(seek) // FRAME_BYTES,
                                 seekSha256=sha256(seek).hexdigest(), linearSha256=sha256(expected_window).hexdigest())
    return [pts[i] for i in flashes if i < len(pts)]


def chirp(index):
    seconds = index / RATE
    return 0.52 * math.cos(2 * math.pi * (600 * seconds + 32000 * seconds ** 2))


def locate(pcm, marker):
    # Coarse search plus a local single-sample search. Include both ends of the expected timeline.
    indices = range(1536, 3072, 12)
    reference = [chirp(i) for i in indices]
    energy = sum(x * x for x in reference)

    def score(lag):
        start = marker + lag
        if start + indices.start < 0 or start + indices[-1] >= len(pcm):
            return -1.0
        sample = [pcm[start + i] for i in indices]
        power = sum(x * x for x in sample)
        return sum(a * b for a, b in zip(sample, reference)) / math.sqrt(power * energy) if power else -1.0

    coarse = sorted(range(-6144, 6145, 8), key=score, reverse=True)[:8]
    offsets = {p for k in coarse for p in range(max(-6144, k - 7), min(6144, k + 7) + 1)}
    best = max(sorted(offsets), key=score)
    return marker + best, score(best)


def presentation_window(mp4, decoded_samples):
    track = mp4['tracks']['soun']
    if len(track['edits']) != 1:
        raise ValueError('Expected one AAC presentation edit')
    edit, = track['edits']
    start = edit['mediaStartTicks']
    length = Fraction(edit['durationMovieTicks'] * track['mediaTimescale'], mp4['movieTimescale'])
    if (edit['rate'] != [1, 0] or track['mediaTimescale'] != RATE
            or length.denominator != 1 or length <= 0 or start < 0 or start + length > decoded_samples):
        raise ValueError('AAC edit does not select a whole-sample interval within the decoded media')
    return start, start + int(length)


def audio_checks(name, a, mp4, flashes, checks):
    if a['sample_rate'] != str(RATE) or a['channels'] != 1:
        checks['audioDecode'] = status(False, reason='Expected 48 kHz mono', rate=a['sample_rate'],
                                       channels=a['channels'])
        return
    raw = decode_audio(name)
    decoded = array('f', raw)
    if sys.byteorder != 'little':
        decoded.byteswap()
    checks['audioDecode'] = status(bool(decoded) and all(math.isfinite(x) for x in decoded) and a.get('profile') == 'LC',
                                   rawDecodedSamples=len(decoded), rate=RATE, channels=1, profile=a.get('profile'))
    if checks['audioDecode']['status'] != 'PASS':
        return
    start, end = presentation_window(mp4, len(decoded))
    pcm = decoded[start:end]
    options = ('-ignore_editlist', '1', '-select_streams', 'a:0')
    frames = ffprobe(name, *options, '-show_frames')['frames']
    packets = ffprobe(name, *options, '-show_packets')['packets']
    for kind, values in [('frames', frames), ('packets', packets)]:
        sidecar = output / f'{name}.audio-raw-{kind}.json'
        sidecar.write_text(json.dumps(values, indent=2) + '\n', encoding='utf-8')
    frame_end = 0
    frame_clock = bool(frames)
    presented_ranges = []
    for frame in frames:
        pts, size = int(frame['pts']), int(frame['nb_samples'])
        frame_clock &= pts == frame_end and size > 0
        frame_end = pts + size
        left, right = max(pts, start), min(frame_end, end)
        if left < right:
            presented_ranges.append((left - start, right - start))
    packet_clock = bool(packets)
    packet_end = 0
    durations = set()
    for packet in packets:
        pts, dts, duration = (int(packet[key]) for key in ('pts', 'dts', 'duration'))
        packet_clock &= pts == dts == packet_end and duration == 1024
        packet_end = pts + duration
        durations.add(duration)
    track = mp4['tracks']['soun']
    played_end = 0
    presented_clock = bool(presented_ranges)
    for left, right in presented_ranges:
        presented_clock &= left == played_end
        played_end = right
    first_pts = Fraction(presented_ranges[0][0], RATE) if presented_ranges else None
    checks['audioPts'] = status(
        frame_clock and packet_clock and packet_end == frame_end == len(decoded) == track['mediaDurationTicks']
        and len(packets) == track['sampleCount']
        and track['trackDurationMovieTicks'] == track['edits'][0]['durationMovieTicks'] == mp4['movieDurationTicks']
        and presented_clock and played_end == len(pcm) == RATE * SECONDS,
        firstPtsSeconds=str(first_pts), rawFrameEndSamples=frame_end, rawPacketEndSamples=packet_end,
        rawPacketCount=len(packets), rawPacketDurationsSamples=sorted(durations),
        editWindowSamples=[start, end], presentationEndSamples=played_end, presentedDecodedSamples=len(pcm),
    )
    found = [locate(pcm, mark) for mark in MARKS]
    matches = [dict(expectedSample=expected, observedSample=observed, correlation=round(score, 6))
               for expected, (observed, score) in zip(MARKS, found)]
    reliable_head = found[0][1] >= 0.90
    reliable_tail = found[-1][1] >= 0.90
    head_shift = found[0][0] if reliable_head else None
    trailing = len(pcm) - found[-1][0] - 4096 if reliable_tail else None
    tail_shift = found[-1][0] - MARKS[-1] if reliable_tail else None
    edge_rmse = None
    if len(pcm) >= 256:
        head_error = sum((pcm[i] - chirp(i)) ** 2 for i in range(128))
        tail_error = sum((pcm[-128 + i] - chirp(4096 - 128 + i)) ** 2 for i in range(128))
        edge_rmse = [round(math.sqrt(err / 128), 6) for err in (head_error, tail_error)]
    checks['primingPadding'] = status(
        head_shift == trailing == tail_shift == 0 and len(pcm) == RATE * SECONDS
        and edge_rmse is not None and max(edge_rmse) <= 0.18,
        primingSamples=start, paddingSamples=len(decoded) - end, tailShiftSamples=tail_shift,
        residualHeadSamples=head_shift, residualTailSamples=trailing, edgesRmse=edge_rmse,
        rawDecodedSamples=len(decoded), presentedDecodedSamples=len(pcm), matches=matches,
        firstAndLastSample=[pcm[0], pcm[-1]], expectedFirstAndLastSample=[chirp(0), chirp(4095)],
    )
    reliable = len(flashes) == 3 and all(score >= 0.90 for _, score in found[1:4])
    deltas = [float((first_pts + Fraction(point, RATE) - flash) * 1000)
              for flash, (point, _) in zip(flashes, found[1:4])] if reliable and presented_clock else []
    checks['avSync'] = status(bool(deltas) and max(map(abs, deltas)) <= 5.0,
                              flashPtsSeconds=[str(t) for t in flashes], beepSamples=[n for n, _ in found[1:4]],
                              audioMinusVideoMs=deltas, toleranceMs=5.0)
    media_window = start + 5 * RATE, start + 6 * RATE
    seek = decode_audio(name, window=media_window)
    expected_window = raw[media_window[0] * 4:media_window[1] * 4]
    checks['audioSeek'] = status(media_window[1] <= end and len(seek) == RATE * 4 and seek == expected_window,
                                 seekInputSeconds=4, compareSeconds=[5, 6], comparedSamples=len(seek) // 4,
                                 mediaWindowSamples=list(media_window),
                                 seekSha256=sha256(seek).hexdigest(), linearSha256=sha256(expected_window).hexdigest())


video_rows = ['videoDecode', 'videoPts', 'sdrPixels', 'videoSeek']
audio_rows = ['audioDecode', 'audioPts', 'primingPadding', 'avSync', 'audioSeek', 'browserAudioDecode']
all_rows = ['container', *video_rows, *audio_rows, 'browserPlayback', 'sha256Reopen']


def verify(name):
    produced = browser.get('output', {}).get(name)
    path = output / name
    if name == 'oracle.mp4' and (output / 'oracle.json').is_file():
        produced = json.loads((output / 'oracle.json').read_text(encoding='utf-8'))
    if not path.is_file():
        outcome = produced or skip(browser.get('error', 'No output for this target'))
        return {'status': outcome['status'] if outcome['status'] != 'PASS' else 'FAIL',
                'reason': outcome.get('reason', 'MP4 file missing'),
                'bytes': None, 'sha256': None,
                'checks': {key: skip(outcome.get('reason', 'MP4 file missing')) for key in all_rows}}
    data = path.read_bytes()
    digest = sha256(data).hexdigest()
    checks = {'browserPlayback': (produced or {}).get('player', skip('Browser playback receipt missing'))}
    if name != 'h264-only.mp4':
        checks['browserAudioDecode'] = (produced or {}).get('audioDecode', skip('Browser audio decode receipt missing'))
    failed = None
    try:
        streams, frames, packets, parsed, mp4 = read_checks(name, data)
        checks.update(parsed)

        def timeline(kind):
            track = next(s for s in streams if s['codec_type'] == kind)
            return (track, [f for f in frames if f['stream_index'] == track['index']],
                    [p for p in packets if p['stream_index'] == track['index']])

        flashes = []
        try:
            flashes = video_checks(name, *timeline('video'), checks)
        except (RuntimeError, KeyError, StopIteration, ValueError, subprocess.TimeoutExpired) as error:
            key = next((key for key in video_rows if key not in checks), video_rows[-1])
            checks[key] = status(False, reason=str(error) or 'Video stream missing')
        if name != 'h264-only.mp4':
            try:
                a = next(s for s in streams if s['codec_type'] == 'audio')
                audio_checks(name, a, mp4, flashes, checks)
            except (RuntimeError, KeyError, StopIteration, ValueError, subprocess.TimeoutExpired) as error:
                key = next(key for key in audio_rows if key not in checks)
                checks[key] = status(False, reason=str(error) or 'Audio stream missing')
    except (RuntimeError, KeyError, ValueError, IndexError, struct.error, subprocess.TimeoutExpired) as error:
        checks['container'] = status(False, reason=str(error))
        failed = 'Container inspection failed'
    rehash = sha256(path.read_bytes()).hexdigest()
    checks['sha256Reopen'] = status(digest == rehash and bool(data), reopenedSha256=rehash)
    for key in all_rows:
        if key not in checks:
            diagnostic = name == 'h264-only.mp4' and key in audio_rows
            reason = 'H.264-only diagnostic' if diagnostic else failed or 'Required upstream measurement failed'
            checks[key] = skip(reason)
    outcomes = {checks[key]['status'] for key in all_rows if name != 'h264-only.mp4' or key not in audio_rows}
    result = 'FAIL' if 'FAIL' in outcomes else ('PASS' if outcomes == {'PASS'} else 'NOT RUN')
    return {'status': result, 'bytes': len(data), 'sha256': digest,
            'checks': {key: checks[key] for key in all_rows}}


tools = {tool: run(tool, '-version').decode().splitlines()[0] for tool in ['ffmpeg', 'ffprobe']}
report = {'runId': browser.get('runId'), 'tools': tools,
          'targets': {name: verify(name) for name in ['fixture.mp4', 'h264-only.mp4', 'oracle.mp4']},
          'commands': commands}
target = output / 'c5.json'
target.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
print(target)
