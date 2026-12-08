"""End-of-turn detection with Smart Turn v3 (pipecat-ai/smart-turn-v3, BSD-2).

A short pause doesn't mean the user has finished ("open the, um... browser"). Smart
Turn listens to the last 8 s of the utterance (intonation, not words) and says whether
the turn sounds finished, so Jarvis can answer after ~0.4 s of silence instead of a
fixed 0.9 s, and wait longer when the user is only pausing. ~10-30 ms on the CPU.

The model takes Whisper-style log-mel features; they are computed here with numpy
(matching transformers' WhisperFeatureExtractor) to avoid a transformers dependency."""
import logging
import time

import numpy as np

log = logging.getLogger("jarvis.turn")

RATE = 16000
WINDOW = 8 * RATE
N_FFT, HOP, N_MELS = 400, 160, 80


def _hz_to_mel(f):
    """Slaney mel scale (as librosa / transformers with mel_scale="slaney")."""
    f = np.asarray(f, dtype=np.float64)
    f_sp, min_log_hz, min_log_mel, logstep = 200.0 / 3, 1000.0, 15.0, np.log(6.4) / 27.0
    return np.where(f >= min_log_hz, min_log_mel + np.log(np.maximum(f, 1e-10) / min_log_hz) / logstep,
                    f / f_sp)


def _mel_to_hz(m):
    m = np.asarray(m, dtype=np.float64)
    f_sp, min_log_hz, min_log_mel, logstep = 200.0 / 3, 1000.0, 15.0, np.log(6.4) / 27.0
    return np.where(m >= min_log_mel, min_log_hz * np.exp(logstep * (m - min_log_mel)), f_sp * m)


def mel_filters() -> np.ndarray:
    """(80, 201) triangular filters, Slaney-normalised, 0-8000 Hz."""
    fft_freqs = np.linspace(0, RATE // 2, N_FFT // 2 + 1)
    mels = np.linspace(_hz_to_mel(0.0), _hz_to_mel(8000.0), N_MELS + 2)
    freqs = _mel_to_hz(mels)
    diff = np.diff(freqs)
    slopes = freqs[None, :] - fft_freqs[:, None]
    down = -slopes[:, :-2] / diff[:-1]
    up = slopes[:, 2:] / diff[1:]
    fb = np.maximum(0.0, np.minimum(down, up))
    fb *= (2.0 / (freqs[2:N_MELS + 2] - freqs[:N_MELS]))[None, :]
    return fb.T.astype(np.float32)


_FILTERS = mel_filters()
_WINDOW_FN = np.hanning(N_FFT + 1)[:-1].astype(np.float32)  # periodic Hann


def features(pcm: np.ndarray) -> np.ndarray:
    """float32 16 kHz audio -> (1, 80, 800) model input: the last 8 s, zero-padded at
    the start, normalised, log-mel."""
    x = np.asarray(pcm, dtype=np.float32)[-WINDOW:]
    if len(x) < WINDOW:
        x = np.concatenate([np.zeros(WINDOW - len(x), np.float32), x])
    x = (x - x.mean()) / np.sqrt(x.var() + 1e-7)
    x = np.pad(x, N_FFT // 2, mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(x, N_FFT)[::HOP]  # (801, 400)
    power = np.abs(np.fft.rfft(frames * _WINDOW_FN, axis=1)) ** 2       # (801, 201)
    mel = _FILTERS @ power.T.astype(np.float32)                          # (80, 801)
    logm = np.log10(np.maximum(mel, 1e-10))[:, :-1]
    logm = np.maximum(logm, logm.max() - 8.0)
    return ((logm + 4.0) / 4.0)[None].astype(np.float32)


class TurnDetector:
    def __init__(self, model_path: str, threads: int = 1):
        import onnxruntime as ort

        so = ort.SessionOptions()
        so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        so.inter_op_num_threads = 1
        so.intra_op_num_threads = threads
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.session = ort.InferenceSession(model_path, sess_options=so, providers=["CPUExecutionProvider"])
        self.complete_prob(np.zeros(RATE, np.float32))  # warm up
        log.info("turn detector ready (%s)", model_path.rsplit("/", 1)[-1])

    def complete_prob(self, pcm: np.ndarray) -> float:
        """Probability (0-1) that the speaker has finished their turn."""
        t = time.monotonic()
        p = float(self.session.run(None, {"input_features": features(pcm)})[0].ravel()[0])
        log.debug("turn complete p=%.2f (%.0f ms)", p, (time.monotonic() - t) * 1000)
        return p
