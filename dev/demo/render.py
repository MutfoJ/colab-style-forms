"""Renders the README images and the demo GIF / MP4 with headless Edge (or Chrome) and ffmpeg.

    npm run preview:model        # build dev/panel-preview/model.js
    python dev/demo/make_plots.py  # plots shown in the scene
    python dev/demo/render.py      # writes the media files to images/
"""
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from threading import Thread

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
IMAGES = os.path.join(ROOT, "images")
BROWSERS = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    "google-chrome",
    "microsoft-edge",
    "chromium",
]
BROWSER = next((b for b in BROWSERS if shutil.which(b) or os.path.exists(b)), None)


class DemoHandler(SimpleHTTPRequestHandler):
    def log_request(self, code="-", size="-"):
        if self.path != "/favicon.ico" and str(code).startswith(("4", "5")):
            super().log_request(code, size)


@contextmanager
def demo_url():
    if base := os.environ.get("DEMO_BASE"):
        yield base.rstrip("/") + "/"
        return
    handler = partial(DemoHandler, directory=ROOT)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/dev/demo/"
        finally:
            server.shutdown()
            thread.join()


def browser(profile, *args):
    cmd = [BROWSER, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
           f"--user-data-dir={profile}", *args]
    result = subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace", timeout=120)
    if result.returncode:
        sys.exit(f"Browser exited with status {result.returncode} while opening {args[-1]}:\n{result.stderr}")
    return result.stdout


def shot(profile, url, path, width, height, scale=1, budget=9000):
    # Headless windows are at least ~500 px wide: narrower shots are taken wider, then cropped.
    window = max(width, 600)
    dom = browser(profile, f"--window-size={window},{height}", f"--force-device-scale-factor={scale}",
                  f"--virtual-time-budget={budget}", f"--screenshot={path}", "--dump-dom", url)
    if "<title>ready</title>" not in dom:
        sys.exit(f"Demo scene failed to load: {url}")
    if not os.path.exists(path):
        sys.exit(f"screenshot failed: {url}")
    if window != width:
        from PIL import Image

        with Image.open(path) as im:
            im.crop((0, 0, width * scale, height * scale)).save(path, optimize=True)


def render(base, workdir, output):
    profile = os.path.join(workdir, "profile")
    dom = browser(profile, "--virtual-time-budget=3000", "--dump-dom", base + "scene.html?list=1")
    match = re.search(r'<pre id="frames">(.*?)</pre>', dom)
    if not match:
        sys.exit(f"Demo frame list failed to load: {base}scene.html?list=1")
    durations = json.loads(match.group(1))
    print(len(durations), "frames,", round(sum(durations), 1), "s")

    frames = os.path.join(workdir, "frames")
    os.mkdir(frames)
    for i in range(len(durations)):
        shot(profile, f"{base}scene.html?step={i}", os.path.join(frames, f"f{i:03}.png"), 1280, 720)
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
        "-loop", "0", os.path.join(output, "demo.gif")], check=True)
    subprocess.run(concat + [
        "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart",
        os.path.join(output, "demo.mp4")], check=True)

    # Stills at 2x for sharp README images.
    shot(profile, base + "scene.html?step=18", os.path.join(output, "hero.png"), 1280, 720, scale=2)
    shot(profile, base + "shot.html?shot=overview", os.path.join(output, "panel.png"), 420, 980, scale=2)
    shot(profile, base + "shot.html?shot=latex", os.path.join(output, "latex-timer.png"), 420, 720, scale=2)
    shot(profile, base + "shot.html?shot=filter", os.path.join(output, "filter.png"), 420, 560, scale=2)


def main():
    if not BROWSER:
        sys.exit("Edge, Chrome or Chromium is needed")
    if not shutil.which("ffmpeg"):
        sys.exit("FFmpeg is needed on PATH")
    if not os.path.isfile(os.path.join(ROOT, "dev", "panel-preview", "model.js")):
        sys.exit("Run npm run preview:model before rendering the demo")
    with tempfile.TemporaryDirectory(prefix="colab-forms-demo-") as workdir, demo_url() as base:
        output = os.path.join(workdir, "output")
        os.mkdir(output)
        render(base, workdir, output)
        os.makedirs(IMAGES, exist_ok=True)
        for name in sorted(os.listdir(output)):
            path = shutil.copyfile(os.path.join(output, name), os.path.join(IMAGES, name))
            print(f"{name:18} {os.path.getsize(path) / 1024:8.0f} KB")


if __name__ == "__main__":
    main()
