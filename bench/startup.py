"""Compare first open and first Play on one or more production builds.

Requires Python Playwright and a functioning browser audio output. See
docs/PERFORMANCE.md. Run with local test material at safe listening levels.
"""

import argparse
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
import statistics
import threading
import time

from playwright.sync_api import expect, sync_playwright


class Assets(SimpleHTTPRequestHandler):
    def do_GET(self):
        time.sleep(self.server.delay)
        if self.path != self.server.studio:
            return super().do_GET()
        # Exclude third-party font availability from the network experiment.
        html = (Path(self.directory) / self.server.studio.lstrip("/") / "index.html").read_text()
        data = re.sub(r"<link [^>]*fonts\.g[^>]*>", "", html).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        if self.path.startswith("/assets/"):
            self.send_header("Cache-Control", "public,max-age=31536000,immutable")
        super().end_headers()

    def log_message(self, *args):
        pass


@contextmanager
def serve(directory, delay):
    if not (directory / "index.html").is_file() or not (directory / "assets").is_dir():
        raise ValueError(f"Missing Vite build in {directory}")
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Assets, directory=str(directory))) as server:
        server.studio = "/studio/" if (directory / "studio/index.html").is_file() else "/"
        server.delay = delay / 1000
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}{server.studio}"
        finally:
            server.shutdown()
            thread.join()


# Use the same external events on every build. The first position report
# verifies that the worklet ran. Its period and output latency are separate.
PROBE = """(() => {
  const t = window.startup = {};
  addEventListener('change', e => {
    if (e.target.type === 'file') t.opened = performance.now();
  }, true);
  const play = 'button[aria-label="Play"]';
  new MutationObserver(() => {
    if (t.opened && document.querySelector(play + ':enabled')) t.ready ??= performance.now();
  }).observe(document, { childList:true, subtree:true, attributes:true, attributeFilter:['disabled'] });
  addEventListener('click', e => {
    if (e.target.closest(play)) t.play = performance.now();
  }, true);
  window.AudioWorkletNode = class extends AudioWorkletNode {
    constructor(...args) {
      super(...args);
      const port = this.port, post = port.postMessage.bind(port);
      port.postMessage = (data,...rest) => {
        if (data.type === 'play') t.sent ??= performance.now();
        return post(data,...rest);
      };
      port.addEventListener('message', e => {
        if (e.data.type === 'position') t.position ??= performance.now();
      });
    }
  };
})();"""


def trial(browser, engine, url, path, settle):
    page = browser.new_page(viewport={"width": 393, "height": 768}, has_touch=True, is_mobile=engine != "firefox")
    try:
        page.add_init_script(PROBE)
        page.goto(url, wait_until="domcontentloaded")
        expect(page.get_by_role("button", name="Editor", exact=True)).to_be_visible()
        page.wait_for_timeout(settle)
        page.set_input_files("input[type=file]", path)
        play = page.get_by_role("button", name="Play", exact=True)
        expect(play).to_be_enabled(timeout=60000)
        page.wait_for_timeout(185)
        play.tap()
        page.wait_for_function("startup.position !== undefined")
        t = page.evaluate("startup")
        return (t["ready"] - t["opened"], t["sent"] - t["play"], t["position"] - t["play"])
    finally:
        page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("media", nargs="+", type=Path)
    parser.add_argument("--dist", type=Path, default=Path("dist"))
    parser.add_argument("--engine", choices=["webkit", "chromium", "firefox"], default="webkit")
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--delay-ms", type=int, default=150)
    parser.add_argument("--settle-ms", type=int, default=780)
    args = parser.parse_args()
    if args.runs < 1 or min(args.delay_ms, args.settle_ms) < 0:
        parser.error("Use a positive repeat count and nonnegative timings.")
    with serve(args.dist, args.delay_ms) as url, sync_playwright() as pw:
        executable = os.environ.get(args.engine.upper() + "_EXECUTABLE")
        with getattr(pw, args.engine).launch(executable_path=executable) as browser:
            print(args.dist, args.engine, browser.version, "Open / Play command / first position (ms)")
            for path in args.media:
                rows = []
                for i in range(args.runs):
                    readings = trial(browser, args.engine, url, path.resolve(), args.settle_ms)
                    print(path.name, i + 1, *(round(v) for v in readings), flush=True)
                    rows.append(readings)
                print(path.name, "median", *(round(statistics.median(v)) for v in zip(*rows)), flush=True)


if __name__ == "__main__":
    main()
