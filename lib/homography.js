'use strict';

/**
 * Pure-JS 3x3 perspective homography & fallback FOV projection.
 * Used both server-side (Node) and browser-side (window.EseeHomography)
 * to map camera image ground points (bottom-center of bbox) onto the overhead property map.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof root !== 'undefined') {
    root.EseeHomography = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  function solveLinearSystem(A, b) {
    const n = A.length;
    const M = A.map((row, i) => row.slice().concat([b[i]]));

    for (let col = 0; col < n; col++) {
      let pivotRow = col;
      let maxVal = Math.abs(M[col][col]);
      for (let r = col + 1; r < n; r++) {
        const v = Math.abs(M[r][col]);
        if (v > maxVal) {
          maxVal = v;
          pivotRow = r;
        }
      }
      if (maxVal < 1e-12) return null;
      if (pivotRow !== col) {
        const tmp = M[col];
        M[col] = M[pivotRow];
        M[pivotRow] = tmp;
      }
      const pivot = M[col][col];
      for (let c = col; c <= n; c++) M[col][c] /= pivot;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const factor = M[r][col];
        for (let c = col; c <= n; c++) {
          M[r][c] -= factor * M[col][c];
        }
      }
    }
    return M.map((row) => row[n]);
  }

  /**
   * Computes a 3x3 homography matrix H (row-major length-9 array)
   * mapping 4 normalized source points [{x,y}] (camera frame 0..1)
   * to 4 normalized destination points [{x,y}] (overhead map 0..1).
   */
  function computeHomography(srcPts, dstPts) {
    if (!Array.isArray(srcPts) || !Array.isArray(dstPts) || srcPts.length !== 4 || dstPts.length !== 4) {
      return null;
    }
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const sx = Number(srcPts[i].x);
      const sy = Number(srcPts[i].y);
      const dx = Number(dstPts[i].x);
      const dy = Number(dstPts[i].y);
      if (![sx, sy, dx, dy].every(Number.isFinite)) return null;
      A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
      b.push(dx);
      A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
      b.push(dy);
    }
    const h = solveLinearSystem(A, b);
    if (!h || h.some((v) => !Number.isFinite(v))) return null;
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  function applyHomography(H, pt) {
    if (!Array.isArray(H) || H.length !== 9) return null;
    const x = Number(pt.x);
    const y = Number(pt.y);
    const w = H[6] * x + H[7] * y + H[8];
    if (!Number.isFinite(w) || Math.abs(w) < 1e-9) return null;
    const mx = (H[0] * x + H[1] * y + H[2]) / w;
    const my = (H[3] * x + H[4] * y + H[5]) / w;
    if (!Number.isFinite(mx) || !Number.isFinite(my)) return null;
    return {
      x: Math.max(0.01, Math.min(0.99, mx)),
      y: Math.max(0.01, Math.min(0.99, my))
    };
  }

  /**
   * Extracts the ground contact point (bottom-center) from a normalized bbox {x,y,w,h}.
   */
  function groundPointFromBbox(bbox) {
    if (!bbox || typeof bbox !== 'object') return { x: 0.5, y: 0.65 };
    const x = Number(bbox.x);
    const y = Number(bbox.y);
    const w = Number(bbox.w);
    const h = Number(bbox.h);
    if (![x, y, w, h].every(Number.isFinite)) return { x: 0.5, y: 0.65 };
    return {
      x: Math.max(0, Math.min(1, x + w / 2)),
      y: Math.max(0, Math.min(1, y + h))
    };
  }

  /**
   * Projects a camera frame point (normalized 0..1) onto the overhead map (normalized 0..1).
   * Uses the camera's 4-point homography matrix when calibrated, otherwise falls back
   * to an approximate polar projection inside the camera's LoS cone.
   */
  function projectCameraPoint(camPlacement, framePt) {
    if (!camPlacement) return null;
    const pt = framePt || { x: 0.5, y: 0.65 };

    const H = camPlacement.calibration?.matrix
      || (camPlacement.calibration?.srcPoints?.length === 4 && camPlacement.calibration?.dstPoints?.length === 4
        ? computeHomography(camPlacement.calibration.srcPoints, camPlacement.calibration.dstPoints)
        : null);

    if (H) {
      const projected = applyHomography(H, pt);
      if (projected) {
        return { x: projected.x, y: projected.y, calibrated: true };
      }
    }

    // Approximate fallback inside the camera's LoS cone:
    // horizontal frame X -> angle offset within FOV;
    // vertical frame Y (near bottom = closer, near top = farther) -> distance fraction.
    const cx = Number(camPlacement.x);
    const cy = Number(camPlacement.y);
    const headingRad = ((Number(camPlacement.headingDeg) || 0) * Math.PI) / 180;
    const halfFovRad = (((Number(camPlacement.fovDeg) || 70) / 2) * Math.PI) / 180;
    const range = Math.max(0.08, Math.min(0.85, Number(camPlacement.rangePct) || 0.32));

    const angleOffset = (Math.max(0, Math.min(1, pt.x)) - 0.5) * 2 * halfFovRad;
    const depthFrac = Math.max(0.18, Math.min(0.95, 1.05 - Math.max(0, Math.min(1, pt.y)) * 0.85));
    const angle = headingRad + angleOffset;
    const dist = range * depthFrac;

    return {
      x: Math.max(0.02, Math.min(0.98, cx + Math.cos(angle) * dist)),
      y: Math.max(0.02, Math.min(0.98, cy + Math.sin(angle) * dist)),
      calibrated: false
    };
  }

  return {
    computeHomography,
    applyHomography,
    groundPointFromBbox,
    projectCameraPoint
  };
});
