"""Read A2's generated files with mkvinfo, FFmpeg/libvpx, and a direct libopus decoder."""

from array import array
from ctypes import CDLL, POINTER, byref, c_float, c_int, c_ubyte, c_void_p, c_char_p
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from math import sqrt, log10

RATE = 48000
WIDTH, HEIGHT = 128, 72
MKVINFO = os.environ.get("MKVINFO", "mkvinfo")
BLOCK = re.compile(
    r"^\| +\+ (?:Simple block|Block): (key, )?track number (\d+), 1 frame\(s\), "
    r"timestamp ([\d:.]+) at (\d+) size (\d+) data size (\d+)\n"
    r"\| +\+ Frame at (\d+) size (\d+)$",
    re.MULTILINE,
)


@dataclass(frozen=True)
class Block:
    track: int
    timestamp: float
    key: bool
    payload_position: int
    frame_position: int
    frame_size: int


@dataclass(frozen=True)
class Cluster:
    end_position: int
    timestamp: float
    blocks: tuple[Block, ...]


def run(*command):
    return subprocess.check_output(command, env={**os.environ, "LC_ALL": "C"})


def probe(path, *args):
    return json.loads(run("ffprobe", "-v", "error", *args, "-of", "json", str(path)))


def hex_bytes(dump):
    return bytes.fromhex("".join(line.split(": ", 1)[1].split("  ")[0] for line in dump.strip().splitlines()))


def seconds(value):
    hours, minutes, rest = value.split(":")
    return int(hours) * 3600 + int(minutes) * 60 + float(rest)


def inspect_container(path):
    info = run(MKVINFO, "--all", "--positions", "--size", str(path)).decode()

    def find(expression):
        return re.findall(expression, info, re.MULTILINE)

    assert find(r"Document type: (\w+) at") == ["webm"]
    assert find(r"Timestamp scale: (\d+) at") == ["100000"]
    delay, = find(r"Codec-inherent delay: ([\d:.]+) at")
    preroll, = find(r"Seek pre-roll: ([\d:.]+) at")
    assert seconds(preroll) == 0.08
    discard, = find(r"Discard padding: (\d+) at")
    block_group, = find(r"\| \+ Block group at (\d+)")
    _, last_audio_block = find(r"\|  \+ Block: track number (\d+), .* at (\d+)")[-1]
    assert int(block_group) < int(last_audio_block)
    (segment_position, segment_size, segment_payload_size), = find(
        r"^\+ Segment: size \d+ at (\d+) size (\d+) data size (\d+)$"
    )
    base = int(segment_position) + int(segment_size) - int(segment_payload_size)
    offsets = [int(offset) for offset in find(r"Seek position: (\d+) at")]
    actual = [int(find(rf"\+ {name} at (\d+)")[0]) for name in ("Segment information", "Tracks", "Cues")]
    assert [base + offset for offset in offsets] == actual
    (audio_track,) = [
        int(re.search(r"Track number: (\d+)", track)[1])
        for track in info.split("| + Track at ")[1:]
        if "Codec ID: A_OPUS at" in track
    ]
    cue_times = [seconds(value) for value in find(r"Cue time: ([\d:.]+) at")]
    cues = [
        {"seconds": timestamp, "track": int(track), "segmentOffset": int(offset),
         "clusterPosition": base + int(offset)}
        for timestamp, track, offset in zip(
            cue_times, find(r"Cue track: (\d+) at"), find(r"Cue cluster position: (\d+) at"), strict=True
        )
    ]
    clusters = {}
    for chunk in re.split(r"(?m)^(?=\|\+ )", info):
        header = re.match(r"\|\+ Cluster at (\d+) size (\d+)", chunk)
        if not header:
            continue
        position, size = map(int, header.groups())
        end = position + size
        stamp = seconds(re.search(r"Cluster timestamp: ([\d:.]+) at", chunk)[1])
        blocks = []
        for key, track, ts, block_at, block_size, data_size, frame_at, frame_size in BLOCK.findall(chunk):
            block_at, block_size, data_size, frame_at, frame_size = map(
                int, (block_at, block_size, data_size, frame_at, frame_size)
            )
            # ffprobe reports the Block payload position, before the track/time/flags header.
            payload = block_at + block_size - data_size
            assert position < block_at < payload < frame_at < frame_at + frame_size == block_at + block_size <= end
            blocks.append(Block(int(track), seconds(ts), bool(key), payload, frame_at, frame_size))
        assert blocks and len(blocks) == len(re.findall(r"(?m)^\| +\+ (?:Simple block|Block):", chunk))
        clusters[position] = Cluster(end, stamp, tuple(blocks))
    assert cues and cue_times == sorted(set(cue_times))
    for cue in cues:
        cluster = clusters[cue["clusterPosition"]]
        block = cluster.blocks[0]
        assert cluster.timestamp == block.timestamp == cue["seconds"] and block.track == cue["track"] and block.key
    return {
        "codecDelayNs": round(seconds(delay) * 1e9),
        "seekPreRollNs": round(seconds(preroll) * 1e9),
        "discardPaddingNs": int(discard),
        "cues": cues,
    }, clusters, audio_track


def read_audio_packets(path, clusters, track, cluster_position):
    assert cluster_position in clusters
    with path.open("rb") as source:
        for position, cluster in clusters.items():
            if position < cluster_position:
                continue
            for block in cluster.blocks:
                if block.track == track:
                    source.seek(block.frame_position)
                    packet = source.read(block.frame_size)
                    assert len(packet) == block.frame_size
                    yield block, packet


opus = CDLL("libopus.so.0")
opus.opus_get_version_string.restype = c_char_p
opus.opus_packet_get_nb_samples.argtypes = (c_char_p, c_int, c_int)
opus.opus_packet_get_nb_samples.restype = c_int
opus.opus_decoder_create.argtypes = (c_int, c_int, POINTER(c_int))
opus.opus_decoder_create.restype = c_void_p
opus.opus_decode_float.argtypes = (c_void_p, POINTER(c_ubyte), c_int, POINTER(c_float), c_int, c_int)
opus.opus_decode_float.restype = c_int
opus.opus_decoder_destroy.argtypes = (c_void_p,)
opus.opus_decoder_destroy.restype = None


def direct_decode(packets):
    error = c_int()
    decoder = opus.opus_decoder_create(RATE, 2, byref(error))
    assert decoder and error.value == 0
    samples = array("f")
    output = (c_float * (5760 * 2))()
    try:
        for data in packets:
            payload = (c_ubyte * len(data)).from_buffer_copy(data)
            frames = opus.opus_decode_float(decoder, payload, len(data), output, 5760, 0)
            assert frames > 0
            samples.extend(output[:frames * 2])
    finally:
        opus.opus_decoder_destroy(decoder)
    return samples


def signal_metrics(reference, actual, first_pts, origin, transient=None):
    assert len(reference) == len(actual)
    rows = []
    for channel in range(2):
        left, right = reference[channel::2], actual[channel::2]
        energy = sum(x * x for x in left)
        error = sum((x - y) ** 2 for x, y in zip(left, right))
        snr = 10 * log10(energy / error)
        correlation = sum(x * y for x, y in zip(left, right)) / sqrt(energy * sum(y * y for y in right))
        begin, end = transient or (0, min(len(left), 4800))
        lag = best_lag(left, right, begin, end)
        position_ms = 1000 * (first_pts - origin + lag / RATE)
        tail_ratio = None
        if transient is None:
            tail_ratio = sum(y * y for y in right[-240:]) / sum(x * x for x in left[-240:])
        rows.append({
            "snrDb": round(snr, 6),
            "correlation": round(correlation, 6),
            "positionErrorMs": round(position_ms, 6),
            "tailEnergyRatio": round(tail_ratio, 6) if tail_ratio is not None else None,
            "status": "PASS" if snr >= 20 and correlation >= .98 and abs(position_ms) <= 1
            and (tail_ratio is None or tail_ratio > .1) else "FAIL",
        })
    return rows


def best_lag(reference, actual, begin, end):
    def correlation(lag):
        start = max(begin, -lag)
        stop = min(end, len(actual) - lag)
        x, y = reference[start:stop], actual[start + lag:stop + lag]
        scale = sqrt(sum(value * value for value in x) * sum(value * value for value in y))
        return sum(a * b for a, b in zip(x, y)) / scale if scale else -1
    return max(range(-96, 97), key=correlation)


def ff_decode(path, kind, seek=None, start=None):
    options = ("-seek_timestamp", "1", "-ss", str(seek)) if seek is not None else ()
    if kind == "yuv":
        codec = ("-c:v", "libvpx")
        filters = ("-vf", f"trim=start={start}") if start is not None else ()
        output = ("-map", "0:v", *filters, "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo")
    else:
        codec = ()
        filters = ("-af", f"atrim=start={start}") if start is not None else ()
        output = ("-map", "0:a", *filters, "-f", kind)
    return run("ffmpeg", "-v", "error", *options, "-copyts", *codec, "-i", str(path), *output, "-")


def flash_frames(video):
    size = WIDTH * HEIGHT * 3 // 2
    return [index // size for index in range(0, len(video), size) if video[index] > 128]


def inspect_video(path, origin, count):
    source = path.with_suffix(".i420").read_bytes()
    decoded = ff_decode(path, "yuv")
    size = WIDTH * HEIGHT * 3 // 2
    assert len(source) == len(decoded) == count * size
    frames = probe(path, "-select_streams", "v", "-show_frames", "-show_entries", "frame=pts_time")["frames"]
    assert [round(float(frame["pts_time"]), 6) for frame in frames] == [
        round(origin + index / 25, 6) for index in range(count)
    ]
    pixel_error = max(abs(x - y) for x, y in zip(source, decoded))
    assert pixel_error <= 3
    assert flash_frames(source) == flash_frames(decoded)
    return {"frames": count, "maxPixelError": pixel_error, "flashFrames": flash_frames(decoded),
            "firstPtsSeconds": origin, "lastPtsSeconds": round(origin + (count - 1) / 25, 6)}


def inspect(path, origin, expected_samples, video_count=0):
    container, clusters, audio_track = inspect_container(path)
    parsed = probe(path, "-select_streams", "a", "-show_streams", "-show_packets", "-show_data")
    assert [stream["codec_name"] for stream in parsed["streams"]] == ["opus"]
    head = hex_bytes(parsed["streams"][0]["extradata"])
    assert head[:8] == b"OpusHead" and head[9] == 2 and head[18] == 0
    preskip = int.from_bytes(head[10:12], "little")
    assert round(container["codecDelayNs"] * RATE / 1e9) == preskip
    tail_skip = parsed["packets"][-1]["side_data_list"][0]
    discard = round(container["discardPaddingNs"] * RATE / 1e9)
    assert tail_skip["discard_padding"] == discard
    packets = []
    elapsed = 0
    packet_samples = set()
    for (block, data), packet in zip(
        read_audio_packets(path, clusters, audio_track, min(clusters)), parsed["packets"], strict=True
    ):
        assert data == hex_bytes(packet["data"]) and block.payload_position == int(packet["pos"])
        assert round(float(packet["pts_time"]), 6) == round(origin + (elapsed - preskip) / RATE, 6)
        assert round(block.timestamp, 6) == round(origin + elapsed / RATE, 6)
        samples = opus.opus_packet_get_nb_samples(data, len(data), RATE)
        assert samples > 0
        elapsed += samples
        packet_samples.add(samples)
        packets.append(data)
    direct = direct_decode(packets)[preskip * 2:(elapsed - discard) * 2]
    compatible = array("f", ff_decode(path, "f32le"))
    reference = array("f", path.with_suffix(".f32").read_bytes())
    frames = probe(path, "-select_streams", "a", "-show_frames", "-show_entries", "frame=pts_time,nb_samples")["frames"]
    assert frames[0]["nb_samples"] == opus.opus_packet_get_nb_samples(packets[0], len(packets[0]), RATE) - preskip
    pts = float(frames[0]["pts_time"])
    end = float(frames[-1]["pts_time"]) + frames[-1]["nb_samples"] / RATE
    assert len(reference) == len(direct) == expected_samples * 2
    assert len(compatible) == sum(frame["nb_samples"] for frame in frames) * 2 == len(direct)
    assert abs(pts - origin) <= 1 / RATE and abs(end - (origin + expected_samples / RATE)) <= 1 / RATE
    result = {
        "sha256": sha256(path.read_bytes()).hexdigest(),
        "container": container,
        "packets": len(packets),
        "opusPacketSamples48k": sorted(packet_samples),
        "decodedSamples48k": {"libopus": len(direct) // 2, "ffmpeg": len(compatible) // 2},
        "ffmpegAudioFirstPtsSeconds": pts,
        "ffmpegAudioEndSeconds": round(end, 9),
    }
    if path.stem != "FLASH-BEEP":
        transient = (48000, 48017) if path.stem == "Q2-SHORT-CLIP" else None
        result.update(
            libopus=signal_metrics(reference, direct, origin, origin, transient),
            ffmpeg=signal_metrics(reference, compatible, pts, origin, transient),
        )
    if video_count:
        result["video"] = inspect_video(path, origin, video_count)
    return result, reference, direct, clusters, audio_track


def sync(path):
    result, reference, direct, clusters, audio_track = inspect(path, 0, 240000, 125)
    pixels = ff_decode(path, "yuv")
    pcm = array("f", ff_decode(path, "f32le"))
    movie = ff_decode(path, "s16le")
    frame_size = WIDTH * HEIGHT * 3 // 2
    events = [12, 37, 87]
    assert result["video"]["flashFrames"] == events

    def detect(sync_pcm, start, received):
        assert received == [frame for frame in events if frame >= start * 25]
        lags = []
        # Locate the known beep in the samples within two milliseconds of each detected flash.
        dry = reference[::2]
        padded = array("f", [0]) * round(start * RATE) + sync_pcm[::2]
        for frame in received:
            sample = frame * 1920
            lag = best_lag(dry, padded, sample, sample + 1200)
            assert abs(lag) <= 48
            lags.append({"flashPtsSeconds": frame / 25, "beepSample": sample + lag, "offsetSamples": lag})
        return lags

    result["linearSync"] = detect(pcm, 0, flash_frames(pixels))
    result["seek"] = []
    for cue, seek, start in [(1, 1.02, 1.08), (3, 3.02, 3.08)]:
        point, = (point for point in result["container"]["cues"] if point["seconds"] == cue)
        position = point["clusterPosition"]
        cluster = clusters[position]
        keyframe = cluster.blocks[0]
        landed = probe(path, "-read_intervals", f"{seek}%+0.1", "-show_packets")["packets"][0]
        assert float(landed["pts_time"]) == cue and "K" in landed["flags"]
        landed_position = int(landed["pos"])
        assert position < landed_position == keyframe.payload_position < cluster.end_position
        frames = ff_decode(path, "yuv", seek, start)
        audio = ff_decode(path, "s16le", seek, start)
        floats = array("f", ff_decode(path, "f32le", seek, start))
        origin_frame = round(start * 25)
        origin_sample = round(start * RATE)
        assert frames == pixels[origin_frame * frame_size:] and audio == movie[origin_sample * 4:]
        f32_error = max(abs(a - b) for a, b in zip(pcm[origin_sample * 2:], floats, strict=True))
        assert f32_error < 1e-7

        seek_packets = list(read_audio_packets(path, clusters, audio_track, position))
        first_audio = seek_packets[0][0]
        assert position < first_audio.payload_position < cluster.end_position
        packet_start_sample = round(first_audio.timestamp * RATE) - round(result["container"]["codecDelayNs"] * RATE / 1e9)
        preroll = origin_sample - packet_start_sample
        assert preroll >= round(result["container"]["seekPreRollNs"] * RATE / 1e9)
        tail = round(result["container"]["discardPaddingNs"] * RATE / 1e9)
        decoded = direct_decode(packet for _, packet in seek_packets)
        direct_seek = decoded[preroll * 2:len(decoded) - tail * 2]
        direct_error = max(abs(a - b) for a, b in zip(direct_seek, direct[origin_sample * 2:], strict=True))
        assert direct_error < 1e-7
        assert [round(x * 32768) for x in direct_seek] == [round(x * 32768) for x in direct[origin_sample * 2:]]

        result["seek"].append({
            "requestSeconds": seek, "cueSeconds": cue, "cueClusterPosition": position,
            "cueClusterEndPosition": cluster.end_position,
            "ffmpegVideoPacketPosition": landed_position, "mkvinfoVideoBlockPayloadPosition": keyframe.payload_position,
            "libopusFirstPacketPosition": first_audio.frame_position,
            "libopusFirstBlockTimestampSeconds": first_audio.timestamp,
            "comparisonStartSeconds": start, "endSeconds": 5,
            "videoFrames": len(frames) // frame_size, "videoBitExact": True,
            "audioSamples48k": len(audio) // 4, "audioS16BitExact": True,
            "ffmpegAudioF32MaxAbsError": f32_error, "libopusAudioF32MaxAbsError": direct_error,
            "libopusPrerollSamples": preroll,
            "sync": detect(floats, start, [index + origin_frame for index in flash_frames(frames)]),
        })
    return result


def main(directory):
    inputs = [
        ("G07", 0, 960, 0), ("G08", .125, 960, 0),
        ("G09", 0, 961, 0), ("G10", .125, 961, 0),
        ("G11", 0, 48000, 25), ("G12", .125, 48000, 25),
        ("G13", 0, 48123, 0), ("G14", .125, 48123, 0),
        ("G15", 0, 48000, 0), ("G16", .125, 48000, 0),
        ("Q2-44100-882", 0, 960, 0), ("Q2-44100-883", 0, 962, 0),
        ("Q2-SHORT-CLIP", 0, 480000, 0),
    ]
    rows = {name: inspect(directory / (name + ".webm"), origin, samples, video)[0]
            for name, origin, samples, video in inputs}
    rows["FLASH-BEEP"] = sync(directory / "FLASH-BEEP.webm")
    print(json.dumps({
        "versions": {
            "ffmpeg": run("ffmpeg", "-version").decode().splitlines()[0],
            "ffprobe": run("ffprobe", "-version").decode().splitlines()[0],
            "mkvinfo": run(MKVINFO, "--version").decode().strip(),
            "opus": opus.opus_get_version_string().decode(),
        },
        "rows": rows,
    }, indent=2))
    if any(row["status"] == "FAIL" for result in rows.values()
           for kind in ("libopus", "ffmpeg") for row in result.get(kind, [])):
        sys.exit(1)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
