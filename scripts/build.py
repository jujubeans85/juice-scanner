"""Build the private scanner as one self-contained Worker and offline web app."""
import argparse
import base64
import hashlib
import json
import re
from pathlib import Path
from portable_lookup import bundle
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
SRC, PWA, SERVER = (ROOT / n for n in ("src", "pwa", "server"))
sha = lambda b: hashlib.sha256(b).hexdigest()

def base_page():
    markup = (SRC / "index.html").read_text()
    markup = markup.replace('<link rel="stylesheet" href="style.css">', "<style>\n" + (SRC / "style.css").read_text() + "\n</style>")
    rail_css = (SRC / "rail.css").read_text()
    photo = "../assets/passing-train.jpg"
    rail_tag = '<link rel="stylesheet" href="rail.css">'
    if rail_css.count(photo) != 1 or markup.count(rail_tag) != 1:
        raise ValueError("Missing or duplicate train theme.")
    photo_data = base64.b64encode((SRC / photo).read_bytes()).decode("ascii")
    rail_css = rail_css.replace(photo, "data:image/jpeg;base64," + photo_data)
    markup = markup.replace(rail_tag, "<style>\n" + rail_css + "\n</style>")
    def script(tag):
        name = tag[1]
        body = bundle(ROOT) if name == "portable-lookup.js" else (SRC / name).read_text()
        if name == "app.js":
            body = (SRC / "sample.js").read_text() + "\n" + body
        if name == "starter.js":
            extra = json.loads((SRC / "verified-extra.json").read_text())
            body += "\nwindow.TrackStarter.push(..." + json.dumps(extra, ensure_ascii=False) + ");"
        safe = re.sub(r"</script", lambda _: r"<\/script", body, flags=re.I)
        return f'<script data-component="{name}">\n{safe}\n</script>'
    return re.sub(r'<script src="([\w.-]+)"></script>', script, markup)

def draw_icon(size, destination):
    im = Image.new("RGB", (1024, 1024), "#214ada")
    draw = ImageDraw.Draw(im)
    draw.ellipse((225,225,799,799),fill="#ffe76b")
    for inset in (37,69,99):
        for start in (5,185):
            draw.arc((225+inset,225+inset,799-inset,799-inset),start,start+82,fill="#c8662c",width=9)
    draw.ellipse((417,417,607,607),fill="#ff6d42")
    draw.ellipse((493,493,531,531),fill="#2c201c")
    for x,y,dx,dy in [(190,190,1,1),(834,190,-1,1),(190,834,1,-1),(834,834,-1,-1)]:
        draw.line([(x,y+95*dy),(x,y),(x+95*dx,y)],fill="#fffaf1",width=25)
    im.resize((size,size),Image.Resampling.LANCZOS).save(destination,format="PNG",optimize=True)

def build(debug=None, base_out=None):
    base = base_page()
    if base_out: base_out.write_text(base)
    html = base.replace("</head>", (PWA/"document-head.html").read_text() + "\n</head>")
    html = html.replace("<!-- offline-status -->",(PWA/"status.html").read_text())
    html = html.replace("</body>","<script>\n"+(PWA/"offline-state.js").read_text()+"\n</script>\n</body>")
    manifest = dict(id="./",name="JUICE SCANNER",short_name="JUICE SCANNER",
                    start_url="./",scope="./",display="standalone",theme_color="#342735",background_color="#342735",
                    icons=[dict(src="./icon-192.png",sizes="192x192",type="image/png",purpose="any"),
                           dict(src="./icon-512.png",sizes="512x512",type="image/png",purpose="any maskable")])
    files = {"manifest.webmanifest": (json.dumps(manifest,indent=2)+"\n").encode()}
    from io import BytesIO
    for size, name in [(180,"apple-touch-icon.png"),(192,"icon-192.png"),(512,"icon-512.png")]:
        buffer = BytesIO()
        # Pillow needs a format when writing to a stream.
        buffer.name = "icon.png"
        draw_icon(size,buffer)
        files[name] = buffer.getvalue()
    sw_template = (PWA/"sw.template.js").read_text()
    revision = sha(html.encode()+sw_template.encode()+b"".join(files.values()))[:20]
    html = html.replace("__APP_REVISION__", revision)
    files["index.html"] = html.encode()
    digests = {name:sha(data) for name,data in files.items()}
    worker = sw_template.replace("__APP_REVISION__",revision).replace("__ASSET_DIGESTS__",json.dumps(digests))
    files["sw.js"] = worker.encode()
    if debug:
        debug.mkdir(exist_ok=True,parents=True)
        for name,data in files.items(): (debug/name).write_bytes(data)
        draw_icon(1024,debug/"icon-1024.png")
    destination = ROOT / "dist"
    destination.mkdir(exist_ok=True)
    for name, data in files.items():
        (destination / name).write_bytes(data)
    (destination / "OCR-NOTICES.txt").write_bytes((SRC / "OCR-NOTICES.txt").read_bytes())
    (destination / ".nojekyll").touch()
    print("Built JUICE SCANNER", revision)

if __name__ == "__main__":
    build()
