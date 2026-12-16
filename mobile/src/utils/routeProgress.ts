// Geometry for following a journey along a decoded route polyline: where the
// user is on the route, how much is left, and whether they have left it.

export type Coord = { latitude: number; longitude: number };

const R = 6371000; // Earth radius, metres
const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

export function distanceMeters(a: Coord, b: Coord): number {
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Compass bearing from a to b, 0–360°.
export function bearing(a: Coord, b: Coord): number {
  const y = Math.sin(toRad(b.longitude - a.longitude)) * Math.cos(toRad(b.latitude));
  const x =
    Math.cos(toRad(a.latitude)) * Math.sin(toRad(b.latitude)) -
    Math.sin(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.cos(toRad(b.longitude - a.longitude));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export interface RouteGeometry {
  points: Coord[];
  cumulative: number[]; // metres from the start to each point
  total: number;
}

export function buildGeometry(points: Coord[]): RouteGeometry {
  const cumulative = [0];
  for (let i = 1; i < points.length; i++) {
    cumulative.push(cumulative[i - 1] + distanceMeters(points[i - 1], points[i]));
  }
  return { points, cumulative, total: cumulative[cumulative.length - 1] || 0 };
}

export interface Progress {
  offRouteMeters: number; // distance from the user to the nearest point on the route
  travelled: number; // metres along the route
  remaining: number; // metres left along the route
  index: number; // segment the user is on
  snapped: Coord; // nearest point on the route
}

// Projects pos onto the route. Uses a flat-earth approximation around pos,
// which is accurate to well under a metre at street scale.
export function progressOnRoute(g: RouteGeometry, pos: Coord): Progress | null {
  const pts = g.points;
  if (pts.length < 2) return null;
  const cosLat = Math.cos(toRad(pos.latitude));
  const toXY = (c: Coord) => [
    toRad(c.longitude - pos.longitude) * cosLat * R,
    toRad(c.latitude - pos.latitude) * R,
  ];

  let best: Progress | null = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = toXY(pts[i]);
    const [bx, by] = toXY(pts[i + 1]);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx;
    const py = ay + t * dy;
    const d = Math.sqrt(px * px + py * py);
    if (!best || d < best.offRouteMeters) {
      const segLen = g.cumulative[i + 1] - g.cumulative[i];
      const travelled = g.cumulative[i] + t * segLen;
      best = {
        offRouteMeters: d,
        travelled,
        remaining: Math.max(0, g.total - travelled),
        index: i,
        snapped: {
          latitude: pts[i].latitude + t * (pts[i + 1].latitude - pts[i].latitude),
          longitude: pts[i].longitude + t * (pts[i + 1].longitude - pts[i].longitude),
        },
      };
    }
  }
  return best;
}
