"""Remove gradient banding from a wallpaper JPEG.

1. Find smooth regions (sky, soft shadows): where a pixel sits within ~2 code levels of its local average.
2. Re-smooth only those regions with a wide, edge-aware (normalized) blur, in float, so the 8-bit steps
   become a continuous ramp. Edges and real texture (dune ridges, daytime sand grain) are left untouched.
3. Upscale in float to the target width (Lanczos), so the browser isn't stretching 8-bit steps.
4. Add triangular (TPDF) dither of +/-1 level before quantizing back to 8 bits, so the ramp stays smooth.
"""
import sys
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, grey_dilation

src, dst, width, quality = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
seed = 7

a = np.asarray(Image.open(src).convert("RGB")).astype(np.float64)
H, W, _ = a.shape

def blur(x, s):
    return np.stack([gaussian_filter(x[..., c], s) for c in range(3)], -1) if x.ndim == 3 else gaussian_filter(x, s)

# 1. smoothness mask
dev = np.abs(a - blur(a, 6)).max(-1)
dev = gaussian_filter(dev, 6)                       # judge smoothness per region, not per pixel: no mottling
w = np.clip((1.6 - dev) / 0.9, 0, 1)
w = 1 - grey_dilation(1 - w, size=(9, 9))          # keep a safety margin around ridges and textured sand
w = gaussian_filter(w, 4)

# 2. edge-aware wide blur, two passes (medium then wide), blended by the mask
out = a.copy()
for sigma in (10, 22):
    num = blur(out * w[..., None], sigma)
    den = gaussian_filter(w, sigma)[..., None]
    sm = np.where(den > 1e-3, num / np.maximum(den, 1e-3), out)
    out = out * (1 - w[..., None]) + sm * w[..., None]

# 3. float upscale
newH = round(width * H / W)
def resize(ch, f):
    return np.asarray(Image.fromarray(ch.astype(np.float32), "F").resize((width, newH), f)).astype(np.float64)
from scipy.ndimage import minimum_filter, maximum_filter
up = []
for c in range(3):
    lz, bl = resize(out[..., c], Image.LANCZOS), resize(out[..., c], Image.BILINEAR)
    up.append(np.clip(lz, minimum_filter(bl, 3), maximum_filter(bl, 3)))   # Lanczos sharpness without ringing halos
up = np.stack(up, -1)

# 4. TPDF dither and quantize
rng = np.random.default_rng(seed)
noise = rng.random(up.shape) - rng.random(up.shape)
q = np.clip(np.round(up + noise), 0, 255).astype(np.uint8)
Image.fromarray(q, "RGB").save(dst, quality=quality, subsampling=0, optimize=True, progressive=True)
print(dst, q.shape, "smooth-mask coverage %.0f%%" % (100 * w.mean()))
