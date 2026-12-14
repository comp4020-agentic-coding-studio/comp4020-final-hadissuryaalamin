// Photo preparation for Stocktake uploads (task T21). Count and evidence
// photos keep 1,600 px on the longest edge; item photos keep 640 px.

(function () {
  const MAX_EDGE = { count: 1600, evidence: 1600, item: 640 };

  function maxEdgeFor(kind) {
    return MAX_EDGE[kind] || 1600;
  }

  function targetSize(width, height, maxEdge) {
    const longest = Math.max(width, height);
    if (!longest || longest <= maxEdge) return { width, height };
    const scale = maxEdge / longest;
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    };
  }

  async function toJpeg(file, kind) {
    const bitmap = await createImageBitmap(file);
    const size = targetSize(bitmap.width, bitmap.height, maxEdgeFor(kind));
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0, size.width, size.height);
    if (bitmap.close) bitmap.close();
    return await new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("Could not convert the photo."))),
        "image/jpeg",
        0.85,
      );
    });
  }

  window.StocktakeImages = { maxEdgeFor, targetSize, toJpeg };
})();
