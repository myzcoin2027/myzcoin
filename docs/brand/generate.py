# Regenerates the logo SVGs (run from an empty dir). Variant C ("C-minute-arc*.svg") is the official Myzcoin logo.
import math
def symbol(fg, bg, icon):
    # M body: legs, top flats, deep V notch (apex near the base, like the original), double bars.
    if icon:
        top, bot, lo, li, ri, ro, nl, nr, apex, w = 92, 420, 84, 146, 366, 428, 158, 354, 412, 58
        bars = [(30, 84, 206, 30), (30, 84, 276, 30), (428, 482, 206, 30), (428, 482, 276, 30)]
        ys, zs, halo = 30, 28, 16
        Y = [(204, 100), (256, 156), (308, 100)]; Ystem = (156, 186)
        Z = [(214, 210), (298, 210), (214, 274), (298, 274)]
    else:
        top, bot, lo, li, ri, ro, nl, nr, apex, w = 118, 394, 128, 174, 338, 384, 186, 326, 378, 54
        bars = [(76, 128, 212, 20), (76, 128, 266, 20), (384, 436, 212, 20), (384, 436, 266, 20)]
        ys, zs, halo = 18, 16, 8
        Y = [(222, 134), (256, 174), (290, 134)]; Ystem = (174, 206)
        Z = [(230, 222), (282, 222), (230, 276), (282, 276)]
    # Each diagonal is a band of horizontal width w; its lower edge runs parallel to the notch edge.
    k = (256 - nl) / (apex - top)
    yl = top + (li - nl + w) / k            # lower edge meets the inner side of the leg
    xb = nl - w + k * (bot - top)           # lower edge meets the baseline
    M = (f"M{lo},{top} L{nl},{top} L256,{apex} L{nr},{top} L{ro},{top} L{ro},{bot} L{ri},{bot} "
         f"L{ri},{yl:.1f} L{512-xb:.1f},{bot} L{xb:.1f},{bot} L{li},{yl:.1f} L{li},{bot} L{lo},{bot} Z")
    pts = lambda p: " ".join(f"{x},{y}" for x, y in p)
    def letters(color, extra):
        return (f'<polyline points="{pts(Y)}" fill="none" stroke="{color}" stroke-width="{ys+extra}" stroke-linejoin="miter" stroke-linecap="butt"/>'
                f'<line x1="256" y1="{Ystem[0]-ys/2}" x2="256" y2="{Ystem[1]+extra/2}" stroke="{color}" stroke-width="{ys+extra}"/>'
                f'<polyline points="{pts(Z)}" fill="none" stroke="{color}" stroke-width="{zs+extra}" stroke-linejoin="miter" stroke-miterlimit="1.5" stroke-linecap="butt"/>')
    b = "".join(f'<rect x="{a}" y="{y-h/2}" width="{c-a}" height="{h}" fill="{fg}"/>' for a, c, y, h in bars)
    return f'<g>{b}<path d="{M}" fill="{fg}"/>{letters(bg, 2*halo)}{letters(fg, 0)}</g>'

def ticks(r_out, color, big_len, small_len, big_w, small_w, op=1.0, only_hours=False):
    s = []
    for i in range(60):
        big = i % 5 == 0
        if only_hours and not big: continue
        a = math.radians(i * 6 - 90); r1 = r_out - (big_len if big else small_len)
        s.append(f'<line x1="{256+r1*math.cos(a):.1f}" y1="{256+r1*math.sin(a):.1f}" x2="{256+r_out*math.cos(a):.1f}" y2="{256+r_out*math.sin(a):.1f}" stroke-width="{big_w if big else small_w}"/>')
    return f'<g stroke="{color}" stroke-linecap="round" opacity="{op}">{"".join(s)}</g>'
svg = lambda body: f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">{body}</svg>'

def A(icon):
    bg, fg = "#0B1F3A", "#F5B700"
    deco = (ticks(244, fg, 26, 0, 12, 0, 1, True) if icon else
            f'<circle cx="256" cy="256" r="236" fill="none" stroke="{fg}" stroke-width="10"/>{ticks(222, fg, 22, 10, 7, 3, .85)}'
            f'<circle cx="256" cy="256" r="182" fill="none" stroke="{fg}" stroke-width="2" opacity=".25"/>')
    return svg(f'<circle cx="256" cy="256" r="252" fill="{bg}"/>{deco}{symbol(fg, bg, icon)}')

def B(icon):
    bg, fg = "#F6F1E4", "#111111"
    if icon:
        deco = f'<circle cx="256" cy="256" r="240" fill="none" stroke="{fg}" stroke-width="24"/>' 
    else:
        hours = "".join(f'<circle cx="{256+214*math.cos(math.radians(i*30-90)):.1f}" cy="{256+214*math.sin(math.radians(i*30-90)):.1f}" r="{9 if i%3==0 else 5}" fill="{fg}"/>' for i in range(12))
        deco = (f'<circle cx="256" cy="256" r="244" fill="none" stroke="{fg}" stroke-width="12"/>{hours}'
                f'<g stroke="{fg}" stroke-linecap="round" opacity=".12"><line x1="256" y1="256" x2="256" y2="70" stroke-width="16"/><line x1="256" y1="256" x2="396" y2="330" stroke-width="24"/></g>')
    return svg(f'<circle cx="256" cy="256" r="252" fill="{bg}"/>{deco}{symbol(fg, bg, icon)}')

def C(icon):
    bg, fg, gold = "#0E0E10", "#FFFFFF", "#F5B700"
    r = 238 if icon else 226; sw = 24 if icon else 14
    a1 = math.radians(180)
    x1, y1 = 256 + r * math.cos(a1), 256 + r * math.sin(a1)
    rings = "" if icon else "".join(f'<circle cx="256" cy="256" r="{rr}" fill="none" stroke="#fff" stroke-width="1.5" opacity=".07"/>' for rr in range(70, 206, 14))
    deco = (f'{rings}<circle cx="256" cy="256" r="{r}" fill="none" stroke="#fff" stroke-width="{sw}" opacity=".14"/>'
            f'<path d="M256,{256-r} A{r},{r} 0 1 1 {x1:.1f},{y1:.1f}" fill="none" stroke="{gold}" stroke-width="{sw}" stroke-linecap="round"/>'
            + ("" if icon else f'<circle cx="{x1:.1f}" cy="{y1:.1f}" r="13" fill="{gold}"/>'))
    return svg(f'<circle cx="256" cy="256" r="252" fill="{bg}"/>{deco}{symbol(fg, bg, icon)}')

for name, f in (("A-gold-dial", A), ("B-classic-face", B), ("C-minute-arc", C)):
    open(f"{name}.svg", "w").write(f(False)); open(f"{name}-icon.svg", "w").write(f(True))
