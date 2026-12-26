import sys
import subprocess as sp, json,pathlib
paths = sorted(pathlib.Path(sys.argv[1]).glob('pcm-*.wav'))
if len(paths) != 8 or not __debug__:
    raise ValueError('Expected 8 outputs and enabled assertions')
for path in paths:
    r,b,c=map(int,path.stem.split('-')[1:])
    info=json.loads(sp.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(path)]))['streams'][0]
    assert (int(info['sample_rate']), info['channels'],info['bits_per_sample'],info['duration_ts'])==(r,c,b,r+1)
    raw=path.read_bytes()
    assert raw[:4]==b'RIFF' and raw[8:16]==b'WAVEfmt ' and raw[36:40]==b'data'
    stride=c*b//8
    assert int.from_bytes(raw[32:34],'little')==stride and int.from_bytes(raw[40:44],'little')==(r+1)*stride
    assert int(sp.check_output(['sox','--i','-s',str(path)]))==r+1
    decoded=sp.check_output(['sox',str(path),'-D','-t','raw','-L','-b',str(b),'-e','signed-integer','-'])
    expected=b''.join(((((i*179+ch*61)%2048)-1024) * (1<<(b-11))).to_bytes(b//8,'little',signed=True) for i in range(17,r+18) for ch in range(c))
    assert decoded==expected
    print(path.name,len(decoded))
