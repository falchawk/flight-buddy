"""可逆 WebP 変換（scripts/webp_lossless.py）のテスト：画素が同じものだけ WebP にし、そうでなければ PNG のまま。"""
import hashlib
import io
import os
import struct
import sys
import tempfile
import unittest
import zlib

sys.path.insert(0, os.path.dirname(__file__))
from PIL import Image  # noqa: E402

import charts  # noqa: E402
import webp_lossless as W  # noqa: E402


def png_bytes(im, **kw):
    b = io.BytesIO()
    im.save(b, "PNG", **kw)
    return b.getvalue()


def chunk(t, d):
    return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)


def grid(w=64, h=48, mode="RGB"):
    im = Image.new("RGB", (w, h))
    for y in range(h):
        for x in range(w):
            im.putpixel((x, y), ((x * 4) % 256, (y * 5) % 256, ((x + y) * 3) % 256))
    return im.convert(mode) if mode != "RGB" else im


def rgba_bytes(png):
    return Image.open(io.BytesIO(png)).convert("RGBA").tobytes()


class Convert(unittest.TestCase):
    def check_ok(self, png):
        w, why = W.convert(png)
        self.assertEqual(why, "ok", why)
        self.assertLess(len(w), len(png))
        self.assertEqual(Image.open(io.BytesIO(w)).convert("RGBA").tobytes(), rgba_bytes(png))   # RGBA がバイト単位で同じ
        return w

    def test_rgb_and_rgba(self):
        self.check_ok(png_bytes(grid()))
        im = grid(mode="RGBA")
        self.check_ok(png_bytes(im))

    def test_transparent_pixels_keep_hidden_rgb(self):
        # 完全に透明な画素の RGB も同じ（exact=True が無いとここで食い違う）
        im = Image.new("RGBA", (64, 64), (10, 200, 30, 0))
        for x in range(0, 64, 3):
            im.putpixel((x, 5), (255, 0, 0, 255))
            im.putpixel((x, 9), (7, 77, 177, 0))
        w = self.check_ok(png_bytes(im))
        self.assertEqual(Image.open(io.BytesIO(w)).convert("RGBA").getpixel((1, 1)), (10, 200, 30, 0))

    def test_palette_with_trns_and_4bit(self):
        im = Image.new("P", (80, 60))
        im.putpalette([i % 256 for i in range(768)])
        for y in range(60):
            for x in range(80):
                im.putpixel((x, y), (x // 5 + y // 4) % 16)
        self.assertEqual(W.convert(png_bytes(im, transparency=bytes([0, 255, 128] + [255] * 13), bits=4))[1], "skip:partial-alpha")
        self.check_ok(png_bytes(im, transparency=bytes([0, 255] + [255] * 14), bits=4))  # 完全透明と完全不透明だけなら可
        self.check_ok(png_bytes(im))

    def test_gray_and_gray_alpha_and_1bit(self):
        self.check_ok(png_bytes(grid().convert("L")))
        self.check_ok(png_bytes(grid().convert("LA")))
        self.check_ok(png_bytes(grid(128, 96).convert("1"), bits=1))

    def test_srgb_icc_is_kept(self):
        from PIL import ImageCms
        prof = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
        png = png_bytes(grid(400, 300), icc_profile=prof)
        w = self.check_ok(png)
        self.assertEqual(Image.open(io.BytesIO(w)).info.get("icc_profile"), prof)   # ICC も WebP に持たせる

    def test_kept_as_png(self):
        # 16bit・グレー ICC・アニメ PNG・小さすぎて WebP のほうが大きい画像は変換しない
        im16 = Image.new("I;16", (32, 32), 1000)
        self.assertEqual(W.convert(png_bytes(im16))[1], "skip:16bit")
        from PIL import ImageCms
        gray = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
        gray = gray[:16] + b"GRAY" + gray[20:]
        self.assertEqual(W.convert(png_bytes(grid().convert("L"), icc_profile=gray))[1], "skip:icc-gray")
        apng = io.BytesIO()
        a = [Image.new("RGB", (16, 16), (i * 40, 0, 0)) for i in range(3)]
        a[0].save(apng, "PNG", save_all=True, append_images=a[1:])
        self.assertEqual(W.convert(apng.getvalue())[1], "skip:apng")
        import random
        rnd = random.Random(1)
        noise = Image.new("RGB", (4, 4))
        for y in range(4):
            for x in range(4):
                noise.putpixel((x, y), (rnd.randrange(256), rnd.randrange(256), rnd.randrange(256)))
        tiny = png_bytes(noise, optimize=True)
        w, why = W.convert(tiny)
        self.assertIsNone(w)
        self.assertEqual(why, "bigger")
        self.assertEqual(W.convert(b"not a png at all, just text bytes!!!!!!!!!!")[1], "skip:not-png")
        # 半透明（アンチエイリアス等）は Chrome の canvas で PNG と画素が一致しないので変換しない。完全透明・完全不透明は可
        soft = Image.new("RGBA", (80, 80), (10, 20, 30, 255))
        for x in range(80):
            soft.putpixel((x, 40), (10, 20, 30, 80))
        self.assertEqual(W.convert(png_bytes(soft))[1], "skip:partial-alpha")
        bin_a = Image.new("RGBA", (80, 80), (10, 20, 30, 255))
        for x in range(40):
            bin_a.putpixel((x, 40), (10, 20, 30, 0))
        self.assertEqual(W.convert(png_bytes(bin_a))[1], "ok")

    def test_mismatch_falls_back_to_png(self):
        # デコード結果が元と違えば（ここでは WebP エンコードを細工して）PNG のまま
        png = png_bytes(grid())
        orig = Image.Image.save

        def bad_save(self, fp, format=None, **params):
            if format == "WEBP":
                params["lossless"] = False
                params["quality"] = 20
            return orig(self, fp, format, **params)
        Image.Image.save = bad_save
        try:
            w, why = W.convert(png)
        finally:
            Image.Image.save = orig
        self.assertIsNone(w)
        self.assertEqual(why, "mismatch")


class MemoAndFetcher(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.td, "blobs"))
        W._memos.clear()

    def test_store_converts_and_memoizes(self):
        F = charts.Fetcher(self.td, workers=2)
        png = png_bytes(grid(200, 150))
        rel = F.store(png, "png")
        self.assertTrue(rel.endswith(".webp"))
        body = open(os.path.join(self.td, "blobs", os.path.basename(rel)), "rb").read()
        self.assertEqual(hashlib.sha256(body).hexdigest(), os.path.basename(rel).split(".")[0])   # 内容アドレスは WebP の sha256
        self.assertEqual(Image.open(io.BytesIO(body)).convert("RGBA").tobytes(), rgba_bytes(png))
        n = F.webp.stats["converted"]
        self.assertEqual(F.store(png, "png"), rel)                      # 2度目は変換しない
        self.assertEqual(F.webp.stats["converted"], n)
        self.assertEqual(F.webp.stats["memo"], 1)
        # jpg・webp は触らない
        self.assertTrue(F.store(b"\xff\xd8\xff-jpeg-ish", "jpg").endswith(".jpg"))
        # 変換できない画像は PNG のまま保存し、結果を覚える
        tiny = png_bytes(Image.new("RGB", (4, 4), (1, 2, 3)))
        import random
        rnd = random.Random(2)
        noise = Image.new("RGB", (4, 4))
        for y in range(4):
            for x in range(4):
                noise.putpixel((x, y), (rnd.randrange(256), rnd.randrange(256), rnd.randrange(256)))
        tiny = png_bytes(noise, optimize=True)
        r2 = F.store(tiny, "png")
        self.assertTrue(r2.endswith(".png"))
        F.save()
        with open(os.path.join(self.td, ".cache", "webpmap.json")) as fh:
            m = __import__("json").load(fh)
        self.assertIsNone(m[hashlib.sha256(tiny).hexdigest()]["w"])
        self.assertEqual(m[hashlib.sha256(png).hexdigest()]["r"], "ok")

    def test_env_switch_disables(self):
        os.environ["FB_NO_WEBP"] = "1"
        try:
            F = charts.Fetcher(self.td, workers=1)
            self.assertTrue(F.store(png_bytes(grid(100, 80)), "png").endswith(".png"))
        finally:
            del os.environ["FB_NO_WEBP"]

    def test_old_png_blob_reference_is_upgraded(self):
        # 前回までに PNG で保存した blob を指す参照（urlmap の hit・引き継いだコマ）は WebP の参照に直る
        png = png_bytes(grid(120, 90))
        sha = hashlib.sha256(png).hexdigest()
        with open(os.path.join(self.td, "blobs", sha + ".png"), "wb") as fh:
            fh.write(png)
        F = charts.Fetcher(self.td, workers=1)
        F.urlmap["http://x/a.png"] = {"f": f"data/blobs/{sha}.png", "t": 9e9}
        rel = F.image("http://x/a.png", immutable=True)
        self.assertTrue(rel.endswith(".webp"))
        self.assertTrue(F.urlmap["http://x/a.png"]["f"].endswith(".webp"))
        charts_obj = {"categories": [{"items": [{"product": {"variants": [{"frames": [{"images": [{"file": f"data/blobs/{sha}.png"}, {"file": "data/blobs/z.jpg"}]}]}]}}]}]}
        self.assertEqual(charts.upgrade_png_refs(charts_obj, self.td), 1)
        self.assertEqual([i["file"] for i in charts_obj["categories"][0]["items"][0]["product"]["variants"][0]["frames"][0]["images"]], [rel, "data/blobs/z.jpg"])
        # blob が無い PNG の参照はそのまま
        miss = {"categories": [{"items": [{"product": {"variants": [{"frames": [{"images": [{"file": "data/blobs/" + "0" * 64 + ".png"}]}]}]}}]}]}
        self.assertEqual(charts.upgrade_png_refs(miss, self.td), 0)

    def test_brief_images_converted(self):
        import build_pack
        root = self.td
        data = os.path.join(root, "data")
        os.makedirs(os.path.join(data, "blobs"))
        img_dir = os.path.join(root, "brief-img")
        os.makedirs(img_dir)
        with open(os.path.join(img_dir, "a.png"), "wb") as fh:
            fh.write(png_bytes(grid(300, 200)))
        old = build_pack.DATA, build_pack.ROOT
        build_pack.DATA = data
        build_pack.ROOT = root
        try:
            out = build_pack.brief_images("![x](brief-img/a.png)", img_dir)
        finally:
            build_pack.DATA, build_pack.ROOT = old
        self.assertEqual(list(out), ["a.png"])
        self.assertTrue(out["a.png"]["file"].endswith(".webp"))

    def test_carried_brief_png_is_upgraded(self):
        import build_pack
        root = self.td
        data = os.path.join(root, "data")
        os.makedirs(os.path.join(data, "blobs"), exist_ok=True)
        # 前回パックに PNG のまま残っていた BRIEF 画像
        raw = png_bytes(grid(300, 200))
        sha = __import__('hashlib').sha256(raw).hexdigest()
        src = os.path.join(root, "data", "blobs", f"{sha}.png")
        os.makedirs(os.path.dirname(src), exist_ok=True)
        with open(src, "wb") as fh:
            fh.write(raw)
        old = build_pack.DATA, build_pack.ROOT
        build_pack.DATA = data
        build_pack.ROOT = root
        try:
            out = build_pack.upgrade_brief_images({"a.png": {"file": f"data/blobs/{sha}.png", "bytes": len(raw)}})
        finally:
            build_pack.DATA, build_pack.ROOT = old
        self.assertTrue(out["a.png"]["file"].endswith(".webp"))
        self.assertTrue(os.path.exists(os.path.join(root, out["a.png"]["file"])))


if __name__ == "__main__":
    unittest.main()
