"""Renders the README images and the demo GIF / MP4 with headless Edge (or Chrome) and ffmpeg.

    npm run preview:model        # build dev/panel-preview/model.js
    python dev/demo/make_plots.py  # plots shown in the scene
    python dev/demo/render.py      # writes the media files to images/
"""
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from playwright.sync_api import sync_playwright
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


def encode(frames, output, name, durations):
    with open(os.path.join(frames, "list.txt"), "w") as f:
        for i, d in enumerate(durations):
            f.write(f"file 'f{i:03}.png'\nduration {d}\n")
        f.write(f"file 'f{len(durations) - 1:03}.png'\n")  # concat needs the last frame twice

    concat = ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", os.path.join(frames, "list.txt")]
    subprocess.run(concat + [
        "-vf", "fps=15,scale=1024:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];"
               "[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
        "-loop", "0", os.path.join(output, name + ".gif")], check=True)
    if name != "demo":
        return
    subprocess.run(concat + [
        "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart",
        os.path.join(output, "demo.mp4")], check=True)


def capture(browser, base, workdir, output, name, file):
    page = browser.new_page(viewport={"width": 1280, "height": 720})
    page.on("pageerror", lambda e: print(e, flush=True))
    page.goto(base + file)
    page.wait_for_function("document.title === 'ready'", timeout=12000)
    durations = page.evaluate("window.demoDurations")
    frames = os.path.join(workdir, name)
    os.mkdir(frames)
    for index in range(len(durations)):
        if index:
            page.evaluate("i => window.advanceDemo(i)", index)
        page.screenshot(path=os.path.join(frames, f"f{index:03}.png"))
    page.close()
    encode(frames, output, name, durations)


def main():
    if not shutil.which("ffmpeg"):
        sys.exit("FFmpeg is needed on PATH")
    if not os.path.isfile(os.path.join(ROOT, "dev", "panel-preview", "model.js")):
        sys.exit("Run npm run preview:model before rendering the demo")
    with tempfile.TemporaryDirectory(prefix="colab-forms-demo-") as workdir, demo_url() as base, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=BROWSER, args=["--hide-scrollbars"])
        output = os.path.join(workdir, "output")
        os.mkdir(output)
        if "runs" not in sys.argv:
            capture(browser, base, workdir, output, "demo", "scene.html")
            for image, url, w, h in (
                ("hero", "scene.html?step=18", 1280, 720),
                ("panel", "shot.html?shot=overview", 420, 980),
                ("latex-timer", "shot.html?shot=latex", 420, 720),
                ("filter", "shot.html?shot=filter", 420, 560),
            ):
                page = browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=2)
                page.goto(base + url)
                page.wait_for_function("document.title === 'ready'", timeout=12000)
                page.screenshot(path=os.path.join(output, image + ".png"))
                page.close()
        if "forms" not in sys.argv:
            capture(browser, base, workdir, output, "runs", "runs.html")
        browser.close()
        os.makedirs(IMAGES, exist_ok=True)
        for name in sorted(os.listdir(output)):
            path = shutil.copyfile(os.path.join(output, name), os.path.join(IMAGES, name))
            print(f"{name:18} {os.path.getsize(path) / 1024:8.0f} KB")


if __name__ == "__main__":
    main()
