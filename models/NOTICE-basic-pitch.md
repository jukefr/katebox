# Basic Pitch (ONNX)

Model: **Basic Pitch** ICASSP 2022 (`nmp.onnx`), by Spotify AB.

- Upstream: https://github.com/spotify/basic-pitch
- ONNX mirror: https://huggingface.co/AEmotionStudio/basic-pitch-onnx-models
- License: **Apache-2.0** (commercial use permitted)
- Paper: Bittner, Bosch, Rubinstein, Meseguer-Brocal, Ewert,
  “A lightweight instrument-agnostic model for polyphonic note transcription
  and multipitch estimation”, ICASSP 2022.

We use Basic Pitch only to find long pitched notes (vocals, bass, synth,
pads) in the room track. Those become optional hold notes in the arcade
chart. The model runs on CPU through ONNX Runtime and is about 230 KB.

The original Spotify model and conversion are unmodified. See
`LICENSE-basic-pitch.txt` for the full Apache-2.0 text.
