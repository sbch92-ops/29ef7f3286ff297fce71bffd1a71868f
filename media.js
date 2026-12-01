/* Momo Interior — photo ingest, document scan, and annotation helpers.
   Kept as a local file so the Home Screen app can use it offline. */
(function (global) {
  "use strict";

  var MAX_EDGE = 3000;
  var JPEG_QUALITY = 0.92;
  var dbName = "momo-intake-media";
  var storeName = "media";

  function init(opts) {
    if (!opts) return;
    if (opts.dbName) dbName = opts.dbName;
    if (opts.storeName) storeName = opts.storeName;
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(storeName)) {
          var store = db.createObjectStore(storeName, { keyPath: "id" });
          store.createIndex("briefId", "briefId", { unique: false });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function withStore(mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, mode);
        var store = tx.objectStore(storeName);
        var result;
        tx.oncomplete = function () { db.close(); resolve(result); };
        tx.onerror = function () { db.close(); reject(tx.error); };
        try {
          result = fn(store, tx);
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  function putRecord(rec) {
    return withStore("readwrite", function (store) { store.put(rec); return rec.id; });
  }

  function getRecord(id) {
    return withStore("readonly", function (store) {
      return new Promise(function (resolve, reject) {
        var req = store.get(id);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    }).then(function (v) { return v && v.then ? v : v; });
  }

  // withStore above doesn't unwrap inner promises correctly; use explicit helpers:
  function idbGet(id) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, "readonly");
        var req = tx.objectStore(storeName).get(id);
        req.onsuccess = function () { db.close(); resolve(req.result || null); };
        req.onerror = function () { db.close(); reject(req.error); };
      });
    });
  }

  function idbPut(rec) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, "readwrite");
        tx.oncomplete = function () { db.close(); resolve(rec.id); };
        tx.onerror = function () { db.close(); reject(tx.error); };
        tx.objectStore(storeName).put(rec);
      });
    });
  }

  function idbDelete(id) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, "readwrite");
        tx.oncomplete = function () { db.close(); resolve(); };
        tx.onerror = function () { db.close(); reject(tx.error); };
        tx.objectStore(storeName).delete(id);
      });
    });
  }

  function idbListByBrief(briefId) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, "readonly");
        var store = tx.objectStore(storeName);
        var req;
        if (store.indexNames.contains("briefId")) {
          req = store.index("briefId").getAll(briefId);
        } else {
          req = store.getAll();
        }
        req.onsuccess = function () {
          db.close();
          var rows = (req.result || []).filter(function (r) { return r.briefId === briefId; });
          rows.sort(function (a, b) { return (a.createdAt || "").localeCompare(b.createdAt || ""); });
          resolve(rows);
        };
        req.onerror = function () { db.close(); reject(req.error); };
      });
    });
  }

  function idbClearBrief(briefId) {
    return idbListByBrief(briefId).then(function (rows) {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(storeName, "readwrite");
          var store = tx.objectStore(storeName);
          rows.forEach(function (r) { store.delete(r.id); });
          tx.oncomplete = function () { db.close(); resolve(rows.length); };
          tx.onerror = function () { db.close(); reject(tx.error); };
        });
      });
    });
  }

  function readJpegOrientation(blob) {
    return blob.slice(0, 64 * 1024).arrayBuffer().then(function (buf) {
      var view = new DataView(buf);
      if (view.byteLength < 4 || view.getUint16(0) !== 0xFFD8) return 1;
      var offset = 2;
      while (offset + 4 < view.byteLength) {
        var marker = view.getUint16(offset);
        offset += 2;
        if (marker === 0xFFE1) {
          if (offset + 8 > view.byteLength) return 1;
          var little = false;
          if (view.getUint32(offset + 2) !== 0x45786966) return 1; // Exif
          var tiff = offset + 8;
          if (view.getUint16(tiff) === 0x4949) little = true;
          else if (view.getUint16(tiff) !== 0x4D4D) return 1;
          var ifd = tiff + view.getUint32(tiff + 4, little);
          var entries = view.getUint16(ifd, little);
          for (var i = 0; i < entries; i++) {
            var entry = ifd + 2 + i * 12;
            if (entry + 12 > view.byteLength) break;
            if (view.getUint16(entry, little) === 0x0112) {
              return view.getUint16(entry + 8, little) || 1;
            }
          }
          return 1;
        }
        if ((marker & 0xFF00) !== 0xFF00) break;
        if (offset + 2 > view.byteLength) break;
        offset += view.getUint16(offset);
      }
      return 1;
    }).catch(function () { return 1; });
  }

  function applyOrientation(ctx, w, h, orientation) {
    switch (orientation) {
      case 2: ctx.transform(-1, 0, 0, 1, w, 0); return { w: w, h: h };
      case 3: ctx.transform(-1, 0, 0, -1, w, h); return { w: w, h: h };
      case 4: ctx.transform(1, 0, 0, -1, 0, h); return { w: w, h: h };
      case 5: ctx.transform(0, 1, 1, 0, 0, 0); return { w: h, h: w };
      case 6: ctx.transform(0, 1, -1, 0, h, 0); return { w: h, h: w };
      case 7: ctx.transform(0, -1, -1, 0, h, w); return { w: h, h: w };
      case 8: ctx.transform(0, -1, 1, 0, 0, w); return { w: h, h: w };
      default: return { w: w, h: h };
    }
  }

  function orientedSize(w, h, orientation) {
    if (orientation >= 5 && orientation <= 8) return { w: h, h: w };
    return { w: w, h: h };
  }

  function blobFromCanvas(canvas, type, quality) {
    return new Promise(function (resolve) {
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob);
        else {
          var data = canvas.toDataURL(type || "image/jpeg", quality);
          var arr = data.split(","), mime = arr[0].match(/:(.*?);/)[1];
          var bstr = atob(arr[1]), n = bstr.length, u8 = new Uint8Array(n);
          while (n--) u8[n] = bstr.charCodeAt(n);
          resolve(new Blob([u8], { type: mime }));
        }
      }, type || "image/jpeg", quality);
    });
  }

  function loadHtmlImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error("decode-failed")); };
      img.src = src;
    });
  }

  function decodeImage(blob, opts) {
    opts = opts || {};
    var orientationPromise = opts.skipExif ? Promise.resolve(1) : readJpegOrientation(blob);
    return orientationPromise.then(function (orientation) {
      var bitmapOpts = { imageOrientation: "from-image" };
      if (typeof createImageBitmap === "function") {
        return createImageBitmap(blob, bitmapOpts).then(function (bmp) {
          return { source: bmp, width: bmp.width, height: bmp.height, orientation: orientation, usedBitmapOrientation: true };
        }).catch(function () {
          return createImageBitmap(blob).then(function (bmp) {
            var size = orientedSize(bmp.width, bmp.height, orientation);
            return { source: bmp, width: size.w, height: size.h, orientation: orientation, usedBitmapOrientation: false };
          });
        });
      }
      var url = URL.createObjectURL(blob);
      return loadHtmlImage(url).then(function (img) {
        URL.revokeObjectURL(url);
        var size = orientedSize(img.naturalWidth, img.naturalHeight, orientation);
        return { source: img, width: size.w, height: size.h, orientation: orientation, usedBitmapOrientation: false };
      }).catch(function (err) {
        URL.revokeObjectURL(url);
        throw err;
      });
    });
  }

  function drawOriented(ctx, source, sw, sh, orientation, alreadyOriented) {
    if (alreadyOriented) {
      ctx.drawImage(source, 0, 0);
      return;
    }
    ctx.save();
    applyOrientation(ctx, sw, sh, orientation);
    ctx.drawImage(source, 0, 0);
    ctx.restore();
  }

  function closeSource(source) {
    if (source && typeof source.close === "function") {
      try { source.close(); } catch (e) {}
    }
  }

  function ingestFile(file) {
    var original = file instanceof Blob ? file : new Blob([file], { type: (file && file.type) || "application/octet-stream" });
    var name = (file && file.name) || "photo.jpg";
    var type = original.type || "";
    return decodeImage(original).then(function (decoded) {
      var srcW = decoded.source.width || decoded.source.naturalWidth;
      var srcH = decoded.source.height || decoded.source.naturalHeight;
      var outW = decoded.width;
      var outH = decoded.height;
      var already = !!decoded.usedBitmapOrientation;
      var resized = false;
      var longEdge = Math.max(outW, outH);
      var scale = longEdge > MAX_EDGE ? MAX_EDGE / longEdge : 1;
      var canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(outW * scale));
      canvas.height = Math.max(1, Math.round(outH * scale));
      var ctx = canvas.getContext("2d", { alpha: false });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      if (scale !== 1) {
        resized = true;
        if (already) {
          ctx.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
        } else {
          ctx.save();
          ctx.scale(scale, scale);
          drawOriented(ctx, decoded.source, srcW, srcH, decoded.orientation, false);
          ctx.restore();
        }
      } else if (!already && decoded.orientation && decoded.orientation !== 1) {
        drawOriented(ctx, decoded.source, srcW, srcH, decoded.orientation, false);
      } else if (already && (type === "image/jpeg" || type === "image/jpg") && decoded.orientation === 1) {
        closeSource(decoded.source);
        return {
          originalBlob: original,
          workingBlob: original,
          width: outW,
          height: outH,
          resized: false,
          fileName: name,
          mime: type || "image/jpeg"
        };
      } else {
        ctx.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
      }
      closeSource(decoded.source);
      var outType = "image/jpeg";
      return blobFromCanvas(canvas, outType, JPEG_QUALITY).then(function (working) {
        return {
          originalBlob: resized ? working : original,
          workingBlob: working,
          width: canvas.width,
          height: canvas.height,
          resized: resized,
          fileName: name,
          mime: outType
        };
      });
    }).catch(function (err) {
      var msg = "This photo couldn't be opened.";
      if (/heic|heif/i.test(type) || /\.heic$/i.test(name)) {
        msg = "This photo couldn't be opened (HEIC). Try Take photo, or pick a JPEG from the library.";
      }
      var e = new Error(msg);
      e.cause = err;
      throw e;
    });
  }

  function makeThumb(blob, maxEdge) {
    maxEdge = maxEdge || 400;
    return decodeImage(blob, { skipExif: false }).then(function (decoded) {
      var w = decoded.width, h = decoded.height;
      var scale = Math.min(1, maxEdge / Math.max(w, h));
      var canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      var ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      if (decoded.usedBitmapOrientation) ctx.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
      else {
        ctx.save();
        ctx.scale(scale, scale);
        drawOriented(ctx, decoded.source, decoded.source.width || decoded.source.naturalWidth, decoded.source.height || decoded.source.naturalHeight, decoded.orientation, false);
        ctx.restore();
      }
      closeSource(decoded.source);
      return blobFromCanvas(canvas, "image/jpeg", 0.8);
    });
  }

  /* ---------- geometry / scan ---------- */

  function dist(a, b) {
    var dx = a.x - b.x, dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function orderQuad(pts) {
    var copy = pts.map(function (p) { return { x: p.x, y: p.y }; });
    copy.sort(function (a, b) { return (a.y + a.x) - (b.y + b.x); });
    var tl = copy[0], br = copy[3];
    var mid = [copy[1], copy[2]];
    mid.sort(function (a, b) { return (a.x - a.y) - (b.x - b.y); });
    // After sorting mid by x-y: smaller x-y tends to be BL? Let's use:
    // remaining two: one has smaller x (BL or wait)
    // Standard trick: among the two middle sum points, the one with smaller x is BL if... 
    // Better: sort remaining by x
    var leftRight = [copy[1], copy[2]];
    var tr, bl;
    if (leftRight[0].x > leftRight[1].x) {
      tr = leftRight[0];
      bl = leftRight[1];
    } else {
      tr = leftRight[1];
      bl = leftRight[0];
    }
    return [tl, tr, br, bl];
  }

  function defaultQuad(w, h, inset) {
    inset = inset == null ? 0.08 : inset;
    var x0 = w * inset, y0 = h * inset, x1 = w * (1 - inset), y1 = h * (1 - inset);
    return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  }

  function gaussianKernel(size, sigma) {
    var k = [], s = 0, r = (size - 1) / 2, i, x, v;
    for (i = 0; i < size; i++) {
      x = i - r;
      v = Math.exp(-(x * x) / (2 * sigma * sigma));
      k.push(v); s += v;
    }
    for (i = 0; i < size; i++) k[i] /= s;
    return k;
  }

  function convolve1d(src, w, h, kernel, horizontal) {
    var out = new Float32Array(w * h);
    var r = (kernel.length - 1) / 2;
    var x, y, i, s, k, xx, yy, ix, iy;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        s = 0;
        for (i = 0; i < kernel.length; i++) {
          k = i - r;
          if (horizontal) {
            xx = x + k;
            if (xx < 0) xx = 0;
            if (xx >= w) xx = w - 1;
            s += src[y * w + xx] * kernel[i];
          } else {
            yy = y + k;
            if (yy < 0) yy = 0;
            if (yy >= h) yy = h - 1;
            s += src[yy * w + x] * kernel[i];
          }
        }
        out[y * w + x] = s;
      }
    }
    return out;
  }

  function convexHull(points) {
    if (points.length < 3) return points.slice();
    var pts = points.slice().sort(function (a, b) { return a.x === b.x ? a.y - b.y : a.x - b.x; });
    function cross(o, a, b) { return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x); }
    var lower = [], upper = [], i;
    for (i = 0; i < pts.length; i++) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pts[i]) <= 0) lower.pop();
      lower.push(pts[i]);
    }
    for (i = pts.length - 1; i >= 0; i--) {
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pts[i]) <= 0) upper.pop();
      upper.push(pts[i]);
    }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  function quadFromHull(hull) {
    if (hull.length <= 4) return hull.slice();
    var pts = hull.slice();
    function areaContrib(i) {
      var n = pts.length;
      var a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n];
      return Math.abs((a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y)) / 2);
    }
    while (pts.length > 4) {
      var minI = 0, minA = Infinity, i, a;
      for (i = 0; i < pts.length; i++) {
        a = areaContrib(i);
        if (a < minA) { minA = a; minI = i; }
      }
      pts.splice(minI, 1);
    }
    return pts;
  }

  function polygonArea(pts) {
    var a = 0, n = pts.length, i;
    for (i = 0; i < n; i++) {
      var p = pts[i], q = pts[(i + 1) % n];
      a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a / 2);
  }

  function detectQuad(imageData) {
    var srcW = imageData.width, srcH = imageData.height;
    var maxDet = 480;
    var scale = Math.min(1, maxDet / Math.max(srcW, srcH));
    var w = Math.max(1, Math.round(srcW * scale));
    var h = Math.max(1, Math.round(srcH * scale));
    var c = document.createElement("canvas");
    c.width = w; c.height = h;
    var ctx = c.getContext("2d", { willReadFrequently: true });
    // draw full image data downscaled
    var full = document.createElement("canvas");
    full.width = srcW; full.height = srcH;
    full.getContext("2d").putImageData(imageData, 0, 0);
    ctx.drawImage(full, 0, 0, w, h);
    var pix = ctx.getImageData(0, 0, w, h).data;
    var gray = new Float32Array(w * h);
    var i, x, y;
    for (i = 0; i < w * h; i++) {
      gray[i] = 0.299 * pix[i * 4] + 0.587 * pix[i * 4 + 1] + 0.114 * pix[i * 4 + 2];
    }
    var k = gaussianKernel(5, 1.2);
    var blurred = convolve1d(convolve1d(gray, w, h, k, true), w, h, k, false);
    var mag = new Float32Array(w * h);
    var maxM = 0;
    for (y = 1; y < h - 1; y++) {
      for (x = 1; x < w - 1; x++) {
        var gx = -blurred[(y - 1) * w + (x - 1)] + blurred[(y - 1) * w + (x + 1)]
               - 2 * blurred[y * w + (x - 1)] + 2 * blurred[y * w + (x + 1)]
               - blurred[(y + 1) * w + (x - 1)] + blurred[(y + 1) * w + (x + 1)];
        var gy = -blurred[(y - 1) * w + (x - 1)] - 2 * blurred[(y - 1) * w + x] - blurred[(y - 1) * w + (x + 1)]
               + blurred[(y + 1) * w + (x - 1)] + 2 * blurred[(y + 1) * w + x] + blurred[(y + 1) * w + (x + 1)];
        var m = Math.sqrt(gx * gx + gy * gy);
        mag[y * w + x] = m;
        if (m > maxM) maxM = m;
      }
    }
    var hi = maxM * 0.22, lo = maxM * 0.10;
    var edge = new Uint8Array(w * h);
    for (i = 0; i < w * h; i++) {
      if (mag[i] >= hi) edge[i] = 2;
      else if (mag[i] >= lo) edge[i] = 1;
    }
    // simple hysteresis
    var changed = true, guard = 0;
    while (changed && guard < 4) {
      changed = false; guard++;
      for (y = 1; y < h - 1; y++) {
        for (x = 1; x < w - 1; x++) {
          if (edge[y * w + x] !== 1) continue;
          if (edge[(y - 1) * w + x] === 2 || edge[(y + 1) * w + x] === 2 ||
              edge[y * w + x - 1] === 2 || edge[y * w + x + 1] === 2 ||
              edge[(y - 1) * w + x - 1] === 2 || edge[(y - 1) * w + x + 1] === 2 ||
              edge[(y + 1) * w + x - 1] === 2 || edge[(y + 1) * w + x + 1] === 2) {
            edge[y * w + x] = 2;
            changed = true;
          }
        }
      }
    }
    for (i = 0; i < w * h; i++) edge[i] = edge[i] === 2 ? 1 : 0;

    // Dilate slightly
    var dil = new Uint8Array(w * h);
    for (y = 1; y < h - 1; y++) {
      for (x = 1; x < w - 1; x++) {
        if (edge[y * w + x] || edge[y * w + x - 1] || edge[y * w + x + 1] ||
            edge[(y - 1) * w + x] || edge[(y + 1) * w + x]) dil[y * w + x] = 1;
      }
    }

    // Collect edge points, subsample
    var pts = [];
    for (y = 1; y < h - 1; y += 1) {
      for (x = 1; x < w - 1; x += 1) {
        if (dil[y * w + x]) pts.push({ x: x, y: y });
      }
    }
    var fallback = defaultQuad(srcW, srcH, 0.08);
    if (pts.length < 20) return { corners: fallback, method: "fallback-few-edges" };

    // If too many points, thin them
    if (pts.length > 4000) {
      var step = Math.ceil(pts.length / 4000);
      pts = pts.filter(function (_, idx) { return idx % step === 0; });
    }
    var hull = convexHull(pts);
    if (hull.length < 4) return { corners: fallback, method: "fallback-hull" };
    var quad = quadFromHull(hull);
    if (quad.length !== 4) return { corners: fallback, method: "fallback-quad" };
    var area = polygonArea(quad);
    var imgArea = w * h;
    if (area < imgArea * 0.08 || area > imgArea * 0.98) {
      return { corners: fallback, method: "fallback-area" };
    }
    var ordered = orderQuad(quad);
    var inv = 1 / scale;
    var corners = ordered.map(function (p) {
      return {
        x: Math.max(0, Math.min(srcW, p.x * inv)),
        y: Math.max(0, Math.min(srcH, p.y * inv))
      };
    });
    return { corners: orderQuad(corners), method: "auto", areaRatio: area / imgArea };
  }

  function solveLinear(A, b) {
    // Gaussian elimination with partial pivoting. A is n x n row-major array, b length n.
    var n = b.length;
    var M = [];
    var i, j, k, swap, f, max, maxI, tmp;
    for (i = 0; i < n; i++) {
      M[i] = A[i].slice();
      M[i][n] = b[i];
    }
    for (i = 0; i < n; i++) {
      max = Math.abs(M[i][i]); maxI = i;
      for (k = i + 1; k < n; k++) {
        if (Math.abs(M[k][i]) > max) { max = Math.abs(M[k][i]); maxI = k; }
      }
      if (max < 1e-12) return null;
      if (maxI !== i) { tmp = M[i]; M[i] = M[maxI]; M[maxI] = tmp; }
      for (k = i + 1; k < n; k++) {
        f = M[k][i] / M[i][i];
        for (j = i; j <= n; j++) M[k][j] -= f * M[i][j];
      }
    }
    var x = new Array(n);
    for (i = n - 1; i >= 0; i--) {
      var s = M[i][n];
      for (j = i + 1; j < n; j++) s -= M[i][j] * x[j];
      x[i] = s / M[i][i];
    }
    return x;
  }

  function findHomography(src, dst) {
    var A = [], b = [], i;
    for (i = 0; i < 4; i++) {
      var x = src[i].x, y = src[i].y, u = dst[i].x, v = dst[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
      b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
      b.push(v);
    }
    var h = solveLinear(A, b);
    if (!h) return null;
    h.push(1);
    return h;
  }

  function applyHomography(h, x, y) {
    var w = h[6] * x + h[7] * y + h[8];
    if (Math.abs(w) < 1e-10) return { x: x, y: y };
    return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
  }

  function sampleBilinear(data, w, h, x, y) {
    if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) {
      var cx = Math.max(0, Math.min(w - 1, Math.round(x)));
      var cy = Math.max(0, Math.min(h - 1, Math.round(y)));
      var i = (cy * w + cx) * 4;
      return [data[i], data[i + 1], data[i + 2], data[i + 3]];
    }
    var x0 = Math.floor(x), y0 = Math.floor(y);
    var fx = x - x0, fy = y - y0;
    var i00 = (y0 * w + x0) * 4;
    var i10 = i00 + 4;
    var i01 = ((y0 + 1) * w + x0) * 4;
    var i11 = i01 + 4;
    var out = [0, 0, 0, 255];
    for (var c = 0; c < 3; c++) {
      var v = data[i00 + c] * (1 - fx) * (1 - fy) + data[i10 + c] * fx * (1 - fy) +
              data[i01 + c] * (1 - fx) * fy + data[i11 + c] * fx * fy;
      out[c] = v;
    }
    return out;
  }

  function warpQuad(imageData, corners, opts) {
    opts = opts || {};
    var tl = corners[0], tr = corners[1], br = corners[2], bl = corners[3];
    var destW = Math.max(dist(tl, tr), dist(bl, br));
    var destH = Math.max(dist(tl, bl), dist(tr, br));
    destW = Math.max(32, Math.round(destW));
    destH = Math.max(32, Math.round(destH));
    var longE = Math.max(destW, destH);
    if (longE > MAX_EDGE) {
      var s = MAX_EDGE / longE;
      destW = Math.max(32, Math.round(destW * s));
      destH = Math.max(32, Math.round(destH * s));
    }
    var dest = [
      { x: 0, y: 0 },
      { x: destW - 1, y: 0 },
      { x: destW - 1, y: destH - 1 },
      { x: 0, y: destH - 1 }
    ];
    // Inverse: dest -> source
    var h = findHomography(dest, corners);
    if (!h) throw new Error("Could not compute the perspective transform.");
    var out = document.createElement("canvas");
    out.width = destW; out.height = destH;
    var ctx = out.getContext("2d");
    var dstData = ctx.createImageData(destW, destH);
    var src = imageData.data, sw = imageData.width, sh = imageData.height;
    var x, y, p, col, idx;
    for (y = 0; y < destH; y++) {
      for (x = 0; x < destW; x++) {
        p = applyHomography(h, x, y);
        col = sampleBilinear(src, sw, sh, p.x, p.y);
        idx = (y * destW + x) * 4;
        dstData.data[idx] = col[0];
        dstData.data[idx + 1] = col[1];
        dstData.data[idx + 2] = col[2];
        dstData.data[idx + 3] = 255;
      }
    }
    if (opts.enhance) enhanceImageData(dstData);
    ctx.putImageData(dstData, 0, 0);
    return { canvas: out, width: destW, height: destH };
  }

  function enhanceImageData(img) {
    var d = img.data, n = d.length, i;
    var hist = new Uint32Array(256);
    for (i = 0; i < n; i += 4) {
      var y = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      hist[y]++;
    }
    var total = n / 4, acc = 0, low = 0, high = 255, p2 = total * 0.02, p98 = total * 0.98;
    for (i = 0; i < 256; i++) { acc += hist[i]; if (acc >= p2) { low = i; break; } }
    acc = 0;
    for (i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= total * 0.02) { high = i; break; } }
    if (high <= low) { low = 0; high = 255; }
    var scale = 255 / (high - low);
    for (i = 0; i < n; i += 4) {
      var r = (d[i] - low) * scale;
      var g = (d[i + 1] - low) * scale;
      var b = (d[i + 2] - low) * scale;
      r = r < 0 ? 0 : r > 255 ? 255 : r;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      b = b < 0 ? 0 : b > 255 ? 255 : b;
      // Whiten paper: lift near-whites
      var lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 190) {
        var t = (lum - 190) / 65;
        if (t > 1) t = 1;
        r = r + (255 - r) * t;
        g = g + (255 - g) * t;
        b = b + (255 - b) * t;
      }
      d[i] = r; d[i + 1] = g; d[i + 2] = b;
    }
  }

  function imageDataFromBlob(blob) {
    return decodeImage(blob).then(function (decoded) {
      var canvas = document.createElement("canvas");
      canvas.width = decoded.width;
      canvas.height = decoded.height;
      var ctx = canvas.getContext("2d");
      if (decoded.usedBitmapOrientation) ctx.drawImage(decoded.source, 0, 0);
      else drawOriented(ctx, decoded.source, decoded.source.width || decoded.source.naturalWidth, decoded.source.height || decoded.source.naturalHeight, decoded.orientation, false);
      closeSource(decoded.source);
      return { canvas: canvas, imageData: ctx.getImageData(0, 0, canvas.width, canvas.height) };
    });
  }

  function detectQuadFromBlob(blob) {
    return imageDataFromBlob(blob).then(function (res) {
      var det = detectQuad(res.imageData);
      return { corners: det.corners, method: det.method, width: res.imageData.width, height: res.imageData.height };
    });
  }

  function warpBlob(blob, corners, enhance) {
    return imageDataFromBlob(blob).then(function (res) {
      var warped = warpQuad(res.imageData, corners, { enhance: !!enhance });
      return blobFromCanvas(warped.canvas, "image/jpeg", JPEG_QUALITY).then(function (out) {
        return { blob: out, width: warped.width, height: warped.height, canvas: warped.canvas };
      });
    });
  }

  /* ---------- strokes ---------- */

  function replayStrokes(ctx, strokes) {
    if (!strokes || !strokes.length) return;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    strokes.forEach(function (stroke) {
      var pts = stroke.points || [];
      if (!pts.length) return;
      ctx.save();
      if (stroke.tool === "eraser") {
        ctx.globalCompositeOperation = "destination-out";
        ctx.strokeStyle = "rgba(0,0,0,1)";
      } else {
        ctx.globalCompositeOperation = "source-over";
        ctx.strokeStyle = stroke.color || "#111";
      }
      if (pts.length === 1) {
        var p = pts[0];
        var r = (stroke.width || 4) * (p.p || 0.7) * 0.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.5, r), 0, Math.PI * 2);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
        ctx.restore();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      var i;
      for (i = 1; i < pts.length - 1; i++) {
        var midX = (pts[i].x + pts[i + 1].x) / 2;
        var midY = (pts[i].y + pts[i + 1].y) / 2;
        ctx.lineWidth = (stroke.width || 4) * (pts[i].p || 0.7);
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
      }
      var last = pts[pts.length - 1];
      ctx.lineWidth = (stroke.width || 4) * (last.p || 0.7);
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
      ctx.restore();
    });
  }

  function flattenToCanvas(rec) {
    var blob = rec.workingBlob || rec.originalBlob;
    var w = rec.width, h = rec.height;
    function paint(source, already, orientation, sw, sh) {
      var canvas = document.createElement("canvas");
      canvas.width = w || source.width || source.naturalWidth;
      canvas.height = h || source.height || source.naturalHeight;
      var ctx = canvas.getContext("2d");
      if (rec.kind === "sketch") {
        ctx.fillStyle = "#fffdf8";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      if (source && rec.kind !== "sketch") {
        if (already) ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
        else drawOriented(ctx, source, sw, sh, orientation, false);
      } else if (source && rec.kind === "sketch") {
        // sketches are already white + optional ink snapshot
        if (rec.workingBlob) ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      }
      replayStrokes(ctx, rec.strokes);
      closeSource(source);
      return canvas;
    }
    if (rec.kind === "sketch" && !blob) {
      var c = document.createElement("canvas");
      c.width = w || 1600;
      c.height = h || 1100;
      var ctx = c.getContext("2d");
      ctx.fillStyle = "#fffdf8";
      ctx.fillRect(0, 0, c.width, c.height);
      replayStrokes(ctx, rec.strokes);
      return Promise.resolve(c);
    }
    if (!blob) return Promise.resolve(paint(null, true, 1, w, h));
    return decodeImage(blob).then(function (decoded) {
      return paint(decoded.source, decoded.usedBitmapOrientation, decoded.orientation,
        decoded.source.width || decoded.source.naturalWidth,
        decoded.source.height || decoded.source.naturalHeight);
    });
  }

  function canvasToJpegDataUrl(canvas, quality) {
    return canvas.toDataURL("image/jpeg", quality == null ? 0.88 : quality);
  }

  function newId(prefix) {
    return (prefix || "med") + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  }

  function strokeWidthFor(imageWidth, index) {
    var base = Math.max(2.5, imageWidth / 700);
    var m = [0.7, 1.4, 2.6];
    return base * (m[index] || m[1]);
  }

  global.MomoMedia = {
    init: init,
    MAX_EDGE: MAX_EDGE,
    JPEG_QUALITY: JPEG_QUALITY,
    ingestFile: ingestFile,
    decodeImage: decodeImage,
    makeThumb: makeThumb,
    detectQuad: detectQuad,
    detectQuadFromBlob: detectQuadFromBlob,
    warpQuad: warpQuad,
    warpBlob: warpBlob,
    enhanceImageData: enhanceImageData,
    imageDataFromBlob: imageDataFromBlob,
    orderQuad: orderQuad,
    defaultQuad: defaultQuad,
    replayStrokes: replayStrokes,
    flattenToCanvas: flattenToCanvas,
    canvasToJpegDataUrl: canvasToJpegDataUrl,
    blobFromCanvas: blobFromCanvas,
    idbGet: idbGet,
    idbPut: idbPut,
    idbDelete: idbDelete,
    idbListByBrief: idbListByBrief,
    idbClearBrief: idbClearBrief,
    newId: newId,
    strokeWidthFor: strokeWidthFor,
    dist: dist
  };
})(window);
