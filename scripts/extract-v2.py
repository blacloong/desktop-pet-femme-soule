"""v2 抽帧：head.gif（平切胸像）+ body.gif（拉伸/压扁的坠落动画）-> assets-v2/

两种素材的对齐规则不一样，是有意的：

* head：整段动画共用同一画布，裁掉四周留白，**底边严格贴齐**（平切边 = 接触边）。
* body：8 帧的包围盒差异极大（拉伸时又高又窄、压扁时又宽又矮），原图是按“身体中心”
  画的。这里改成**逐帧底边对齐 + 水平居中**，这样循环播放读起来就是“在地上砸扁/拉长”，
  落到任务栏那一下才是贴着地的。代价是相对原 gif 的竖直运动略有变化。

输出 2 倍图（预乘 alpha + BICUBIC，软边，无白边光晕）。
"""
import json
import os
import sys

import numpy as np
from PIL import Image, ImageSequence

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WORKSPACE = os.path.dirname(ROOT)
OUT_ROOT = os.path.join(ROOT, "assets-v2")
UPSCALE = 2


def upscale_plane(ch, w, h):
    return np.array(Image.fromarray(ch, mode="F").resize((w, h), Image.BICUBIC), dtype=np.float32)


def soft_rgba(rgba, out_w, out_h):
    """预乘 -> 放大 -> 反预乘，得到抗锯齿边缘。"""
    arr = np.asarray(rgba, dtype=np.float32) / 255.0
    rgb, a = arr[:, :, :3], arr[:, :, 3]
    prem = rgb * a[:, :, None]
    pa = np.clip(upscale_plane(a, out_w, out_h), 0.0, 1.0)
    prgb = np.stack([upscale_plane(prem[:, :, c], out_w, out_h) for c in range(3)], axis=2)
    rgb_out = np.where(pa[:, :, None] > 1e-4, prgb / np.maximum(pa[:, :, None], 1e-4), 0.0)
    out = np.concatenate([np.clip(rgb_out, 0.0, 1.0), pa[:, :, None]], axis=2)
    return Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), mode="RGBA")


def load(path):
    im = Image.open(path)
    frames = [f.convert("RGBA") for f in ImageSequence.Iterator(im)]
    durs = [f.info.get("duration", 80) for f in ImageSequence.Iterator(im)]
    return frames, durs


def content_bbox(rgba):
    a = np.array(rgba)[:, :, 3]
    ys, xs = np.nonzero(a > 0)
    if not len(xs):
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())


def boxes_union(boxes):
    xs0 = min(b[0] for b in boxes)
    ys0 = min(b[1] for b in boxes)
    xs1 = max(b[2] for b in boxes)
    ys1 = max(b[3] for b in boxes)
    return xs0, ys0, xs1, ys1


def build_head():
    frames, durs = load(os.path.join(WORKSPACE, "head.gif"))
    box = boxes_union([content_bbox(f) for f in frames])
    left, top, right, bottom = box[0] - 1, box[1] - 1, box[2] + 2, frames[0].size[1]
    left, top = max(0, left), max(0, top)
    cw, ch = right - left, bottom - top
    out_dir = os.path.join(OUT_ROOT, "head")
    os.makedirs(out_dir, exist_ok=True)
    rel = []
    for i, f in enumerate(frames):
        img = soft_rgba(f.crop((left, top, right, bottom)), cw * UPSCALE, ch * UPSCALE)
        name = f"frame-{i}.png"
        img.save(os.path.join(out_dir, name), optimize=True)
        rel.append(f"assets-v2/head/{name}")
    return {
        "frames": rel,
        "durations": durs,
        "content": {"w": cw, "h": ch},
        "phys": {"w": cw, "h": ch},
        "image": {"w": cw * UPSCALE, "h": ch * UPSCALE},
        "upscale": UPSCALE,
    }


def build_body():
    frames, durs = load(os.path.join(WORKSPACE, "body.gif"))
    items = []
    for f in frames:
        b = content_bbox(f)
        items.append((f.crop((b[0], b[1], b[2] + 1, b[3] + 1)), b[2] - b[0] + 1, b[3] - b[1] + 1))
    max_w = max(i[1] for i in items)
    max_h = max(i[2] for i in items)
    out_dir = os.path.join(OUT_ROOT, "body")
    os.makedirs(out_dir, exist_ok=True)
    rel = []
    for i, (crop, w, h) in enumerate(items):
        canvas = Image.new("RGBA", (max_w, max_h), (0, 0, 0, 0))
        # 底边对齐 + 水平居中，读起来就是"在地上拉伸/压扁"
        canvas.paste(crop, ((max_w - w) // 2, max_h - h), crop)
        img = soft_rgba(canvas, max_w * UPSCALE, max_h * UPSCALE)
        name = f"frame-{i}.png"
        img.save(os.path.join(out_dir, name), optimize=True)
        rel.append(f"assets-v2/body/{name}")
    return {
        "frames": rel,
        "durations": durs,
        "content": {"w": max_w, "h": max_h},
        # 物理/碰撞用"圆团帧"（第 0 帧）的尺寸，不用被压扁帧撑大的画布
        "phys": {"w": items[0][1], "h": items[0][2]},
        "image": {"w": max_w * UPSCALE, "h": max_h * UPSCALE},
        "upscale": UPSCALE,
    }


def main():
    os.makedirs(OUT_ROOT, exist_ok=True)
    meta = {"head": build_head(), "body": build_body()}
    path = os.path.join(OUT_ROOT, "sprite-meta-v2.json")
    with open(path, "w", encoding="utf-8") as fp:
        json.dump(meta, fp, ensure_ascii=False, indent=2)
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
