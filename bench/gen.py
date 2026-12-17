"""Crea en docs/ 12 documentos inventados, en 4 diseños, y truth.json con sus datos.

Necesita Google Chrome, pdftoppm, Pillow y numpy: python3 gen.py
"""
import json, os, random, subprocess, tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

HERE = Path(__file__).parent
DOCS = HERE / "docs"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ES = "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split()
EN = "January February March April May June July August September October November December".split()
CITIES = ["Santiago", "Bogotá", "Concepción", "Viña del Mar", "São Paulo", "Asunción", "Cancún", "Ñuñoa", "Madrid",
          "Lima", "Iquique", "Córdoba", "Punta Cana", "Nueva York", "Río de Janeiro", "Ciudad de México"]
FILLER = ("El presente convenio regula las condiciones aplicables a las ventas de la agencia durante el período señalado. "
          "Quedan excluidas las tarifas corporativas y las emisiones realizadas fuera del país. ")
random.seed(2026)
np.random.seed(2026)

es_dates = [lambda y, m, d: f"{d:02}/{m:02}/{y}", lambda y, m, d: f"{d:02}-{m:02}-{y}",
            lambda y, m, d: f"{d} de {ES[m-1]} de {y}", lambda y, m, d: f"{d:02}{EN[m-1][:3].upper()}{y % 100}"]
en_dates = [lambda y, m, d: f"{EN[m-1]} {d}, {y}", lambda y, m, d: f"{EN[m-1][:3]} {d}, {y}", lambda y, m, d: f"{d} {EN[m-1][:3]} {y}"]


def date(forms):
    y, m, d = random.choice([2026, 2027, 2028]), random.randint(1, 12), random.randint(1, 28)
    return random.choice(forms)(y, m, d), f"{y}-{m:02}-{d:02}"


def make(layout, n):
    english = layout == 1
    forms = en_dates if english else es_dates
    rows, shown = [], []
    for _ in range(n):
        a, b = random.sample(CITIES, 2)
        pct = random.choice([random.randint(1, 15), round(random.uniform(0.5, 12), 2), round(random.uniform(1, 12), 1)])
        if english:
            amount = round(random.uniform(100, 99999), 2)
            amount_text, pct_text = f"USD {amount:,.2f}", f"{pct}%"
        else:
            amount = random.randint(10000, 9999999)
            amount_text, pct_text = f"${amount:,}".replace(",", "."), f"{pct}".replace(".", ",") + ("" if layout == 3 else "%")
        (since, since_iso), (until, until_iso) = date(forms), date(forms)
        rows.append(dict(ruta=f"{a} – {b}", comision=pct, monto=amount, desde=since_iso, hasta=until_iso))
        shown.append((a, b, pct_text, amount_text, since, until))
    signed, signed_iso = date(forms)
    number = random.randint(1000, 9999)
    if layout == 2:
        body = "".join(f"<p><b>Tramo {i+1}. {a} – {b}.</b> Para esta ruta se pagará una comisión del {p} con un monto base de {m}, "
                       f"válida desde el {s} hasta el {u}, ambas fechas inclusive.</p>" for i, (a, b, p, m, s, u) in enumerate(shown))
    else:
        head = (["Route", "Commission", "Amount", "From", "To"] if english
                else ["Ruta", "Comisión (%)" if layout == 3 else "Comisión", "Monto", "Desde", "Hasta"])
        cells = [(f"{a} –<br>{b}" if layout == 3 else f"{a} – {b}", p, m, s, u) for a, b, p, m, s, u in shown]
        body = "<table>" + "".join("<tr>" + "".join(f"<{t}>{c}</{t}>" for c in row) + "</tr>"
                                   for t, row in [("th", head)] + [("td", row) for row in cells]) + "</table>"
    border = "none" if layout == 3 else "1px solid #555"
    title = f"Commission Agreement No. {number}" if english else f"Convenio de Comisión N.º {number}"
    sign = "Signed on" if english else "Fecha de firma:"
    html = (f"<meta charset=utf8><style>@page{{size:A4;margin:16mm}}body{{font:9.5pt {['Arial','Georgia','Times New Roman','Verdana'][layout]}}}"
            f"td,th{{border:{border};padding:3px 7px;text-align:left;white-space:nowrap}}table{{border-collapse:collapse}}</style>"
            f"<h2>{title}</h2><p>{sign} {signed}</p><p>{FILLER}</p>{body}<p>{FILLER}</p>")
    return html, dict(firma=signed_iso, filas=rows)


def degrade(image):
    """Como una fotocopia escaneada torcida: menos resolución, giro, desenfoque, ruido y JPEG."""
    image = image.convert("L")
    w, h = image.size
    image = image.resize((int(w * 0.73), int(h * 0.73))).rotate(random.choice([-1.3, -0.8, 0.9, 1.4]), fillcolor=245, resample=Image.BICUBIC)
    pixels = np.asarray(image.filter(ImageFilter.GaussianBlur(0.6))).astype(float)
    pixels = pixels * 0.8 + 35 + np.random.normal(0, 9, pixels.shape)
    return Image.fromarray(pixels.clip(0, 255).astype("uint8")).convert("RGB")


DOCS.mkdir(exist_ok=True)
truth = {}
with tempfile.TemporaryDirectory() as profile:
    for index in range(12):
        name = f"doc{index:02}"
        html, truth[name] = make(index % 4, [5, 10, 16][index // 4])
        (DOCS / f"{name}.html").write_text(html)
        subprocess.run([CHROME, "--headless", "--disable-gpu", f"--user-data-dir={profile}", "--no-pdf-header-footer",
                        f"--print-to-pdf={DOCS / name}.pdf", (DOCS / f"{name}.html").as_uri()], capture_output=True, timeout=60, check=True)
        subprocess.run(["pdftoppm", "-r", "150", "-png", "-singlefile", f"{DOCS / name}.pdf", f"{DOCS / name}"], check=True)
        pages = subprocess.run(["pdfinfo", f"{DOCS / name}.pdf"], capture_output=True, text=True).stdout
        assert "Pages:           1\n" in pages, f"{name} no cabe en una página"
        degrade(Image.open(DOCS / f"{name}.png")).save(DOCS / f"{name}.jpg", quality=45)
(HERE / "truth.json").write_text(json.dumps(truth, ensure_ascii=False, indent=1))
print({name: len(data["filas"]) for name, data in truth.items()})
