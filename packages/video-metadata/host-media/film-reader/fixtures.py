"""Generate film-reader media and independent decoder references in an empty scratch directory."""
import ctypes as c
import hashlib
import json
import math
import pathlib
import struct
import subprocess
import sys

WIDTH, HEIGHT, FPS = 96, 64, 24
FRAME_BYTES = WIDTH * HEIGHT * 3 // 2
PCM_TOLERANCE = 0.00001


def run(*args):
    return subprocess.check_output(args)


def ffprobe(path, *args):
    return json.loads(run("ffprobe", "-v", "error", *args, "-of", "json", str(path)))


def ffmpeg(*args):
    return run("ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", *args)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def packet_bytes(dump):
    return bytes.fromhex(" ".join(line.split(": ", 1)[1].split("  ", 1)[0]
                                 for line in dump.splitlines() if line))


def opus_pcm(path, channels):
    """Decode FFprobe payloads with libopus. Derive trim only from the actual stream."""
    info = ffprobe(path, "-select_streams", "a:0", "-show_streams", "-show_packets", "-show_data")
    header = packet_bytes(info["streams"][0]["extradata"])
    assert header.startswith(b"OpusHead") and header[9] == channels and header[18] == 0
    skip = int.from_bytes(header[10:12], "little")
    assert int.from_bytes(header[16:18], "little", signed=True) == 0
    opus = c.CDLL("libopus.so.0")
    opus.opus_get_version_string.restype = c.c_char_p
    opus.opus_decoder_create.argtypes = [c.c_int32, c.c_int, c.POINTER(c.c_int)]
    opus.opus_decoder_create.restype = c.c_void_p
    opus.opus_decoder_destroy.argtypes = [c.c_void_p]
    opus.opus_decode_float.argtypes = [c.c_void_p, c.c_char_p, c.c_int32, c.POINTER(c.c_float),
                                      c.c_int, c.c_int]
    error = c.c_int()
    state = opus.opus_decoder_create(48000, channels, c.byref(error))
    assert error.value == 0 and state
    output = (c.c_float * (5760 * channels))()
    pcm = bytearray()
    padding = 0
    try:
        for i, packet in enumerate(info["packets"]):
            data = packet_bytes(packet["data"])
            assert len(data) == int(packet["size"])
            frames = opus.opus_decode_float(state, data, len(data), output, 5760, 0)
            assert frames > 0
            pcm.extend(c.string_at(output, frames * channels * 4))
            for side_data in packet.get("side_data_list", []):
                if side_data["side_data_type"] == "Skip Samples":
                    assert not side_data["skip_samples"] and i == len(info["packets"]) - 1
                    padding = side_data["discard_padding"]
    finally:
        opus.opus_decoder_destroy(state)
    clip = pcm[skip * channels * 4:len(pcm) - padding * channels * 4]
    return bytes(clip), skip, opus.opus_get_version_string().decode()


def create(directory, name, rate, frames, samples, offset=0):
    webm = name.endswith(".webm")
    path = directory / name
    pattern = (f"aevalsrc=0.16*sin(2*PI*997*t)|0.12*sin(2*PI*613*t)"
               f":s={rate}:c=stereo")
    video_options = ["-c:v", "libvpx", "-auto-alt-ref", "0",
                     "-c:a", "libopus", "-b:a", "64k"] if webm else [
        "-c:v", "libx264", "-bf", "2", "-color_primaries", "bt709", "-color_trc", "bt709",
        "-colorspace", "bt709", "-c:a", "aac", "-movie_timescale", "7056000",
        "-movflags", "+faststart+write_colr", "-bsf:v", f"setts=pts=PTS:dts=DTS:duration=1/(TB*{FPS})",
    ]
    # FFmpeg 7 can propagate unknown source tags through trim despite the encoder flags.
    color = "" if webm else ",setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709"
    video_shift = f",setpts=PTS+{offset}/TB" if offset and not webm else ""
    ffmpeg("-y", "-f", "lavfi", "-i", f"testsrc2=size={WIDTH}x{HEIGHT}:rate={FPS}",
           "-f", "lavfi", "-i", pattern, "-filter_complex_threads", "1",
           "-filter_complex", f"[0:v]trim=end_frame={frames}{video_shift}{color}[v];[1:a]atrim=end_sample={samples}[a]",
           "-map", "[v]", "-map", "[a]", "-fps_mode", "passthrough", "-threads", "1", "-g", "6", "-pix_fmt", "yuv420p",
           "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
           "-output_ts_offset", str(offset if webm else 0), *video_options, str(path))
    raw_options = [] if webm else ["-ignore_editlist", "1"]
    original = ffprobe(path, *raw_options, "-select_streams", "v:0", "-show_streams", "-show_frames",
                       "-show_entries", "stream=codec_name,time_base:frame=pts,key_frame")
    presentation = ffprobe(path, "-show_streams", "-show_entries",
                           "stream=codec_name,start_pts,time_base,sample_rate,duration_ts")
    video = ffmpeg(*raw_options, "-c:v", "libvpx" if webm else "h264", "-i", str(path),
                   "-map", "0:v:0", "-pix_fmt", "yuv420p", "-fps_mode", "passthrough",
                   "-threads", "1", "-f", "rawvideo", "pipe:1")
    compatibility_pcm = ffmpeg("-i", str(path), "-map", "0:a:0", "-c:a", "pcm_f32le",
                               "-f", "f32le", "pipe:1")
    if webm:
        pcm, head, decoder = opus_pcm(path, 2)
        observed = len(compatibility_pcm) // 8
        max_error = None
        if len(compatibility_pcm) == len(pcm):
            max_error = max(abs(a[0] - b[0]) for a, b in zip(
                struct.iter_unpack("<f", compatibility_pcm), struct.iter_unpack("<f", pcm)))
            assert math.isfinite(max_error)
        compatibility = {
            "status": "PASS" if max_error is not None and max_error <= PCM_TOLERANCE else "FAIL",
            "samplesPerChannel": observed,
            "maxPcmError": max_error,
            "tolerance": PCM_TOLERANCE,
            "sha256": digest(compatibility_pcm),
        }
    else:
        audio_packets = ffprobe(path, "-select_streams", "a:0", "-show_packets")["packets"]
        head = audio_packets[0].get("side_data_list", [{}])[0].get("skip_samples", 0)
        # Native AAC returns whole output frames. ffprobe's declared presented packet durations
        # bound the decoded bytes independently of the reader's edit-list and packet parser.
        presented = int(presentation["streams"][1]["duration_ts"])
        assert presented <= len(compatibility_pcm) // 8
        pcm, decoder = compatibility_pcm[:presented * 8], "FFmpeg AAC"
        compatibility = None
    actual_frames = original["frames"]
    assert len(video) == len(actual_frames) * FRAME_BYTES == frames * FRAME_BYTES
    assert len(pcm) == samples * 8, (name, len(pcm) // 8, samples)
    (directory / (name + ".f32")).write_bytes(pcm)
    record = {
        "name": name, "sha256": digest(path.read_bytes()), "bytes": path.stat().st_size,
        "size": [WIDTH, HEIGHT], "frameRate": FPS, "rate": rate, "channels": 2,
        "samplesPerChannel": samples, "sampleStart": head, "pcmSha256": digest(pcm),
        "pcmReference": decoder, "ffmpegOpusCompatibility": compatibility,
        "presentationStreams": presentation["streams"],
        "videoTimebase": original["streams"][0]["time_base"],
        "frames": [
            {"pts": frame["pts"], "key": frame["key_frame"],
             "sha256": digest(video[i * FRAME_BYTES:(i + 1) * FRAME_BYTES])}
            for i, frame in enumerate(actual_frames)
        ],
    }
    independent = json.loads(run("mkvmerge", "-J", str(path)))
    video_track, audio_track = independent["tracks"]
    assert video_track["properties"]["pixel_dimensions"] == f"{WIDTH}x{HEIGHT}"
    assert audio_track["properties"]["audio_sampling_frequency"] == rate
    assert audio_track["properties"]["audio_channels"] == 2
    expected_codecs = ("VP8", "Opus") if webm else ("AVC/H.264/MPEG-4p10", "AAC")
    assert (video_track["codec"], audio_track["codec"]) == expected_codecs
    record["mkvmerge"] = "PASS"
    if webm:
        report = run("mkvinfo", "-a", str(path)).decode()
        assert "Codec ID: V_VP8" in report and "Codec ID: A_OPUS" in report
        assert "Codec-inherent delay:" in report and "Discard padding:" in report
        assert "Cue cluster position:" in report
        record["mkvinfo"] = "PASS"
    return record


def invalid_inputs(directory):
    webm = (directory / "vp8-opus.webm").read_bytes()
    mp4 = (directory / "avc-aac.mp4").read_bytes()
    damaged = bytearray(webm)
    pos = damaged.index(b"\x9d\x01\x2a")
    damaged[pos] = 0
    (directory / "broken-key.webm").write_bytes(damaged)
    corrupted = bytearray(mp4)
    table = corrupted.index(b"stco")
    struct.pack_into(">I", corrupted, table + 12, 1)
    (directory / "broken-offset.mp4").write_bytes(corrupted)
    (directory / "truncated.webm").write_bytes(webm[:-19])
    (directory / "truncated.mp4").write_bytes(mp4[:-19])
    (directory / "foreign.bin").write_bytes(b"not a film container")
    (directory / "wrong-codec.webm").write_bytes(webm.replace(b"V_VP8", b"V_VP9", 1))
    bad_audio = bytearray(mp4)
    first = ffprobe(directory / "avc-aac.mp4", "-select_streams", "a:0",
                    "-show_packets")["packets"][0]
    start, size = int(first["pos"]), int(first["size"])
    bad_audio[start:start + size] = b"\xff" * size
    (directory / "broken-aac.mp4").write_bytes(bad_audio)
    wrong_mp4 = bytearray(mp4)
    description = wrong_mp4.index(b"stsd") + 16
    assert wrong_mp4[description:description + 4] == b"avc1"
    wrong_mp4[description:description + 4] = b"hev1"
    (directory / "wrong-codec.mp4").write_bytes(wrong_mp4)
    return {
        "broken-key.webm": "VP8 keyframe signature",
        "broken-offset.mp4": "mdat coverage",
        "truncated.webm": "Truncated WebM",
        "truncated.mp4": "truncated box",
        "foreign.bin": "Unsupported film container",
        "wrong-codec.webm": "VP8 and Opus",
        "wrong-codec.mp4": "requires one avc1",
        "broken-aac.mp4": "Audio decode failed",
    }


def main(directory):
    directory.mkdir(parents=True, exist_ok=True)
    results = [
        create(directory, "vp8-opus.webm", 48000, 24, 48000),
        create(directory, "avc-aac.mp4", 48000, 24, 48000),
        create(directory, "offset-short.webm", 48000, 1, 241, 0.25),
        create(directory, "offset-44100.mp4", 44100, 6, 11025, 0.25),
    ]
    report = {
        "tools": {name: run(name, flag).decode().splitlines()[0]
                  for name, flag in [("ffmpeg", "-version"), ("ffprobe", "-version"),
                                     ("mkvinfo", "--version"), ("mkvmerge", "--version")]},
        "fixtures": results,
        "invalid": invalid_inputs(directory),
    }
    (directory / "reference.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main(pathlib.Path(sys.argv[1]))
