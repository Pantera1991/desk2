"""Przetwarza nagrania TTS na 3 wersje do oceny rozpoznawaniem mowy (16 kHz mono):
  1. czyste        - resampling 16 kHz + filtr jak prepare_stt_audio w Desk
  2. telefon       - 16 kHz -> ramki 20 ms IMA ADPCM (bitowo zgodne z remote_audio.rs) -> dekodowanie
  3. telefon_szum  - wersja telefoniczna + szum różowy 10 dB poniżej mowy (jak w tinyasr/przygotuj.py)

Użycie: python -I telefon_i_szum.py <folder próby> <silnik1> [silnik2 ...]
"""
import os
import subprocess
import sys
import numpy as np
import soundfile as sf
from scipy.signal import lfilter

RATE = 16000
FRAME_SAMPLES = 320  # 20 ms przy 16 kHz (remote_audio.rs)

INDEX_TABLE = (-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8)
STEP_TABLE = (
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
)


def encode_adpcm_frame(samples_i16: list[int], step_idx: int) -> tuple[bytes, int]:
    """Dokładny odpowiednik encode_adpcm z apps/desktop/src-tauri/src/remote_audio.rs."""
    if not samples_i16:
        return b"", step_idx
    predictor = int(samples_i16[0])
    index = max(0, min(88, int(step_idx)))
    rest = len(samples_i16) - 1
    odd_flag = 1 if (rest % 2 == 1) else 0
    out = bytearray()
    out.extend(int(predictor).to_bytes(2, "little", signed=True))
    out.append(index)
    out.append(odd_flag)
    pending = None
    for s in samples_i16[1:]:
        step = STEP_TABLE[index]
        diff = int(s) - predictor
        nibble = 0
        if diff < 0:
            nibble = 8
            diff = -diff
        delta = step >> 3
        if diff >= step:
            nibble |= 4
            diff -= step
            delta += step
        if diff >= (step >> 1):
            nibble |= 2
            diff -= step >> 1
            delta += step >> 1
        if diff >= (step >> 2):
            nibble |= 1
            delta += step >> 2
        if nibble & 8:
            predictor -= delta
        else:
            predictor += delta
        if predictor < -32768:
            predictor = -32768
        elif predictor > 32767:
            predictor = 32767
        index += INDEX_TABLE[nibble]
        if index < 0:
            index = 0
        elif index > 88:
            index = 88
        if pending is not None:
            out.append(pending | (nibble << 4))
            pending = None
        else:
            pending = nibble
    if pending is not None:
        out.append(pending)
    return bytes(out), index


def decode_adpcm_frame(packet: bytes) -> list[float]:
    """Dokładny odpowiednik decode_adpcm_f32 z apps/desktop/src-tauri/src/remote_audio.rs."""
    predictor = int.from_bytes(packet[0:2], "little", signed=True)
    index = packet[2]
    odd_flag = packet[3]
    nibble_bytes = packet[4:]
    sample_nibbles = len(nibble_bytes) * 2 - (1 if odd_flag == 1 else 0)
    out = [predictor / 32768.0]
    emitted = 0
    for byte in nibble_bytes:
        for shift in (0, 4):
            if emitted >= sample_nibbles:
                break
            nibble = (byte >> shift) & 0x0F
            step = STEP_TABLE[index]
            delta = step >> 3
            if nibble & 4:
                delta += step
            if nibble & 2:
                delta += step >> 1
            if nibble & 1:
                delta += step >> 2
            if nibble & 8:
                predictor -= delta
            else:
                predictor += delta
            if predictor < -32768:
                predictor = -32768
            elif predictor > 32767:
                predictor = 32767
            index += INDEX_TABLE[nibble]
            if index < 0:
                index = 0
            elif index > 88:
                index = 88
            out.append(predictor / 32768.0)
            emitted += 1
    return out


def adpcm_roundtrip(samples_f32: np.ndarray) -> np.ndarray:
    """Koduje i dekoduje sygnał 16 kHz w 20 ms ramkach IMA ADPCM z ciągłym step_index."""
    clamped = np.clip(np.where(np.isfinite(samples_f32), samples_f32, 0.0), -1.0, 1.0)
    i16 = np.round(clamped * 32767.0).astype(np.int16).tolist()
    step = 0
    out: list[float] = []
    for i in range(0, len(i16), FRAME_SAMPLES):
        frame = i16[i : i + FRAME_SAMPLES]
        if not frame:
            continue
        pkt, step = encode_adpcm_frame(frame, step)
        out.extend(decode_adpcm_frame(pkt))
    return np.asarray(out, dtype=np.float32)


def read_16k_mono(path: str) -> np.ndarray:
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"],
        capture_output=True,
        check=True,
        timeout=30,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32).copy()


def prepare_stt(x: np.ndarray) -> np.ndarray:
    """Obróbka jak prepare_stt_audio w Desk (górnoprzepustowy ~80 Hz + łagodne wzmocnienie + margines ciszy)."""
    if len(x) == 0:
        return np.zeros(int(0.5 * RATE), dtype=np.float32)
    y = lfilter([0.97, -0.97], [1, -0.97], x.astype(np.float64) - float(x[0]))
    peak = float(np.abs(y).max())
    if 0.015 < peak < 0.65:
        y = np.clip(y * min(0.72 / peak, 4.0), -1.0, 1.0)
    # 0.3s ciszy na początku i końcu, żeby STT nie ucinało pierwszej/ostatniej zgłoski
    pad = np.zeros(int(0.3 * RATE), dtype=np.float32)
    return np.concatenate([pad, y.astype(np.float32), pad])


def pink_noise(n: int, rng: np.random.Generator) -> np.ndarray:
    f = np.fft.rfft(rng.standard_normal(n))
    f[1:] /= np.sqrt(np.arange(1, len(f)))
    y = np.fft.irfft(f, n)
    rms = float(np.sqrt((y ** 2).mean()))
    return (y / rms).astype(np.float32) if rms > 0 else np.zeros(n, dtype=np.float32)


def add_noise_snr(x: np.ndarray, snr_db: float, rng: np.random.Generator) -> np.ndarray:
    # RMS mierzony na aktywnych fragmentach mowy (> 5% szczytu)
    peak = float(np.abs(x).max()) if len(x) else 0.0
    if peak < 1e-4:
        return x.copy()
    active = x[np.abs(x) > peak * 0.05]
    speech_rms = float(np.sqrt((active ** 2).mean())) if len(active) else float(np.sqrt((x ** 2).mean()))
    noise_rms = speech_rms / (10.0 ** (snr_db / 20.0))
    n = pink_noise(len(x), rng) * noise_rms
    return np.clip(x + n, -1.0, 1.0).astype(np.float32)


def main():
    if len(sys.argv) < 3:
        print("Użycie: python -I telefon_i_szum.py <folder próby> <silnik1> [silnik2 ...]")
        sys.exit(2)
    root = os.path.abspath(sys.argv[1])
    engines = sys.argv[2:]
    for eng in engines:
        src_dir = os.path.join(root, "audio", eng)
        if not os.path.isdir(src_dir):
            print(f"Pomijam brak folderu: {src_dir}")
            continue
        wavs = sorted(f for f in os.listdir(src_dir) if f.endswith(".wav") and not f.startswith(("extra_", "alt_")))
        lists = {"czyste": [], "telefon": [], "telefon_szum": []}
        rng = np.random.default_rng(42)
        for name in wavs:
            src_path = os.path.join(src_dir, name)
            x16 = read_16k_mono(src_path)
            tel = adpcm_roundtrip(x16)
            tel_szum = add_noise_snr(tel, 10.0, rng)
            for variant, sig in (
                ("czyste", prepare_stt(x16)),
                ("telefon", prepare_stt(tel)),
                ("telefon_szum", prepare_stt(tel_szum)),
            ):
                out_dir = os.path.join(root, "audio16k", eng, variant)
                os.makedirs(out_dir, exist_ok=True)
                out_path = os.path.join(out_dir, name)
                sf.write(out_path, sig, RATE, subtype="PCM_16")
                lists[variant].append(out_path)
        lst_dir = os.path.join(root, "listy")
        os.makedirs(lst_dir, exist_ok=True)
        for variant, paths in lists.items():
            with open(os.path.join(lst_dir, f"{eng}.{variant}.lst"), "w") as f:
                f.write("\n".join(paths) + "\n")
        print(f"OK {eng}: {len(wavs)} plików x 3 warianty")


if __name__ == "__main__":
    main()
