"""
Builds the link-preview image (WhatsApp, Facebook, etc.) for anx3d.co.il from
the home hero photo, with the brand mark and Hebrew headline.

  python3 scripts/og-image.py <heebo-fonts-dir> src/app/opengraph-image.jpg

Fonts: the Heebo .woff files from the npm package @fontsource/heebo (files/).
"""
import sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

fonts, out = sys.argv[1], sys.argv[2]
W, H = 1200, 630
BG = (243, 245, 248)
NAVY = (10, 22, 64)
BLUE = (1, 104, 250)

def font(sub, w, size):
    return ImageFont.truetype(f'{fonts}/heebo-{sub}-{w}-normal.woff', size)

img = Image.new('RGB', (W, H), BG)

# Photo on the left (handle + flag), fading into a light panel for the copy.
photo = Image.open('public/shop/img2/hero-anaconda-light.webp').convert('RGB')
photo = photo.crop((150, 0, 1396, 864))           # keep the handle and the star
ph = H
pw = round(photo.width * ph / photo.height)
photo = photo.resize((pw, ph), Image.LANCZOS)
PANEL = 560                                        # copy panel width on the right
show = W - PANEL + 120                             # photo runs under the fade
photo = photo.crop((0, 0, min(pw, show), ph))
mask = Image.new('L', photo.size, 255)
md = ImageDraw.Draw(mask)
fade = 200
for i in range(fade):
    x = photo.width - fade + i
    md.line([(x, 0), (x, ph)], fill=round(255 * (1 - i / fade) ** 1.4))
img.paste(photo, (0, 0), mask)

d = ImageDraw.Draw(img)
right = W - 64

# Brand mark: ANX in navy, 3D in blue.
logo = font('latin', 900, 86)
w3d = d.textlength('3D', font=logo)
wanx = d.textlength('ANX', font=logo)
y = 92
d.text((right - w3d, y), '3D', font=logo, fill=(47, 93, 251))
d.text((right - w3d - wanx, y), 'ANX', font=logo, fill=(15, 17, 21))

# Headline.
h1 = font('hebrew', 900, 56)
y = 228
d.text((right, y), 'הדור הבא של', font=h1, fill=NAVY, anchor='ra', direction='rtl')

pill_text = 'ציוד הניקוי המקצועי'
h2 = font('hebrew', 900, 44)
tw = d.textlength(pill_text, font=h2, direction='rtl')
pad_x, pill_h = 30, 72
py = 312
x1 = right
x0 = x1 - tw - 2 * pad_x
skew = 18
d.polygon([(x0 + skew, py), (x1, py), (x1 - skew, py + pill_h), (x0, py + pill_h)], fill=BLUE)
d.text(((x0 + x1) / 2, py + pill_h / 2 + 2), pill_text, font=h2, fill='white', anchor='mm', direction='rtl')

sub = font('hebrew', 600, 28)
d.text((right, 430), 'אביזרים לניקוי ספות ושטיחים', font=sub, fill=(30, 40, 70), anchor='ra', direction='rtl')
d.text((right, 474), 'מיוצרים בישראל בהדפסת תלת־ממד', font=sub, fill=(30, 40, 70), anchor='ra', direction='rtl')

# Domain line.
small = font('latin', 800, 28)
d.text((right, 560), 'anx3d.co.il', font=small, fill=BLUE, anchor='ra')

img.save(out, 'JPEG', quality=88, optimize=True, progressive=True)
