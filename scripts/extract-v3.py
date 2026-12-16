"""v3 素材抽取：桌宠-v3/美术 -> assets-v3/

* 主体/head.gif  -> assets-v3/head/     平切胸像，底边贴齐
* 主体/body.gif  -> assets-v3/body/     坠落用的拉伸压扁动画，逐帧底边对齐
* 酒杯.gif       -> assets-v3/glass/    酒杯循环动画，裁到内容包围盒
* 举杯、喝酒     -> assets-v3/anim/     整段 GIF 直接播放，另存最后一帧 PNG（举杯的停顿用）
                                       + 每段一个 96x72 并集命中掩码
"""
import base64
import json
import os
import shutil

import numpy as np
from PIL import Image, ImageSequence

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
V3 = ROOT
ART = os.path.join(V3, '美术')
OUT = os.path.join(V3, 'assets-v3')
UPSCALE = 2
MASK_W, MASK_H = 96, 72


def upscale_plane(ch, w, h):
    return np.array(Image.fromarray(ch, mode='F').resize((w, h), Image.BICUBIC), dtype=np.float32)


def soft_rgba(rgba, out_w, out_h):
    arr = np.asarray(rgba, dtype=np.float32) / 255.0
    rgb, a = arr[:, :, :3], arr[:, :, 3]
    prem = rgb * a[:, :, None]
    pa = np.clip(upscale_plane(a, out_w, out_h), 0.0, 1.0)
    prgb = np.stack([upscale_plane(prem[:, :, c], out_w, out_h) for c in range(3)], axis=2)
    rgb_out = np.where(pa[:, :, None] > 1e-4, prgb / np.maximum(pa[:, :, None], 1e-4), 0.0)
    out = np.concatenate([np.clip(rgb_out, 0.0, 1.0), pa[:, :, None]], axis=2)
    return Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), mode='RGBA')


def load(path):
    im = Image.open(path)
    frames = [f.convert('RGBA') for f in ImageSequence.Iterator(im)]
    durs = [f.info.get('duration', 80) for f in ImageSequence.Iterator(im)]
    return frames, durs


def content_bbox(rgba):
    a = np.array(rgba)[:, :, 3]
    ys, xs = np.nonzero(a > 0)
    if not len(xs):
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())


def boxes_union(boxes):
    return (min(b[0] for b in boxes), min(b[1] for b in boxes),
            max(b[2] for b in boxes), max(b[3] for b in boxes))


def union_mask_b64(frames, size=None):
    """所有帧 alpha>0 的并集，缩到 MASK_W x MASK_H 后阈值化。"""
    w, h = (size if size else frames[0].size)
    acc = np.zeros((h, w), dtype=bool)
    for f in frames:
        a = np.array(f)[:, :, 3] > 0
        if a.shape != acc.shape:
            a = np.array(Image.fromarray((a * 255).astype(np.uint8)).resize((w, h), Image.BILINEAR)) > 64
        acc |= a
    small = np.array(Image.fromarray((acc * 255).astype(np.uint8)).resize((MASK_W, MASK_H), Image.BOX))
    bits = (small >= 64).astype(np.uint8)
    return base64.b64encode(bits.tobytes()).decode('ascii')


def build_head():
    frames, durs = load(os.path.join(ART, '主体', 'head.gif'))
    box = boxes_union([content_bbox(f) for f in frames])
    left, top, right, bottom = max(0, box[0] - 1), max(0, box[1] - 1), box[2] + 2, frames[0].size[1]
    cw, ch = right - left, bottom - top
    out_dir = os.path.join(OUT, 'head')
    os.makedirs(out_dir, exist_ok=True)
    rel = []
    for i, f in enumerate(frames):
        img = soft_rgba(f.crop((left, top, right, bottom)), cw * UPSCALE, ch * UPSCALE)
        name = f'frame-{i}.png'
        img.save(os.path.join(out_dir, name), optimize=True)
        rel.append(f'assets-v3/head/{name}')
    return {
        'frames': rel,
        'durations': durs,
        'content': {'w': cw, 'h': ch},
        'phys': {'w': cw, 'h': ch},
        'mask': union_mask_b64(frames),
        'maskKey': 'head',
    }


def build_body():
    frames, durs = load(os.path.join(ART, '主体', 'body.gif'))
    items = []
    for f in frames:
        b = content_bbox(f)
        items.append((f.crop((b[0], b[1], b[2] + 1, b[3] + 1)), b[2] - b[0] + 1, b[3] - b[1] + 1))
    max_w = max(i[1] for i in items)
    max_h = max(i[2] for i in items)
    out_dir = os.path.join(OUT, 'body')
    os.makedirs(out_dir, exist_ok=True)
    rel = []
    aligned = []
    for i, (crop, w, h) in enumerate(items):
        canvas = Image.new('RGBA', (max_w, max_h), (0, 0, 0, 0))
        canvas.paste(crop, ((max_w - w) // 2, max_h - h), crop)
        aligned.append(canvas)
        img = soft_rgba(canvas, max_w * UPSCALE, max_h * UPSCALE)
        name = f'frame-{i}.png'
        img.save(os.path.join(out_dir, name), optimize=True)
        rel.append(f'assets-v3/body/{name}')
    return {
        'frames': rel,
        'durations': durs,
        'content': {'w': max_w, 'h': max_h},
        'phys': {'w': items[0][1], 'h': items[0][2]},
        'mask': union_mask_b64(aligned),
        'maskKey': 'body',
    }


def build_glass():
    frames, durs = load(os.path.join(ART, '酒杯.gif'))
    box = boxes_union([content_bbox(f) for f in frames])
    left, top, right, bottom = box[0], box[1], box[2] + 1, box[3] + 1
    cw, ch = right - left, bottom - top
    out_dir = os.path.join(OUT, 'glass')
    os.makedirs(out_dir, exist_ok=True)
    rel = []
    for i, f in enumerate(frames):
        img = soft_rgba(f.crop((left, top, right, bottom)), cw * UPSCALE, ch * UPSCALE)
        name = f'frame-{i}.png'
        img.save(os.path.join(out_dir, name), optimize=True)
        rel.append(f'assets-v3/glass/{name}')
    return {
        'frames': rel,
        'durations': durs,
        'content': {'w': cw, 'h': ch},
        'mask': union_mask_b64(frames),
        'maskKey': 'glass',
    }


def build_anim(prefix, folder, group, files):
    out_dir = os.path.join(OUT, 'anim')
    os.makedirs(out_dir, exist_ok=True)
    result = []
    for letter, filename in zip(('a', 'b'), files):
        src = os.path.join(ART, folder, filename)
        frames, durs = load(src)
        aid = f'{prefix}-g{group}{letter}'
        gif_rel = f'assets-v3/anim/{aid}.gif'
        shutil.copyfile(src, os.path.join(out_dir, f'{aid}.gif'))
        last = frames[-1]
        last_rel = f'assets-v3/anim/{aid}-last.png'
        last.save(os.path.join(out_dir, f'{aid}-last.png'), optimize=True)
        mask = union_mask_b64(frames)
        mask_key = aid
        result.append({
            'id': aid,
            'gif': gif_rel,
            'last': last_rel,
            'duration': sum(d or 80 for d in durs),
            'mask': mask,
            'maskKey': mask_key,
            'canvas': {'w': frames[0].size[0], 'h': frames[0].size[1]},
        })
    return result


def main():
    os.makedirs(OUT, exist_ok=True)
    meta = {
        'head': build_head(),
        'body': build_body(),
        'glass': build_glass(),
        'raise': {
            'g1': build_anim('raise', '举杯', 1, ['组1举杯1.gif', '组1举杯2.gif']),
            'g2': build_anim('raise', '举杯', 2, ['组2举杯1.gif', '组2举杯2.gif']),
        },
        'drink': {
            'g1': build_anim('drink', '喝酒', 1, ['组1喝酒1.gif', '组1喝酒2.gif']),
            'g2': build_anim('drink', '喝酒', 2, ['组2喝酒1.gif', '组2喝酒2.gif']),
        },
    }
    path = os.path.join(OUT, 'sprite-meta-v3.json')
    with open(path, 'w', encoding='utf-8') as fp:
        json.dump(meta, fp, ensure_ascii=False, indent=2)
    print('meta written:', path)


if __name__ == '__main__':
    main()
