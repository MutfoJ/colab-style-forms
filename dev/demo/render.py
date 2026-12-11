"""Renders the README images and the demo GIF / MP4 with headless Edge (or Chrome) and ffmpeg.

    npm run preview:model                      # build dev/panel-preview/model.js
    python dev/demo/make_plots.py              # plots shown in the scene
    python -m http.server 5179 --bind 127.0.0.1   # from the repo root, in another terminal
    python dev/demo/render.py                  # writes images/*.png, images/demo.gif, images/demo.mp4
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

BASE = os.environ.get("DEMO_BASE", "http://127.0.0.1:5179/dev/demo/")
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
IMAGES = os.path.join(ROOT, "images")
BROWSERS = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    "google-chrome",
    "chromium",
]
BROWSER = next((b for b in BROWSERS if shutil.which(b) or os.path.exists(b)), None)
PROFILE = tempfile.mkdtemp(prefix="demo-browser-")


def browser(*args):
    cmd = [BROWSER, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
           f"--user-data-dir={PROFILE}", *args]
    return subprocess.run(cmd, capture_output=True, text=True, timeout=120)


def shot(url, path, width, height, scale=1, budget=9000):
    # Headless windows are at least ~500 px wide: narrower shots are taken wider, then cropped.
    window = max(width, 600)
    browser(f"--window-size={window},{height}", f"--force-device-scale-factor={scale}",
            f"--virtual-time-budget={budget}", f"--screenshot={path}", url)
    if not os.path.exists(path):
        sys.exit(f"screenshot failed: {url}")
    if window != width:
        from PIL import Image

        with Image.open(path) as im:
            im.crop((0, 0, width * scale, height * scale)).save(path, optimize=True)


def main():
    if not BROWSER:
        sys.exit("Edge or Chrome is needed")
    os.makedirs(IMAGES, exist_ok=True)
    dom = browser("--virtual-time-budget=3000", "--dump-dom", BASE + "scene.html?list=1").stdout
    durations = json.loads(re.search(r'<pre id="frames">(.*?)</pre>', dom).group(1))
    print(len(durations), "frames,", round(sum(durations), 1), "s")

    frames = tempfile.mkdtemp(prefix="demo-frames-")
    for i in range(len(durations)):
        shot(f"{BASE}scene.html?step={i}", os.path.join(frames, f"f{i:03}.png"), 1280, 720)
        print(".", end="", flush=True)
    print()

    with open(os.path.join(frames, "list.txt"), "w") as f:
        for i, d in enumerate(durations):
            f.write(f"file 'f{i:03}.png'\nduration {d}\n")
        f.write(f"file 'f{len(durations) - 1:03}.png'\n")  # concat needs the last frame twice

    concat = ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", os.path.join(frames, "list.txt")]
    subprocess.run(concat + [
        "-vf", "fps=15,scale=1024:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];"
               "[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
        "-loop", "0", os.path.join(IMAGES, "demo.gif")], check=True)
    subprocess.run(concat + [
        "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart",
        os.path.join(IMAGES, "demo.mp4")], check=True)

    # Stills at 2x for sharp README images.
    shot(BASE + "scene.html?step=18", os.path.join(IMAGES, "hero.png"), 1280, 720, scale=2)
    shot(BASE + "shot.html?shot=overview", os.path.join(IMAGES, "panel.png"), 420, 980, scale=2)
    shot(BASE + "shot.html?shot=latex", os.path.join(IMAGES, "latex-timer.png"), 420, 720, scale=2)
    shot(BASE + "shot.html?shot=filter", os.path.join(IMAGES, "filter.png"), 420, 560, scale=2)

    shutil.rmtree(frames, ignore_errors=True)
    shutil.rmtree(PROFILE, ignore_errors=True)
    for name in sorted(os.listdir(IMAGES)):
        print(f"{name:18} {os.path.getsize(os.path.join(IMAGES, name)) / 1024:8.0f} KB")


if __name__ == "__main__":
    main()
