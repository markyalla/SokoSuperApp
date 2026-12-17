import { create } from 'zustand';
import * as Location from 'expo-location';
import { weatherApi } from '../api/geo';
import type { WeatherReport } from '../types/geo';

// Weather for the home-screen card and its details popup. Nothing runs in the
// background: the phone reads its location only when the card loads or the
// user taps refresh, and the server rounds it to ~1 km. The server keeps each
// area's forecast for the rest of the clock hour, so repeat taps are cheap.

// 'ask'/'blocked' = no location permission yet / permanently denied.
// 'off' = the server has weather switched off or no coverage here.
export type WeatherStatus = 'idle' | 'ask' | 'blocked' | 'loading' | 'ready' | 'error' | 'off';

// Re-fetch when the card is shown again after this long.
export const WEATHER_STALE_MS = 10 * 60 * 1000;

async function getCoords(): Promise<{ latitude: number; longitude: number } | null> {
  try {
    const pos = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 12000)),
    ]);
    if (pos) return pos.coords;
  } catch {}
  try {
    const last = await Location.getLastKnownPositionAsync();
    return last?.coords ?? null;
  } catch {
    return null;
  }
}

async function placeLabel(lat: number, lng: number): Promise<string> {
  try {
    const [p] = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lng });
    if (!p) return '';
    return [p.district || p.city || p.subregion, p.region].filter(Boolean).join(', ');
  } catch {
    return '';
  }
}

interface WeatherState {
  userId: string | null;
  status: WeatherStatus;
  refreshing: boolean; // loading while an older report is still on screen
  report: WeatherReport | null;
  place: string;
  errorText: string;
  fetchedAt: number;
  detailsOpen: boolean;
  // Load the weather. Never shows the system permission prompt; use allow().
  load: (token: string | undefined, uid: string | undefined, opts?: { force?: boolean }) => Promise<void>;
  // Ask for location (system prompt), then load.
  allow: (token: string | undefined, uid: string | undefined) => Promise<void>;
  openDetails: () => void;
  closeDetails: () => void;
}

const empty = { status: 'idle' as WeatherStatus, refreshing: false, report: null, place: '', errorText: '', fetchedAt: 0 };

export const useWeatherStore = create<WeatherState>((set, get) => ({
  userId: null,
  ...empty,
  detailsOpen: false,

  load: async (token, uid, opts) => {
    if (!token || !uid) return;
    // New account on this phone: forget the previous one's weather.
    if (get().userId !== uid) set({ userId: uid, ...empty, detailsOpen: false });

    const s = get();
    if (s.status === 'loading' || s.refreshing) return;
    if (!opts?.force && s.status === 'ready' && Date.now() - s.fetchedAt < WEATHER_STALE_MS) return;

    const perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted') {
      set({ status: perm.canAskAgain ? 'ask' : 'blocked' });
      return;
    }

    if (get().report) set({ refreshing: true });
    else set({ status: 'loading' });

    const coords = await getCoords();
    if (get().userId !== uid) return;
    if (!coords) {
      set({
        refreshing: false,
        ...(get().report
          ? {}
          : { status: 'error', errorText: "We couldn't find your location. Check that location is on and try again." }),
      });
      return;
    }
    try {
      const [data, label] = await Promise.all([
        weatherApi.current(token, coords.latitude, coords.longitude),
        placeLabel(coords.latitude, coords.longitude),
      ]);
      if (get().userId !== uid) return; // signed out / switched account meanwhile
      set({ status: 'ready', refreshing: false, report: data, place: label, errorText: '', fetchedAt: Date.now() });
    } catch (e: any) {
      if (get().userId !== uid) return;
      const code = e?.response?.data?.code;
      const msg = e?.response?.data?.error || "We couldn't load the weather. Please try again.";
      if (code === 'not_configured' || code === 'no_coverage') {
        set({ status: 'off', refreshing: false, report: null, errorText: msg });
      } else if (get().report) {
        set({ refreshing: false }); // keep showing the last good report
      } else {
        set({ status: 'error', refreshing: false, errorText: msg });
      }
    }
  },

  allow: async (token, uid) => {
    const res = await Location.requestForegroundPermissionsAsync();
    if (res.status === 'granted') await get().load(token, uid, { force: true });
    else set({ status: res.canAskAgain ? 'ask' : 'blocked' });
  },

  openDetails: () => set({ detailsOpen: true }),
  closeDetails: () => set({ detailsOpen: false }),
}));
