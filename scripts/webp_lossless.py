"""パックの PNG を可逆 WebP にする（画素は1つも変えない）。

- 変換した WebP を必ずデコードし直し、元の PNG を RGBA にしたものとバイト単位で同じか確かめる。
  同じでない・WebP のほうが小さくない・PNG が色の扱い（ICC・16bit・アニメ）を持っていて同じにできない時は PNG のまま使う。
- 非可逆圧縮はどこにも使わない。
- 結果は data/.cache/webpmap.json に（PNG の sha256 → WebP の sha256 または None）覚え、同じ画像を2度は変換しない。
  変換するのは新しい画像・変わった画像だけ（1枚 約0.05秒、8スレッドで1,200枚が約9秒）。
"""
import hashlib
import io
import json
import os
import struct
import threading
import time

PNG_SIG = b"\x89PNG\r\n\x1a\n"
MAX_PIXELS = 40_000_000
_KEEP_DAYS = 14


def _chunk_types(b):
    i, out = 8, []
    while i + 8 <= len(b):
        n = struct.unpack(">I", b[i:i + 4])[0]
        out.append(b[i + 4:i + 8].decode("latin1"))
        i += 12 + n
    return out


def convert(png):
    """PNG のバイト列 → (WebP のバイト列 or None, 理由)。理由は 'ok' / 'bigger' / 'mismatch' / 'skip:…'。"""
    from PIL import Image
    if png[:8] != PNG_SIG or len(png) < 33:
        return None, "skip:not-png"
    depth, ctype = png[24], png[25]
    if depth > 8:
        return None, "skip:16bit"
    types = _chunk_types(png)
    if "acTL" in types:
        return None, "skip:apng"
    im = Image.open(io.BytesIO(png))
    if im.width * im.height > MAX_PIXELS:
        return None, "skip:huge"
    icc = im.info.get("icc_profile")
    if icc:
        # 色空間が RGB の ICC だけ WebP にも持たせる（ブラウザは WebP の ICC も解釈する）。グレー等は PNG のまま
        if icc[16:20] != b"RGB ":
            return None, "skip:icc-" + icc[16:20].decode("latin1").strip().lower()
    src = im.convert("RGBA")
    # Chrome の canvas getImageData は、半透明（アルファが 0 でも 255 でもない）画素があると、
    # 可逆 WebP でも PNG と RGB が最大十数違う（アルファは同じ）。Pillow では一致するが、端末の描画は Chrome/WebKit なので、半透明がある画像は PNG のままにする。
    a = src.getchannel("A")
    amin, amax = a.getextrema()
    if amin < amax and any(a.histogram()[i] for i in range(1, 255)):
        return None, "skip:partial-alpha"
    has_alpha = ctype in (4, 6) or "transparency" in im.info
    enc = src if has_alpha else src.convert("RGB")
    out = io.BytesIO()
    # exact=True：完全に透明な画素の RGB 値まで保つ（これが無いと RGBA の比較で一致しない）
    enc.save(out, "WEBP", lossless=True, quality=100, method=4, exact=True, icc_profile=icc)
    w = out.getvalue()
    dec = Image.open(io.BytesIO(w))
    dec.load()
    if dec.size != src.size or dec.convert("RGBA").tobytes() != src.tobytes():
        return None, "mismatch"
    if len(w) >= len(png):
        return None, "bigger"
    return w, "ok"


class Memo:
    """data/.cache/webpmap.json。{png_sha: {"w": webp_sha|None, "r": 理由, "t": 時刻}}"""

    def __init__(self, data_dir):
        self.data_dir = data_dir
        self.blob_dir = os.path.join(data_dir, "blobs")
        self.path = os.path.join(data_dir, ".cache", "webpmap.json")
        self.lock = threading.Lock()
        self.stats = {"converted": 0, "memo": 0, "kept": 0, "bytes_in": 0, "bytes_out": 0, "seconds": 0.0}
        try:
            with open(self.path) as f:
                self.map = json.load(f)
        except Exception:  # noqa: BLE001
            self.map = {}
        # v2: 半透明画素は Chrome の canvas で一致しないので PNG のまま（古い「ok」は取り直す）
        ver = self.map.pop("__v", 1) if isinstance(self.map, dict) else 1
        if ver < 2 and isinstance(self.map, dict):
            self.map = {k: v for k, v in self.map.items() if isinstance(v, dict) and v.get("w") is None}

    def save(self):
        with self.lock:
            cutoff = time.time() - _KEEP_DAYS * 86400
            self.map = {k: v for k, v in self.map.items() if v.get("t", 0) > cutoff}
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            tmp = self.path + ".tmp"
            with open(tmp, "w") as f:
                json.dump({"__v": 2, **self.map}, f)
            os.replace(tmp, self.path)

    def png_to_blob(self, png):
        """PNG のバイト列 → (保存するバイト列, 拡張子)。WebP にできなければ (png, 'png')。"""
        sha = hashlib.sha256(png).hexdigest()
        with self.lock:
            hit = self.map.get(sha)
        if hit is not None:
            w = hit.get("w")
            if w is None:
                with self.lock:
                    hit["t"] = time.time()
                    self.stats["memo"] += 1
                    self.stats["kept"] += 1
                return png, "png"
            p = os.path.join(self.blob_dir, f"{w}.webp")
            if os.path.exists(p):
                with self.lock:
                    hit["t"] = time.time()
                    self.stats["memo"] += 1
                with open(p, "rb") as f:
                    return f.read(), "webp"
        t0 = time.time()
        try:
            w, reason = convert(png)
        except Exception as e:  # noqa: BLE001
            w, reason = None, f"skip:error-{type(e).__name__}"
        dt = time.time() - t0
        with self.lock:
            self.stats["seconds"] += dt
            if w is None:
                self.map[sha] = {"w": None, "r": reason, "t": time.time()}
                self.stats["kept"] += 1
                return png, "png"
            self.map[sha] = {"w": hashlib.sha256(w).hexdigest(), "r": "ok", "t": time.time()}
            self.stats["converted"] += 1
            self.stats["bytes_in"] += len(png)
            self.stats["bytes_out"] += len(w)
        return w, "webp"

    def upgrade_rel(self, rel):
        """data/blobs/<sha>.png を指す参照を、WebP にできるものは WebP の参照にする（blob が無ければそのまま）。"""
        if not rel or not rel.endswith(".png"):
            return rel
        p = os.path.join(self.blob_dir, os.path.basename(rel))
        if not os.path.exists(p):
            return rel
        with open(p, "rb") as f:
            png = f.read()
        body, ext = self.png_to_blob(png)
        if ext != "webp":
            return rel
        sha = hashlib.sha256(body).hexdigest()
        dst = os.path.join(self.blob_dir, f"{sha}.webp")
        if not os.path.exists(dst):
            with open(dst + ".tmp", "wb") as f:
                f.write(body)
            os.replace(dst + ".tmp", dst)
        return f"data/blobs/{sha}.webp"


_memos = {}
_memos_lock = threading.Lock()


def memo_for(data_dir):
    key = os.path.abspath(data_dir)
    with _memos_lock:
        if key not in _memos:
            _memos[key] = Memo(key)
        return _memos[key]
