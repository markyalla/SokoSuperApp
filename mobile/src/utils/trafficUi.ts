import type { LatLng, TrafficRoute, TravelMode } from '../types/geo';

// Shared by the SokoTraffic planner and the full-screen map.

export const MODES: { key: TravelMode; label: string; icon: string; gmaps: string }[] = [
  { key: 'DRIVE', label: 'Car', icon: 'car-outline', gmaps: 'driving' },
  { key: 'TWO_WHEELER', label: 'Motorbike', icon: 'bicycle-outline', gmaps: 'two-wheeler' },
  { key: 'WALK', label: 'Walk', icon: 'walk-outline', gmaps: 'walking' },
];

export const modeIcon = (m: TravelMode) => MODES.find((x) => x.key === m)?.icon || 'car-outline';

export const TRAFFIC_COLORS: Record<string, string> = {
  NORMAL: '#2563eb',
  SLOW: '#f59e0b',
  TRAFFIC_JAM: '#dc2626',
};
export const ALT_COLOR = '#9ca3af';

export function trafficLabel(r: TrafficRoute): { text: string; color: string } | null {
  // Only label traffic when the provider actually returned traffic data.
  if (!r.traffic_segments?.length) return null;
  const jam = r.traffic_segments.some((s) => s.speed === 'TRAFFIC_JAM');
  const slow = r.traffic_segments.some((s) => s.speed === 'SLOW');
  if (jam) return { text: 'Heavy traffic', color: TRAFFIC_COLORS.TRAFFIC_JAM };
  if (slow) return { text: 'Some slow traffic', color: TRAFFIC_COLORS.SLOW };
  return { text: 'Traffic is normal', color: '#16a34a' };
}

export function googleMapsUrl(origin: LatLng, destination: LatLng, mode: TravelMode) {
  const travelmode = MODES.find((m) => m.key === mode)?.gmaps || 'driving';
  return (
    `https://www.google.com/maps/dir/?api=1` +
    `&origin=${origin.lat},${origin.lng}` +
    `&destination=${destination.lat},${destination.lng}` +
    `&travelmode=${travelmode}&dir_action=navigate`
  );
}

type Coord = { latitude: number; longitude: number };

// Splits a route into coloured pieces: blue base plus slow/jam stretches.
// `fromIndex` hides the part of the route already driven.
export function trafficLines(r: TrafficRoute, pts: Coord[], fromIndex = 0) {
  const lines: { key: string; coords: Coord[]; color: string; z: number }[] = [];
  const base = pts.slice(fromIndex);
  if (base.length < 2) return lines;
  lines.push({ key: `${r.id}_base`, coords: base, color: TRAFFIC_COLORS.NORMAL, z: 2 });
  (r.traffic_segments || [])
    .filter((s) => (s.speed === 'SLOW' || s.speed === 'TRAFFIC_JAM') && s.end_index > fromIndex)
    .forEach((s, i) => {
      const seg = pts.slice(Math.max(s.start_index, fromIndex), s.end_index + 1);
      if (seg.length >= 2) lines.push({ key: `${r.id}_seg_${i}`, coords: seg, color: TRAFFIC_COLORS[s.speed], z: 3 });
    });
  return lines;
}
