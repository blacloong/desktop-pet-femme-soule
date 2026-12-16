"""从 美术/图标/logo.png 生成托盘和 exe 用的多尺寸 icon.ico。"""
import os
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SRC = os.path.join(ROOT, '美术', '图标', 'logo.png')
SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]


def main():
    im = Image.open(SRC).convert('RGBA')
    # 去掉四周透明留白
    bbox = im.getchannel('A').point(lambda a: 255 if a > 8 else 0).getbbox()
    art = im.crop(bbox) if bbox else im
    # 放进方形画布，留一点边距
    canvas_size = 1024
    pad = int(canvas_size * 0.08)
    scale = min((canvas_size - 2 * pad) / art.width, (canvas_size - 2 * pad) / art.height)
    art = art.resize((max(1, int(art.width * scale)), max(1, int(art.height * scale))), Image.LANCZOS)
    canvas = Image.new('RGBA', (canvas_size, canvas_size), (0, 0, 0, 0))
    canvas.alpha_composite(art, ((canvas_size - art.width) // 2, (canvas_size - art.height) // 2))
    out_dir = os.path.join(ROOT, 'assets-v3')
    build_dir = os.path.join(ROOT, 'build')
    os.makedirs(out_dir, exist_ok=True)
    os.makedirs(build_dir, exist_ok=True)
    canvas.save(os.path.join(out_dir, 'icon.png'))
    canvas.save(os.path.join(out_dir, 'icon.ico'), format='ICO', sizes=[(s, s) for s in SIZES])
    canvas.save(os.path.join(build_dir, 'icon.ico'), format='ICO', sizes=[(s, s) for s in SIZES])
    print('icon saved')


if __name__ == '__main__':
    main()
