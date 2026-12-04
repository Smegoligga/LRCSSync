#!/usr/bin/env python3
"""Development tool: makes test songs for measuring Sync all / Write lyrics accuracy.

Each song: lyric lines sung (espeak-ng, a different voice, pitch and speed per song, vibrato and some reverb)
over a generated band (chords, bass, drums), with an intro, verses, a repeated chorus, a bridge and instrumental
breaks, mixed at a chosen loudness. Writes songNN.wav (16 kHz mono) and songNN.json with the exact start of every
line (where the voice really starts, not where its file was placed).

    python3 make-songs.py OUT_DIR [count=12] [level=normal|easy|hard] [seed=1]
"""
import json, os, random, subprocess, sys, tempfile, wave
import numpy as np

SR = 16000
OUT = sys.argv[1]
COUNT = int(sys.argv[2]) if len(sys.argv) > 2 else 12
LEVEL = sys.argv[3] if len(sys.argv) > 3 else 'normal'
SEED = int(sys.argv[4]) if len(sys.argv) > 4 else 1
os.makedirs(OUT, exist_ok=True)

# Original lines, written for this test.
LINES = """I left the light on by the window
waiting for a sign that never came
the city hums a song I used to know
we were running out of reasons to stay
take me back to the summer of our youth
every road I take leads me home to you
the river carries all the words we never said
I can feel the morning in my bones
hold on a little longer through the night
there is a fire burning where the old house stood
we danced until the music faded out
paper planes are falling from the sky
you told me that the stars would wait for us
I keep your picture folded in my coat
the radio is playing our favourite tune
nobody else could ever take your place
we were young and we thought we could fly
the silence is louder than the rain
I will carry you across the open sea
there is gold in the dust of the highway
my heart is beating like a drum tonight
we can build a castle out of broken dreams
the train is leaving and I am not on it
I found a letter that you never sent
the winter came and took the colours away
I see your shadow dancing on the wall
we are only human after all
so tell me what you want me to believe
I would give it all to see you smile again
the clock is ticking but I cannot move
let the thunder roll across the valley
I can hear the ocean calling out my name
every little thing reminds me of you
the night is young and so are we
I walked a thousand miles to find the door
you are the reason that I keep on singing
the candles flicker as the evening falls
we never needed anything but time
somewhere a bell is ringing in the dark
I will be waiting at the end of the line
your voice is echoing inside my head
the garden grows where we planted our hopes
we were dreaming with our eyes wide open
I painted the sky in a thousand shades of blue
the wheels keep turning on this lonely road
you light me up like a firework in July
I am falling but I do not want to land
the mountains whisper secrets to the wind
tell me that tomorrow will be kinder
we will dance in the kitchen till the sun comes up""".strip().split('\n')

rnd = random.Random(SEED)
VOICES = ['en-us', 'en', 'en-us+m3', 'en+m2', 'en-us+f2', 'en+f3', 'en-gb-x-rp', 'en-us+m7']
LEVELS = {'easy': (7, 11), 'normal': (3, 7), 'hard': (-1, 3)}


def espeak(text, voice, speed, pitch):
    with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as f:
        path = f.name
    subprocess.run(['espeak-ng', '-v', voice, '-s', str(speed), '-p', str(pitch), '-a', '160', '-w', path, text], check=True)
    with wave.open(path) as w:
        sr, n = w.getframerate(), w.getnframes()
        x = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32) / 32768
    os.unlink(path)
    # resample to 16 kHz
    t = np.arange(int(len(x) * SR / sr)) * sr / SR
    return np.interp(t, np.arange(len(x)), x).astype(np.float32)


def sing(x):
    """Vibrato (a wobbly time warp) and a short room reverb, so it's less like plain speech."""
    n = len(x)
    rate, depth = rnd.uniform(4.5, 6.5), rnd.uniform(0.0006, 0.0014) * SR
    idx = np.arange(n) + depth * np.sin(2 * np.pi * rate * np.arange(n) / SR)
    y = np.interp(np.clip(idx, 0, n - 1), np.arange(n), x)
    out = y.copy()
    for d, g in [(int(0.031 * SR), 0.3), (int(0.047 * SR), 0.22), (int(0.071 * SR), 0.15)]:
        out[d:] += g * y[:-d]
    return out


def band(seconds, bpm):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    x = np.zeros(n, np.float32)
    beat = 60 / bpm
    roots = [rnd.choice([0, 5, 7, 9, 2, 4]) for _ in range(4)]
    for k in range(int(seconds / (beat * 4)) + 1):  # a chord per bar
        a, b = int(k * beat * 4 * SR), min(n, int((k + 1) * beat * 4 * SR))
        if a >= n:
            break
        r = roots[k % 4]
        tt = t[a:b]
        for semi in (r, r + 4, r + 7):
            f = 220 * 2 ** (semi / 12)
            for h in range(1, 5):
                x[a:b] += (0.05 / h) * np.sin(2 * np.pi * f * h * tt)
        x[a:b] += 0.12 * np.sin(2 * np.pi * 55 * 2 ** (r / 12) * tt)  # bass
    for k in range(int(seconds / beat) + 1):
        a = int(k * beat * SR)
        if a >= n:
            break
        L = min(n - a, int(0.25 * SR))
        tt = np.arange(L) / SR
        if k % 2 == 0:  # kick
            x[a:a + L] += 0.6 * np.sin(2 * np.pi * (50 + 80 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 12)
        else:  # snare
            x[a:a + L] += 0.25 * np.array([rnd.uniform(-1, 1) for _ in range(L)], np.float32) * np.exp(-tt * 18)
        h = int((k + 0.5) * beat * SR)  # hats
        if h < n:
            L2 = min(n - h, int(0.05 * SR))
            x[h:h + L2] += 0.06 * np.random.default_rng(k).uniform(-1, 1, L2) * np.exp(-np.arange(L2) / SR * 60)
    return x


def rms(x):
    return float(np.sqrt(np.mean(x ** 2)) + 1e-9)


for s in range(COUNT):
    voice = rnd.choice(VOICES)
    speed, base = rnd.randint(125, 165), rnd.randint(35, 65)
    pool = rnd.sample(LINES, 14)
    verse1, chorus, verse2, bridge = pool[0:4], pool[4:8], pool[8:12], pool[12:14]
    plan = [('verse', verse1), ('chorus', chorus), ('verse', verse2), ('chorus', chorus)]
    if rnd.random() < 0.6:
        plan += [('bridge', bridge), ('chorus', chorus)]
    t = rnd.uniform(2, 12)  # intro
    placed = []  # (start seconds, audio, text)
    for si, (kind, lines) in enumerate(plan):
        if si:
            t += rnd.uniform(4, 11) if rnd.random() < 0.4 else rnd.uniform(0.8, 2.0)
        for text in lines:
            x = sing(espeak(text, voice, speed + rnd.randint(-8, 8), max(0, min(99, base + rnd.randint(-12, 12)))))
            placed.append((t, x, text))
            t += len(x) / SR + rnd.uniform(0.15, 0.9)
    total = t + rnd.uniform(4, 10)
    music = band(total, rnd.randint(80, 130))
    vocal = np.zeros_like(music)
    truth = []
    for start, x, text in placed:
        a = int(start * SR)
        vocal[a:a + len(x)] += x[:len(vocal) - a]
        loud = np.nonzero(np.abs(x) > 0.02)[0]  # where the voice really starts in this clip
        truth.append({'text': text, 't': round((start + (loud[0] / SR if len(loud) else 0)) * 1000)})
    lo, hi = LEVELS[LEVEL]
    snr = rnd.uniform(lo, hi)
    vocal_on = vocal[np.abs(vocal) > 0.01]
    music *= rms(vocal_on) / (rms(music) * 10 ** (snr / 20))
    mix = vocal + music
    mix /= max(1.0, float(np.max(np.abs(mix))) / 0.95)
    name = f'song{s:02d}'
    with wave.open(os.path.join(OUT, name + '.wav'), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((mix * 32767).astype(np.int16).tobytes())
    json.dump({'voice': voice, 'speed': speed, 'snrDb': round(snr, 1), 'lines': truth}, open(os.path.join(OUT, name + '.json'), 'w'), indent=1)
    print(name, voice, speed, f'{snr:.1f} dB', f'{total:.0f} s', len(truth), 'lines')
