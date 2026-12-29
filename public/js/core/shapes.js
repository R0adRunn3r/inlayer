const SEGMENTS = 96;
const TAU = 2 * Math.PI;
const radians = (degrees) => (degrees * Math.PI) / 180;

/**
 * Outline of a pocket seen from above, centred on the origin and counter-clockwise.
 * `distance(x, y)` is the distance from the edge, negative inside.
 */
export function footprint({ shape, w, d = w, rot = 0, clearance = 0 }) {
  if (shape === 'circle') {
    const radius = w / 2 + clearance;
    // The polygon is drawn around the circle, so the clearance holds along its flat sides too.
    const corner = radius / Math.cos(Math.PI / SEGMENTS);
    return {
      points: Array.from({ length: SEGMENTS }, (_, i) => {
        const angle = (TAU * i) / SEGMENTS;
        return [corner * Math.cos(angle), corner * Math.sin(angle)];
      }),
      distance: (x, y) => Math.hypot(x, y) - radius,
      innerRadius: radius,
      outerRadius: radius,
    };
  }

  const cos = Math.cos(radians(rot));
  const sin = Math.sin(radians(rot));
  const halfWidth = w / 2 + clearance;
  const halfDepth = d / 2 + clearance;
  const corners =
    shape === 'rect'
      ? [
          [-halfWidth, -halfDepth],
          [halfWidth, -halfDepth],
          [halfWidth, halfDepth],
          [-halfWidth, halfDepth],
        ]
      : Array.from({ length: 6 }, (_, i) => {
          const corner = halfWidth / Math.cos(radians(30));
          return [corner * Math.cos(radians(60 * i)), corner * Math.sin(radians(60 * i))];
        });
  const points = corners.map(([x, y]) => [x * cos - y * sin, x * sin + y * cos]);
  return {
    points,
    distance: polygonDistance(points),
    innerRadius: shape === 'rect' ? Math.min(halfWidth, halfDepth) : halfWidth,
    outerRadius: Math.max(...points.map(([x, y]) => Math.hypot(x, y))),
  };
}

function polygonDistance(points) {
  return (x, y) => {
    let nearest = Infinity;
    let sign = 1;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[j];
      const ex = bx - ax;
      const ey = by - ay;
      const px = x - ax;
      const py = y - ay;
      const along = Math.max(0, Math.min(1, (px * ex + py * ey) / (ex * ex + ey * ey)));
      nearest = Math.min(nearest, (px - ex * along) ** 2 + (py - ey * along) ** 2);
      const crossings = [y >= ay, y < by, ex * py > ey * px];
      if (crossings.every(Boolean) || !crossings.some(Boolean)) sign = -sign;
    }
    return sign * Math.sqrt(nearest);
  };
}

/** Distance from the centre to the outline in the given direction. */
function reach(points, cos, sin) {
  let furthest = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[j];
    const ex = points[i][0] - ax;
    const ey = points[i][1] - ay;
    const cross = cos * ey - sin * ex;
    if (Math.abs(cross) < 1e-12) continue;
    const distance = (ax * ey - ay * ex) / cross;
    const along = (ax * sin - ay * cos) / cross;
    if (distance > furthest && along > -1e-6 && along < 1 + 1e-6) furthest = distance;
  }
  return furthest;
}

/**
 * Closed mesh of a prism between two heights, faces outwards.
 * `bore` ({ radius, lo, hi }) adds a coaxial hole reaching below or above the prism.
 */
export function prism(points, lo, hi, bore) {
  const vertices = [];
  const triangles = [];
  const addRing = (ring, z) => {
    for (const [x, y] of ring) vertices.push([x, y, z]);
    return vertices.length - ring.length;
  };
  const addWall = (lower, upper, n) => {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      triangles.push([lower + i, lower + j, upper + j], [lower + i, upper + j, upper + i]);
    }
  };
  const addCap = (ring, n, z, up) => {
    const centre = vertices.push([0, 0, z]) - 1;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      triangles.push(up ? [centre, ring + i, ring + j] : [centre, ring + j, ring + i]);
    }
  };

  const below = bore && bore.lo < lo - 1e-6;
  const above = bore && bore.hi > hi + 1e-6;
  if (!below && !above) {
    const n = points.length;
    const bottom = addRing(points, lo);
    const top = addRing(points, hi);
    addWall(bottom, top, n);
    addCap(bottom, n, lo, false);
    addCap(top, n, hi, true);
    return { vertices, triangles };
  }

  // Outline and hole share the same angles, corners included, so the faces between them join up exactly.
  const cornerAngles = points.map(([x, y]) => (Math.atan2(y, x) + TAU) % TAU);
  const evenAngles = Array.from({ length: SEGMENTS }, (_, i) => (i / SEGMENTS) * TAU);
  const angles = [...new Set([...evenAngles, ...cornerAngles].map((a) => Number(a.toFixed(6))))].sort((a, b) => a - b);
  const n = angles.length;
  const outline = angles.map((angle) => {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const distance = reach(points, cos, sin);
    return [distance * cos, distance * sin];
  });
  const hole = angles.map((angle) => [bore.radius * Math.cos(angle), bore.radius * Math.sin(angle)]);
  const bottom = addRing(outline, lo);
  const top = addRing(outline, hi);
  addWall(bottom, top, n);
  const addCrown = (outer, inner, up) => {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const faces = [
        [outer + i, outer + j, inner + j],
        [outer + i, inner + j, inner + i],
      ];
      triangles.push(...(up ? faces : faces.map(([a, b, c]) => [a, c, b])));
    }
  };
  if (below) {
    const edge = addRing(hole, lo);
    const end = addRing(hole, bore.lo);
    addCrown(bottom, edge, false);
    addWall(end, edge, n);
    addCap(end, n, bore.lo, false);
  } else {
    addCap(bottom, n, lo, false);
  }
  if (above) {
    const edge = addRing(hole, hi);
    const end = addRing(hole, bore.hi);
    addCrown(top, edge, true);
    addWall(edge, end, n);
    addCap(end, n, bore.hi, true);
  } else {
    addCap(top, n, hi, true);
  }
  return { vertices, triangles };
}
