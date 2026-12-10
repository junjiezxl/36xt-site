#!/usr/bin/env python3
"""Render Xiaohongshu 3:4 image cards (1080x1440) from the 配图文字 section of each 小红书 draft."""
import html, os, re, subprocess, sys, glob

ROOT = os.path.expanduser("~/Desktop/code/36xt-site/platform-drafts")
SRC = os.path.join(ROOT, "小红书")
OUT = os.path.join(ROOT, "小红书")  # images live in a folder named after each article
TMP = os.path.join(ROOT, "_cards", "html")
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
LOGO = os.path.expanduser("~/Desktop/code/36xt-site/docs/public/logo.svg")

CSS = """
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:1080px;height:1440px;overflow:hidden}
body{font-family:"PingFang SC","Hiragino Sans GB",sans-serif;-webkit-font-smoothing:antialiased}
.card{position:relative;width:1080px;height:1440px;padding:96px 88px 80px;display:flex;flex-direction:column}
.light{background:linear-gradient(180deg,#f8fafc 0%,#eef4fb 100%);color:#0f172a}
.light:before{content:"";position:absolute;left:0;top:0;width:100%;height:18px;background:linear-gradient(90deg,#1e3a8a,#0284c7)}
.dark{background:linear-gradient(150deg,#090f1d 0%,#0f1e3d 35%,#1e3a8a 70%,#0284c7 100%);color:#fff}
.top{display:flex;justify-content:space-between;align-items:center}
.brand{display:flex;align-items:center;gap:20px;font-size:38px;font-weight:700;letter-spacing:2px}
.brand img{width:76px;height:76px;border-radius:18px}
.light .brand{color:#1e3a8a}
.num{font-size:34px;font-weight:600;opacity:.55}
.mid{flex:1;display:flex;flex-direction:column;justify-content:center;gap:56px;padding:40px 0}
.kicker{display:inline-block;align-self:flex-start;font-size:44px;font-weight:700;padding:14px 34px;border-radius:999px}
.light .kicker{background:#dbeafe;color:#1d4ed8}
.light .kicker.warn{background:#fee2e2;color:#b91c1c}
.light .kicker.hook{background:#fef3c7;color:#b45309}
.dark .kicker{background:rgba(255,255,255,.14);color:#fde047}
.lines{display:flex;flex-direction:column;gap:44px}
.line{font-weight:800;line-height:1.28;letter-spacing:1px;word-break:break-word;text-wrap:balance}
.l0{font-size:104px}
.l1{font-size:76px;font-weight:700}
.l2,.l3,.l4{font-size:64px;font-weight:700}
.dark .l0{font-size:112px}
.dark .l1{color:#bae6fd}
.uniform .line{color:inherit !important}
.light .l1{color:#1e40af}
.foot{display:flex;justify-content:space-between;align-items:flex-end;gap:40px;font-size:32px;font-weight:500}
.foot span:first-child{white-space:nowrap}
.foot span:last-child{text-align:right;line-height:1.35}
.light .foot{color:#64748b;border-top:2px solid #e2e8f0;padding-top:36px}
.dark .foot{color:#bfdbfe;border-top:2px solid rgba(255,255,255,.2);padding-top:36px}
.ok{color:#059669}.no{color:#dc2626}
.dark .ok{color:#6ee7b7}.dark .no{color:#fca5a5}
"""


CONTENT_W = 1080 - 88 * 2

def units(t):
    u = 0.0
    for ch in t:
        if ch in "✅❌":
            u += 1.05
        elif ord(ch) < 128:
            u += 0.56
        elif ch in "，。、：；？！“”‘’（）《》「」 ":
            u += 1.0
        else:
            u += 1.0
    return u

def wrap_phrase(t, max_units):
    """Split a phrase into visual lines; prefer breaking after punctuation."""
    if units(t) <= max_units:
        return [t]
    import re
    segs = [x for x in re.split(r'(?<=[、，,：:；;])', t) if x]
    # greedily merge segments
    lines, cur = [], ""
    for sg in segs:
        if cur and units(cur + sg) > max_units:
            lines.append(cur); cur = sg
        else:
            cur += sg
    if cur:
        lines.append(cur)
    # if a single line still too long, split evenly by chars
    out = []
    for ln in lines:
        if units(ln) <= max_units:
            out.append(ln); continue
        n = int(-(-units(ln) // max_units))
        # even split
        target = units(ln) / n
        buf, acc = "", 0.0
        for ch in ln:
            buf += ch; acc += units(ch)
            if acc >= target and len(out) < 99 and n > 1:
                out.append(buf); buf, acc = "", 0.0; n -= 1
                target = (units(ln) - units("".join(out))) / max(n, 1)
        if buf:
            out.append(buf)
    # avoid orphan single char on last line
    if len(out) >= 2 and units(out[-1]) < 1.6:
        out[-2] += out[-1]; out.pop()
    return out

BASE = {0: 104, 1: 76}
DARK_BASE0 = 112

def size_for(text, idx, dark):
    base = (DARK_BASE0 if dark else BASE[0]) if idx == 0 else (72 if idx >= 1 else 76)
    if idx >= 2:
        base = 64
    u = units(text)
    if u <= 0:
        return base
    fit = int(CONTENT_W / u) - 1
    return max(44, min(base, fit))


def protect(t):
    import re
    pat = re.compile(r'[<>≤≥]?\s?\d[\d,.]*\s?(?:万|天|个月|月|年|元|港元|港币|美元|%)(?:/[月笔年天])?')
    out, pos = [], 0
    for m in pat.finditer(t):
        out.append(fmt(t[pos:m.start()]))
        out.append('<span style="white-space:nowrap">' + fmt(m.group(0)) + '</span>')
        pos = m.end()
    out.append(fmt(t[pos:]))
    return "".join(out)

def parse(md):
    cards, f = [], False
    for ln in open(md, encoding="utf-8"):
        if "配图文字" in ln:
            f = True; continue
        if f:
            m = re.match(r"^\s*(\d+)\.\s*【([^】]+)】\s*(.*)$", ln)
            if m:
                parts = [p.strip() for p in m.group(3).split(" / ") if p.strip()]
                cards.append((int(m.group(1)), m.group(2).strip(), parts))
            elif ln.startswith("#"):
                break
    return cards

def fmt(t):
    t = html.escape(t)
    t = t.replace("✅", '<span class="ok">✅</span>').replace("❌", '<span class="no">❌</span>')
    return t

def title_of(md, stem):
    for ln in open(md, encoding="utf-8"):
        if ln.startswith("# "):
            t = ln[2:].strip()
            return t.split("｜", 1)[1].strip() if "｜" in t else t
    return stem

def render(card, total, name):
    idx, role, parts = card
    dark = role in ("封面",) or role.startswith("结尾")
    hide_kicker = role == "封面"
    kcls = "warn" if "避坑" in role or "红线" in role else ("hook" if role == "钩子" else "")
    chunks = []
    uniform = len(parts) >= 3
    for i, p in enumerate(parts):
        fs = size_for(p, i, dark)
        sub = wrap_phrase(p, CONTENT_W / fs)
        inner = "<br>".join(protect(x) for x in sub)
        chunks.append(f'<div class="line l{i}" style="font-size:{fs}px">{inner}</div>')
    lines = "".join(chunks)
    logo = f'<img src="file://{LOGO}">' if os.path.exists(LOGO) else ""
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>{CSS}</style></head><body>
<div class="card {'dark' if dark else 'light'}{' uniform' if uniform else ''}">
 <div class="top"><div class="brand">{logo}<span>36星途</span></div><div class="num">{idx} / {total}</div></div>
 <div class="mid">{'' if hide_kicker else f'<div class="kicker {kcls}">{html.escape(role)}</div>'}<div class="lines">{lines}</div></div>
 <div class="foot"><span>探索世界，连接未来</span><span></span></div>
</div></body></html>"""

def shot(html_path, png_path):
    subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars",
                    "--force-device-scale-factor=1", "--window-size=1080,1440",
                    f"--screenshot={png_path}", "file://" + html_path],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

def main(names):
    os.makedirs(TMP, exist_ok=True)
    files = sorted(glob.glob(os.path.join(SRC, "*.md")))
    if names:
        files = [f for f in files if os.path.splitext(os.path.basename(f))[0] in names]
    n = 0
    for md in files:
        stem = os.path.splitext(os.path.basename(md))[0]
        cards = parse(md)
        cname = title_of(md, stem)
        if not cards:
            print("no cards:", stem); continue
        d = os.path.join(OUT, stem); os.makedirs(d, exist_ok=True)
        for c in cards:
            base = f"{c[0]:02d}-{c[1]}"
            hp = os.path.join(TMP, f"{stem}-{base}.html")
            open(hp, "w", encoding="utf-8").write(render(c, len(cards), cname))
            shot(hp, os.path.join(d, base + ".png"))
            n += 1
        print(stem, len(cards))
    print("total images:", n)

if __name__ == "__main__":
    main(sys.argv[1:])
