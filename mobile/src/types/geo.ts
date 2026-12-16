// Contracts for the Soko API weather + SokoTraffic endpoints
// (sokoApp/internal/weather and sokoApp/internal/traffic).

export interface WeatherHour {
  time: string;
  temp_c: number;
  condition: string;
  condition_type: string;
  icon_url?: string;
  precip_chance: number;
  thunder_chance?: number;
  visibility_km?: number;
  gust_kph?: number;
  phenomena?: WeatherPhenomenonType[];
}

export type WeatherPhenomenonType = 'THUNDERSTORM' | 'SQUALL' | 'RAIN' | 'FOG' | 'MIST' | 'HAZE';

// One warning: what, when it starts (now = already happening), and for
// rain/thunder the highest chance in the forecast window.
export interface WeatherPhenomenon {
  type: WeatherPhenomenonType;
  label: string;
  time: string;
  now: boolean;
  chance?: number;
}

// When rain is most likely to start. Google forecasts by the hour, so `time`
// is the start of an hour.
export interface RainOutlook {
  time: string;
  chance: number;
  within_hour: boolean;
  now: boolean;
}

export interface WeatherReport {
  time: string;
  time_zone?: string;
  is_daytime: boolean;
  temp_c: number;
  feels_like_c: number;
  condition: string;
  condition_type: string;
  icon_url?: string;
  humidity_pct: number;
  precip_chance: number;
  precip_type?: string;
  wind_kph: number;
  uv_index: number;
  thunder_chance?: number;
  visibility_km?: number;
  gust_kph?: number;
  hourly: WeatherHour[];
  // Optional so an older API (before phenomena were added) still renders.
  phenomena?: WeatherPhenomenon[];
  rain?: RainOutlook | null;
  source: string;
}

export interface LatLng {
  lat: number;
  lng: number;
}

export type TravelMode = 'DRIVE' | 'TWO_WHEELER' | 'WALK';

export interface RouteStep {
  instruction: string;
  maneuver?: string;
  distance_meters: number;
  duration_seconds: number;
}

export interface TrafficSegment {
  start_index: number;
  end_index: number;
  speed: 'NORMAL' | 'SLOW' | 'TRAFFIC_JAM' | string;
}

export interface TrafficRoute {
  id: string;
  description?: string;
  distance_meters: number;
  duration_seconds: number;
  static_duration_seconds: number;
  delay_seconds: number;
  polyline: string;
  traffic_segments: TrafficSegment[];
  steps: RouteStep[];
  is_fastest: boolean;
  is_shortest: boolean;
  is_default: boolean;
}

export interface RoutesResponse {
  travel_mode: TravelMode;
  routes: TrafficRoute[];
  source: string;
  computed_at: string;
}

export interface PlaceSuggestion {
  place_id: string;
  main_text: string;
  secondary_text: string;
}

export interface Place {
  place_id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
}
