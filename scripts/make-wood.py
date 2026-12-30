#!/usr/bin/env python3
"""Regenerates the seamless wood textures in www/wood. Needs numpy and Pillow."""
from pathlib import Path
import numpy as np
from PIL import Image

OUT = Path(__file__).resolve().parent.parent / 'app/src/main/assets/www/wood'
rng = np.random.default_rng(7)

def noise(h, w, sy, sx):
    """Smooth noise that wraps at the edges, stretched by sy and sx pixels."""
    f = np.fft.rfft2(rng.standard_normal((h, w)))
    fy, fx = np.fft.fftfreq(h)[:, None], np.fft.rfftfreq(w)[None]
    n = np.fft.irfft2(f * np.exp(-2 * np.pi**2 * ((fy * sy)**2 + (fx * sx)**2)), (h, w))
    return (n - n.mean()) / n.std()

def grain(h, w, rings):
    """Horizontal grain, roughly -1 to 1."""
    y = np.arange(h)[:, None] / h
    lines = np.sin(2 * np.pi * (rings * y + 0.55 * noise(h, w, h / 14, w / 5)))
    return 0.35 * lines + 0.3 * noise(h, w, 1.2, 70) + 0.2 * noise(h, w, 0.6, 18) + 0.25 * noise(h, w, 20, 120)

def save(name, g, dark, light, shade=1.0):
    t = np.clip(0.5 + 0.28 * g, 0, 1)[..., None]
    rgb = (np.array(dark) * (1 - t) + np.array(light) * t) * shade
    Image.fromarray(np.clip(rgb, 0, 255).astype('uint8')).save(OUT / f'{name}.webp', quality=72, method=6)

rail = grain(160, 1024, 7)
boards, seams = [], np.ones((512, 640, 1))
for i in range(4): # the back of the case: four upright boards
    boards.append(grain(160, 512, 5).T + rng.uniform(-0.5, 0.5))
    seams[:, i * 160:i * 160 + 2] = 0.45
    seams[:, i * 160 + 2:i * 160 + 4] = 1.12
back = np.concatenate(boards, axis=1)

for theme, dark, light, depth in [
    ('light', (150, 98, 52), (206, 154, 96), 0.62),
    ('sepia', (98, 54, 28), (156, 94, 52), 0.60),
    ('dark', (40, 29, 24), (74, 55, 45), 0.62),
]:
    save(f'{theme}-rail', rail, dark, light)
    save(f'{theme}-back', back, dark, light, seams * depth)
