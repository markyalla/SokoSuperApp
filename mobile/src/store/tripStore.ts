import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LatLng, TrafficRoute, TravelMode } from '../types/geo';

// SokoTraffic state shared by the planner (/traffic) and the full-screen map
// (/traffic/map), plus the signed-in account's trip history.
//
// History is kept on this phone only (AsyncStorage, one list per account) —
// it is never sent to the server. A trip is saved when routes are found for
// it, marked in_progress when a journey starts, and completed on arrival or
// when the user ends it.

export type Endpoint = LatLng & { label: string; fromGps?: boolean };
export type TripStatus = 'planned' | 'in_progress' | 'completed';

export interface TripRecord {
  id: string;
  origin: Endpoint;
  destination: Endpoint;
  mode: TravelMode;
  status: TripStatus;
  createdAt: number;
  updatedAt: number;
  distanceMeters?: number;
  durationSeconds?: number;
}

const MAX_HISTORY = 30;
const historyKey = (uid: string) => `traffic:history:${uid}`;

// Same trip = same places (to ~100 m) and the same travel mode.
const round = (n: number) => n.toFixed(3);
const tripKey = (o: LatLng, d: LatLng, m: TravelMode) =>
  `${round(o.lat)},${round(o.lng)}>${round(d.lat)},${round(d.lng)}:${m}`;

const samePlace = (a: LatLng, b: LatLng) => round(a.lat) === round(b.lat) && round(a.lng) === round(b.lng);

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

interface TripState {
  // ----- current plan (in memory, survives leaving the screens) -----
  origin: Endpoint | null;
  destination: Endpoint | null;
  mode: TravelMode;
  routes: TrafficRoute[];
  selectedId: string | null;
  computedAt: string;
  tripId: string | null; // history entry for the current plan
  planVersion: number; // bumped whenever the trip (places/mode) changes
  setOrigin: (e: Endpoint | null) => void;
  setDestination: (e: Endpoint | null) => void;
  setMode: (m: TravelMode) => void;
  setRoutes: (routes: TrafficRoute[], computedAt: string, selectedId: string | null) => void;
  setSelectedId: (id: string | null) => void;

  // ----- history (persisted per account) -----
  userId: string | null;
  history: TripRecord[];
  loadHistory: (uid: string | null) => Promise<void>;
  // Save (or refresh) the current plan in history; returns its id.
  recordTrip: (summary?: { distanceMeters?: number; durationSeconds?: number }) => string | null;
  setTripStatus: (id: string, status: TripStatus) => void;
  removeTrip: (id: string) => void;
  clearHistory: () => void;
  // Wipe this account's saved trips from the phone (used on account deletion).
  forgetUser: (uid: string) => Promise<void>;
  // Load a saved trip back into the planner.
  loadTrip: (trip: TripRecord, originOverride?: Endpoint | null) => void;
}

export const useTripStore = create<TripState>((set, get) => {
  const persist = (history: TripRecord[]) => {
    const uid = get().userId;
    if (!uid) return;
    AsyncStorage.setItem(historyKey(uid), JSON.stringify(history)).catch(() => {});
  };

  const putHistory = (history: TripRecord[]) => {
    const sorted = [...history].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_HISTORY);
    set({ history: sorted });
    persist(sorted);
  };

  return {
    origin: null,
    destination: null,
    mode: 'DRIVE',
    routes: [],
    selectedId: null,
    computedAt: '',
    tripId: null,
    planVersion: 0,
    setOrigin: (origin) => set((s) => ({ origin, routes: [], selectedId: null, tripId: null, planVersion: s.planVersion + 1 })),
    setDestination: (destination) =>
      set((s) => ({ destination, routes: [], selectedId: null, tripId: null, planVersion: s.planVersion + 1 })),
    setMode: (mode) => set((s) => ({ mode, routes: [], selectedId: null, tripId: null, planVersion: s.planVersion + 1 })),
    setRoutes: (routes, computedAt, selectedId) => set({ routes, computedAt, selectedId }),
    setSelectedId: (selectedId) => set({ selectedId }),

    userId: null,
    history: [],
    loadHistory: async (uid) => {
      if (get().userId === uid) return;
      // Different account: drop the previous account's plan and history.
      set({
        userId: uid, history: [], origin: null, destination: null, routes: [], selectedId: null, tripId: null,
      });
      if (!uid) return;
      try {
        const raw = await AsyncStorage.getItem(historyKey(uid));
        if (get().userId !== uid) return;
        const parsed = raw ? (JSON.parse(raw) as TripRecord[]) : [];
        set({ history: Array.isArray(parsed) ? parsed : [] });
      } catch {
        set({ history: [] });
      }
    },

    recordTrip: (summary) => {
      const { origin, destination, mode, history, userId, tripId } = get();
      if (!origin || !destination || !userId) return null;
      const key = tripKey(origin, destination, mode);
      const now = Date.now();
      // A trip loaded from history (possibly continued from where the user is
      // now) stays the same entry and keeps its original starting point.
      const continued = history.find(
        (t) => t.id === tripId && t.mode === mode && samePlace(t.destination, destination),
      );
      const existing = continued ?? history.find((t) => tripKey(t.origin, t.destination, t.mode) === key);
      const trip: TripRecord = existing
        ? {
            ...existing,
            origin: continued ? existing.origin : origin,
            destination,
            updatedAt: now,
            // Re-planning a finished trip starts it over.
            status: existing.status === 'completed' ? 'planned' : existing.status,
            ...summary,
          }
        : { id: newId(), origin, destination, mode, status: 'planned', createdAt: now, updatedAt: now, ...summary };
      putHistory([trip, ...history.filter((t) => t.id !== trip.id)]);
      set({ tripId: trip.id });
      return trip.id;
    },

    setTripStatus: (id, status) => {
      const history = get().history;
      if (!history.some((t) => t.id === id)) return;
      // Only one journey runs at a time.
      putHistory(
        history.map((t) => {
          if (t.id === id) return { ...t, status, updatedAt: Date.now() };
          if (status === 'in_progress' && t.status === 'in_progress') return { ...t, status: 'planned' as TripStatus };
          return t;
        }),
      );
    },

    removeTrip: (id) => {
      putHistory(get().history.filter((t) => t.id !== id));
      if (get().tripId === id) set({ tripId: null });
    },

    clearHistory: () => {
      putHistory([]);
      set({ tripId: null });
    },

    forgetUser: async (uid) => {
      await AsyncStorage.removeItem(historyKey(uid)).catch(() => {});
      if (get().userId === uid) {
        set({ userId: null, history: [], origin: null, destination: null, routes: [], selectedId: null, tripId: null });
      }
    },

    loadTrip: (trip, originOverride) =>
      set((s) => ({
        origin: originOverride ?? trip.origin,
        destination: trip.destination,
        mode: trip.mode,
        routes: [],
        selectedId: null,
        tripId: trip.id,
        planVersion: s.planVersion + 1,
      })),
  };
});
