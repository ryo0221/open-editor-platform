"""Verify the generated test signal with independent decoders. No application imports."""
import array
import json
import math
import subprocess
import sys
from fractions import Fraction
from pathlib import Path

path = Path(sys.argv[1])
def require(ok, message):
    if not ok:
        raise ValueError(message)

def decode(*args):
    return subprocess.check_output(["ffmpeg", "-v", "error", "-xerror", "-i", str(path), *args, "pipe:1"])

info = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_streams",
    "-of", "json", str(path)]))["streams"]
require(len(info) == 2, "Expected two streams")
video, audio = [next(s for s in info if s["codec_type"] == k) for k in ("video","audio")]
for stream in info:
    require(Fraction(stream["duration"]) == 10 and Fraction(stream["start_time"]) == 0,
            "Presentation interval mismatch")
require(video["codec_name"] == "h264" and Fraction(video["avg_frame_rate"]) == 25
        and (video["width"], video["height"]) == (320,180), "Video profile")
require(audio["codec_name"] == "aac" and audio["channels"] == 1 and audio["sample_rate"] == "48000", "Audio profile")
frames = decode("-an","-fps_mode","passthrough","-pix_fmt","rgb24","-f","rawvideo")
size = 320 * 180 * 3
require(len(frames) == 250 * size, "Unexpected frame count")
pts = subprocess.check_output(["ffprobe","-v","error","-select_streams","v:0","-show_frames",
    "-show_entries","frame=pts_time","-of","json",str(path)])
require([Fraction(row["pts_time"]) for row in json.loads(pts)["frames"]] ==
        [Fraction(i,25) for i in range(250)], "Frame timestamps")
for i in range(250):
    def pixel(x,y):
        start = size*i + (320*y+x)*3
        return frames[start:start+3]
    r, _, b = pixel(300,130)
    require((r-b if i<125 else b-r)>100, f"Cut or color at frame {i}")
    stripe = [x for x in range(320) if min(pixel(x,90))>210]
    left = 16 + 2 * (i % 125)
    require(stripe == list(range(left,left+8)), f"Frame position {i}")
    require((min(pixel(300,4))>210)==(i in (0,50,125,200,249)), f"Flash {i}")
pcm = array.array("f",decode("-vn","-f","f32le"))
if sys.byteorder != "little":
    pcm.byteswap()
require(480000 <= len(pcm) < 481024 and all(map(math.isfinite,pcm)), "Decoded sample extent")
# The MP4 presentation ends at 10s. A decoder may emit a partial trailing access unit.
ref = [.52*math.cos(2*math.pi*(600*i/48000+32000*(i/48000)**2)) for i in range(4096)]
def error(pos,a,b):
    return math.sqrt(sum((pcm[pos+i]-ref[i])**2 for i in range(a,b))/(b-a))
edges=[error(0,0,128),error(480000-4096,3968,4096)]
require(max(edges)<=.18, f"Edge RMSE {edges}")
offsets = []
for pos in (96000,240000,384000):
    delta=min(range(-1920,1921),key=lambda d:sum((pcm[pos+d+i]-ref[i])**2 for i in range(500,3500,29)))
    require(abs(delta)<=1 and error(pos+delta,0,4096)<.05, f"Marker at {pos}, delta {delta}")
    offsets.append(delta)
report = dict(frames=250,samples=480000,decoderExtra=len(pcm)-480000,edgeRMSE=edges,offsetSamples=offsets)
path.with_suffix(".decoded.json").write_text(json.dumps(report,indent=2),encoding="utf8")
print(report)
