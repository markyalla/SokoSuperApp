import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, StatusBar, StyleSheet, TouchableOpacity, View } from 'react-native';
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from 'react-native-maps';
import * as Location from 'expo-location';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../../../src/components/Text';
import { useAuthStore } from '../../../src/store/authStore';
import { useTripStore } from '../../../src/store/tripStore';
import { trafficApi } from '../../../src/api/geo';
import { googleRouteMapAvailable } from '../../../src/config/maps';
import { decodePolyline, formatDistance, formatDuration } from '../../../src/utils/polyline';
import { ALT_COLOR, googleMapsUrl, trafficLabel, trafficLines } from '../../../src/utils/trafficUi';
import { bearing, buildGeometry, Coord, distanceMeters, progressOnRoute } from '../../../src/utils/routeProgress';

// Full-screen SokoTraffic map. Before a journey it shows the chosen route and
// its alternatives; once the user starts, it follows their GPS live: the
// pointer moves and turns with them, the part already driven is greyed out,
// and the remaining time/distance update as they go.
//
// Tracking runs only while this screen is open (foreground GPS). Leaving the
// screen pauses the journey; it stays "In progress" in the trip history so it
// can be continued from the planner.

const OFF_ROUTE_METERS = 120;
const OFF_ROUTE_FIXES = 3; // consecutive fixes before we say "off route"
const ARRIVED_METERS = 60;
const KEEP_AWAKE_TAG = 'sokotraffic-journey';

type Pos = Coord & { heading: number; speed: number | null };

export default function TrafficMapScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { autostart } = useLocalSearchParams<{ autostart?: string }>();
  const { tokens } = useAuthStore() as any;
  const token: string = tokens?.access;

  const origin = useTripStore((s) => s.origin);
  const destination = useTripStore((s) => s.destination);
  const mode = useTripStore((s) => s.mode);
  const routes = useTripStore((s) => s.routes);
  const selectedId = useTripStore((s) => s.selectedId);
  const tripId = useTripStore((s) => s.tripId);
  const setRoutes = useTripStore((s) => s.setRoutes);
  const setSelectedId = useTripStore((s) => s.setSelectedId);
  const recordTrip = useTripStore((s) => s.recordTrip);
  const setTripStatus = useTripStore((s) => s.setTripStatus);

  const selected = routes.find((r) => r.id === selectedId) || null;

  const [tracking, setTracking] = useState(false);
  const [pos, setPos] = useState<Pos | null>(null);
  const [trail, setTrail] = useState<Coord[]>([]);
  const [follow, setFollow] = useState(true);
  const [offRoute, setOffRoute] = useState(false);
  const [arrived, setArrived] = useState(false);
  const [rerouting, setRerouting] = useState(false);
  const [gpsError, setGpsError] = useState('');
  const [markerReady, setMarkerReady] = useState(false);

  const mapRef = useRef<MapView>(null);
  const subRef = useRef<Location.LocationSubscription | null>(null);
  const offCount = useRef(0);
  const lastPos = useRef<Pos | null>(null);
  const autostarted = useRef(false);

  const decoded = useMemo(() => {
    const out: Record<string, Coord[]> = {};
    for (const r of routes) out[r.id] = r.polyline ? decodePolyline(r.polyline) : [];
    return out;
  }, [routes]);
  const geometry = useMemo(() => (selected ? buildGeometry(decoded[selected.id] || []) : null), [selected, decoded]);
  const progress = useMemo(() => (geometry && pos ? progressOnRoute(geometry, pos) : null), [geometry, pos]);

  // ---------- camera ----------
  const fitRoute = useCallback(() => {
    if (!selected) return;
    const pts = decoded[selected.id];
    if (!pts?.length) return;
    mapRef.current?.fitToCoordinates(pts, {
      edgePadding: { top: insets.top + 90, right: 50, bottom: 260, left: 50 },
      animated: true,
    });
  }, [selected, decoded, insets.top]);

  const followCamera = useCallback((p: Pos) => {
    mapRef.current?.animateCamera(
      { center: p, heading: p.heading, pitch: 45, zoom: 17 },
      { duration: 900 },
    );
  }, []);

  useEffect(() => {
    if (!tracking) {
      const t = setTimeout(fitRoute, 300);
      return () => clearTimeout(t);
    }
  }, [selected?.id, tracking, fitRoute]);

  // Custom marker views must render once before tracksViewChanges is turned
  // off, or Android draws them blank.
  useEffect(() => {
    setMarkerReady(false);
    const t = setTimeout(() => setMarkerReady(true), 600);
    return () => clearTimeout(t);
  }, [tracking]);

  // ---------- journey ----------
  const stopWatching = useCallback(() => {
    subRef.current?.remove();
    subRef.current = null;
    deactivateKeepAwake(KEEP_AWAKE_TAG);
  }, []);

  useEffect(() => stopWatching, [stopWatching]);

  const onFix = useCallback((loc: Location.LocationObject) => {
    const { latitude, longitude, heading, speed } = loc.coords;
    const prev = lastPos.current;
    // GPS heading is only meaningful while moving; otherwise derive it from
    // the last two fixes, or keep the previous one.
    let h = heading != null && heading >= 0 && (speed ?? 0) > 1 ? heading : prev?.heading ?? 0;
    if ((heading == null || heading < 0 || (speed ?? 0) <= 1) && prev && distanceMeters(prev, { latitude, longitude }) > 8) {
      h = bearing(prev, { latitude, longitude });
    }
    const p: Pos = { latitude, longitude, heading: h, speed };
    lastPos.current = p;
    setPos(p);
    setTrail((t) => {
      const last = t[t.length - 1];
      if (last && distanceMeters(last, p) < 5) return t;
      const next = [...t, { latitude, longitude }];
      return next.length > 3000 ? next.slice(-3000) : next;
    });
  }, []);

  const startJourney = useCallback(async () => {
    if (!selected || !destination) return;
    setGpsError('');
    let perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted') perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') {
      setGpsError('Allow location so the map can follow you on your journey.');
      return;
    }
    const id = tripId ?? recordTrip({ distanceMeters: selected.distance_meters, durationSeconds: selected.duration_seconds });
    if (id) setTripStatus(id, 'in_progress');

    offCount.current = 0;
    setOffRoute(false);
    setArrived(false);
    setTrail([]);
    setFollow(true);
    setTracking(true);
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    try {
      subRef.current?.remove();
      subRef.current = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 2000, distanceInterval: 3 },
        onFix,
      );
    } catch {
      setGpsError("We couldn't start GPS. Check that location is turned on.");
      setTracking(false);
      deactivateKeepAwake(KEEP_AWAKE_TAG);
    }
  }, [selected, destination, tripId, recordTrip, setTripStatus, onFix]);

  // Opened from "Start journey" / "Continue" in the planner.
  useEffect(() => {
    if (autostart === '1' && selected && !autostarted.current) {
      autostarted.current = true;
      startJourney();
    }
  }, [autostart, selected, startJourney]);

  // React to each new position: follow, off-route and arrival checks.
  useEffect(() => {
    if (!tracking || !pos) return;
    if (follow) followCamera(pos);

    if (destination && distanceMeters(pos, { latitude: destination.lat, longitude: destination.lng }) <= ARRIVED_METERS) {
      stopWatching();
      setTracking(false);
      setArrived(true);
      if (tripId) setTripStatus(tripId, 'completed');
      return;
    }
    if (progress) {
      offCount.current = progress.offRouteMeters > OFF_ROUTE_METERS ? offCount.current + 1 : 0;
      setOffRoute(offCount.current >= OFF_ROUTE_FIXES);
    }
  }, [pos]); // eslint-disable-line react-hooks/exhaustive-deps

  const endJourney = () => {
    Alert.alert('End this journey?', 'It will be marked as finished in your trip history.', [
      { text: 'Keep going', style: 'cancel' },
      {
        text: 'End journey',
        style: 'destructive',
        onPress: () => {
          stopWatching();
          setTracking(false);
          if (tripId) setTripStatus(tripId, 'completed');
        },
      },
    ]);
  };

  const reroute = async () => {
    if (!pos || !destination) return;
    setRerouting(true);
    try {
      const res = await trafficApi.routes(token, { lat: pos.latitude, lng: pos.longitude }, destination, mode);
      const list = res.routes || [];
      if (list.length) {
        const best = list.find((r) => r.is_fastest) || list[0];
        setRoutes(list, res.computed_at, best.id);
        offCount.current = 0;
        setOffRoute(false);
      }
    } catch (e: any) {
      setGpsError(e?.response?.data?.error || "We couldn't find a new route. Please try again.");
    } finally {
      setRerouting(false);
    }
  };

  // ---------- navigation out ----------
  // Leaving pauses tracking; the trip stays "In progress" in history.
  const goBack = () => {
    stopWatching();
    if (router.canGoBack()) router.back();
    else router.replace('/traffic' as any);
  };
  const goHome = () => {
    stopWatching();
    router.dismissTo('/home' as any);
  };

  // ---------- render ----------
  if (!selected || !origin || !destination) {
    return (
      <View style={[styles.empty, { paddingTop: insets.top + 60 }]}>
        <TopBar insets={insets} title="SokoTraffic" onBack={goBack} onHome={goHome} />
        <Ionicons name="map-outline" size={48} color="#FF8000" />
        <Text style={styles.emptyTitle}>No route selected</Text>
        <Text style={styles.emptyBody}>Choose a destination or pick a trip from your history to see it on the map.</Text>
        <TouchableOpacity style={styles.primary} onPress={goBack}>
          <Text style={styles.primaryText}>Plan a route</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const fromIndex = tracking && progress ? progress.index : 0;
  const remainingMeters = tracking && progress ? progress.remaining : selected.distance_meters;
  const total = geometry?.total || selected.distance_meters || 1;
  const remainingSeconds = tracking && progress
    ? selected.duration_seconds * Math.min(1, progress.remaining / total)
    : selected.duration_seconds;
  const eta = new Date(Date.now() + remainingSeconds * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const tl = trafficLabel(selected);

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" translucent backgroundColor="transparent" />
      {googleRouteMapAvailable ? (
        <MapView
          ref={mapRef}
          provider={Platform.OS === 'ios' ? PROVIDER_GOOGLE : undefined}
          style={StyleSheet.absoluteFill}
          initialRegion={{ latitude: origin.lat, longitude: origin.lng, latitudeDelta: 0.1, longitudeDelta: 0.1 }}
          onMapReady={fitRoute}
          onPanDrag={() => tracking && setFollow(false)}
          showsCompass={false}
          toolbarEnabled={false}
          showsTraffic={false}
          mapPadding={{ top: insets.top + 70, right: 0, bottom: 230, left: 0 }}
        >
          {!tracking &&
            routes
              .filter((r) => r.id !== selectedId)
              .map((r) => (
                <Polyline
                  key={r.id}
                  coordinates={decoded[r.id] || []}
                  strokeColor={ALT_COLOR}
                  strokeWidth={5}
                  tappable
                  onPress={() => setSelectedId(r.id)}
                  zIndex={1}
                />
              ))}
          {trail.length > 1 && <Polyline coordinates={trail} strokeColor="#94a3b8" strokeWidth={6} zIndex={2} />}
          {trafficLines(selected, decoded[selected.id] || [], fromIndex).map((l) => (
            <Polyline key={l.key} coordinates={l.coords} strokeColor={l.color} strokeWidth={7} zIndex={l.z + 1} />
          ))}
          {!tracking && (
            <Marker coordinate={{ latitude: origin.lat, longitude: origin.lng }} title="Start" pinColor="green" />
          )}
          <Marker coordinate={{ latitude: destination.lat, longitude: destination.lng }} title={destination.label} pinColor="red" />
          {pos && (
            <Marker
              coordinate={pos}
              anchor={{ x: 0.5, y: 0.5 }}
              flat
              rotation={pos.heading}
              tracksViewChanges={!markerReady}
              zIndex={10}
            >
              <View style={styles.meOuter}>
                <View style={styles.meInner}>
                  <Ionicons name="navigate" size={18} color="#fff" style={{ transform: [{ rotate: '-45deg' }] }} />
                </View>
              </View>
            </Marker>
          )}
        </MapView>
      ) : (
        <View style={styles.noMap}>
          <Ionicons name="map-outline" size={44} color="#FF8000" />
          <Text style={styles.emptyBody}>The live map isn't available in this version of the app.</Text>
          <TouchableOpacity style={styles.primary} onPress={() => Linking.openURL(googleMapsUrl(origin, destination, mode))}>
            <Text style={styles.primaryText}>Open in Google Maps</Text>
          </TouchableOpacity>
        </View>
      )}

      <TopBar insets={insets} title={`To ${destination.label}`} onBack={goBack} onHome={goHome} />

      {tracking && !follow && pos && (
        <TouchableOpacity
          style={[styles.recenter, { bottom: 250 + insets.bottom }]}
          onPress={() => { setFollow(true); followCamera(pos); }}
          accessibilityLabel="Follow my position"
        >
          <Ionicons name="locate" size={22} color="#FF8000" />
          <Text style={styles.recenterText}>Re-centre</Text>
        </TouchableOpacity>
      )}

      {/* Bottom panel */}
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 14 }]}>
        {offRoute && tracking && (
          <View style={styles.offRoute}>
            <Ionicons name="warning-outline" size={18} color="#b45309" />
            <Text style={styles.offRouteText}>You've left the route.</Text>
            <TouchableOpacity style={styles.rerouteBtn} onPress={reroute} disabled={rerouting}>
              {rerouting ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.rerouteText}>New route</Text>}
            </TouchableOpacity>
          </View>
        )}
        {!!gpsError && <Text style={styles.error}>{gpsError}</Text>}

        {arrived ? (
          <>
            <View style={styles.arrivedRow}>
              <Ionicons name="flag" size={26} color="#16a34a" />
              <View style={{ flex: 1 }}>
                <Text style={styles.big}>You've arrived</Text>
                <Text style={styles.meta} numberOfLines={1}>{destination.label}</Text>
              </View>
            </View>
            <TouchableOpacity style={styles.primary} onPress={goBack}>
              <Text style={styles.primaryText}>Done</Text>
            </TouchableOpacity>
          </>
        ) : (
          <>
            <View style={styles.statsRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.big}>{formatDuration(remainingSeconds)}</Text>
                <Text style={styles.meta}>
                  {formatDistance(remainingMeters)} · arrive about {eta}
                </Text>
                {tl && (
                  <View style={styles.trafficRow}>
                    <View style={[styles.trafficDot, { backgroundColor: tl.color }]} />
                    <Text style={styles.trafficText}>{tl.text}</Text>
                  </View>
                )}
              </View>
              {tracking && (
                <View style={styles.livePill}>
                  <View style={styles.liveDot} />
                  <Text style={styles.liveText}>LIVE</Text>
                </View>
              )}
            </View>

            {tracking ? (
              <TouchableOpacity style={[styles.primary, styles.endBtn]} onPress={endJourney}>
                <Ionicons name="stop-circle-outline" size={18} color="#fff" />
                <Text style={styles.primaryText}>End journey</Text>
              </TouchableOpacity>
            ) : (
              <View style={styles.btnRow}>
                <TouchableOpacity style={[styles.primary, { flex: 1 }]} onPress={startJourney}>
                  <Ionicons name="navigate" size={18} color="#fff" />
                  <Text style={styles.primaryText}>Start journey</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.secondary}
                  onPress={() => Linking.openURL(googleMapsUrl(origin, destination, mode))}
                  accessibilityLabel="Open in Google Maps"
                >
                  <Ionicons name="logo-google" size={18} color="#FF8000" />
                </TouchableOpacity>
              </View>
            )}
            <Text style={styles.footnote}>
              {tracking
                ? 'Keep this screen open while you travel. Leaving it pauses the journey — continue it any time from SokoTraffic.'
                : 'Tap a grey line to switch route. Estimates, not guarantees · Routes by Google'}
            </Text>
          </>
        )}
      </View>
    </View>
  );
}

function TopBar({ insets, title, onBack, onHome }: { insets: { top: number }; title: string; onBack: () => void; onHome: () => void }) {
  return (
    <View style={[styles.topBar, { top: insets.top + 10 }]}>
      <TouchableOpacity style={styles.roundBtn} onPress={onBack} accessibilityLabel="Back" hitSlop={8}>
        <Ionicons name="arrow-back" size={22} color="#111" />
      </TouchableOpacity>
      <View style={styles.titlePill}>
        <Text style={styles.title} numberOfLines={1}>{title}</Text>
      </View>
      <TouchableOpacity style={styles.roundBtn} onPress={onHome} accessibilityLabel="Home" hitSlop={8}>
        <Ionicons name="home-outline" size={21} color="#111" />
      </TouchableOpacity>
    </View>
  );
}

const shadow = {
  shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 5,
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#e5e7eb' },
  noMap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  empty: { flex: 1, alignItems: 'center', padding: 32, gap: 10, backgroundColor: '#F7F7F8' },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: '#111', marginTop: 8 },
  emptyBody: { fontSize: 14, color: '#555', textAlign: 'center', lineHeight: 20 },

  topBar: { position: 'absolute', left: 14, right: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
  roundBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', ...shadow },
  titlePill: { flex: 1, height: 44, borderRadius: 22, backgroundColor: '#fff', justifyContent: 'center', paddingHorizontal: 16, ...shadow },
  title: { fontSize: 15, fontWeight: '700', color: '#111' },

  recenter: { position: 'absolute', right: 16, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#fff', borderRadius: 22, paddingHorizontal: 14, paddingVertical: 10, ...shadow },
  recenterText: { color: '#FF8000', fontWeight: '700', fontSize: 13 },

  meOuter: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,128,0,0.25)', alignItems: 'center', justifyContent: 'center' },
  meInner: { width: 30, height: 30, borderRadius: 15, backgroundColor: '#FF8000', borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' },

  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: '#fff', borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 18, paddingTop: 16, ...shadow },
  statsRow: { flexDirection: 'row', alignItems: 'flex-start' },
  big: { fontSize: 24, fontWeight: '800', color: '#111' },
  meta: { fontSize: 13, color: '#555', marginTop: 2 },
  trafficRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  trafficDot: { width: 9, height: 9, borderRadius: 5 },
  trafficText: { fontSize: 12.5, color: '#333', fontWeight: '600' },
  livePill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#fee2e2', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 4 },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#dc2626' },
  liveText: { fontSize: 11, fontWeight: '800', color: '#dc2626' },

  btnRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  primary: { flexDirection: 'row', gap: 8, backgroundColor: '#FF8000', borderRadius: 14, paddingVertical: 15, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center', marginTop: 14 },
  primaryText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  endBtn: { backgroundColor: '#dc2626' },
  secondary: { width: 54, marginTop: 14, borderRadius: 14, borderWidth: 1, borderColor: '#FFE0C2', alignItems: 'center', justifyContent: 'center' },
  footnote: { fontSize: 11, color: '#999', textAlign: 'center', marginTop: 10 },
  error: { fontSize: 13, color: '#b91c1c', marginBottom: 8 },

  offRoute: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#FEF3C7', borderRadius: 12, padding: 10, marginBottom: 12 },
  offRouteText: { flex: 1, fontSize: 13, color: '#92400e', fontWeight: '600' },
  rerouteBtn: { backgroundColor: '#FF8000', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7, minWidth: 90, alignItems: 'center' },
  rerouteText: { color: '#fff', fontWeight: '700', fontSize: 13 },

  arrivedRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
});
