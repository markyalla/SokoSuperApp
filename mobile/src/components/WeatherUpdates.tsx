import React, { useCallback, useEffect } from 'react';
import { ActivityIndicator, AppState, Image, Linking, Modal, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { Text } from './Text';
import { useAuthStore } from '../store/authStore';
import { useWeatherStore } from '../store/weatherStore';
import type { RainOutlook, WeatherPhenomenon, WeatherPhenomenonType } from '../types/geo';

// Home-screen weather: a summary card (current weather, when rain is likely,
// warnings) that opens a details popup when tapped. Users open it whenever
// they like; there is no automatic popup. Location is read only when the card
// loads or the user refreshes, and the server rounds it to ~1 km and keeps
// each area's forecast for the rest of the clock hour.

function timeLabel(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function hourLabel(iso: string) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: 'numeric' });
}

// How each warning looks and what to do about it.
const PHENOMENA: Record<WeatherPhenomenonType, { icon: string; color: string; bg: string; advice: string }> = {
  THUNDERSTORM: { icon: 'weather-lightning-rainy', color: '#7c3aed', bg: '#f3e8ff', advice: 'Stay indoors if you can and keep away from open ground and tall trees.' },
  SQUALL: { icon: 'weather-windy', color: '#b91c1c', bg: '#fee2e2', advice: 'Sudden strong winds — secure loads and ride or drive with care.' },
  RAIN: { icon: 'weather-pouring', color: '#1d4ed8', bg: '#dbeafe', advice: 'Carry an umbrella and allow extra time for trips and deliveries.' },
  FOG: { icon: 'weather-fog', color: '#475569', bg: '#e2e8f0', advice: 'Very low visibility — drive slowly with your lights on.' },
  MIST: { icon: 'weather-fog', color: '#0f766e', bg: '#ccfbf1', advice: 'Reduced visibility on the roads — slow down.' },
  HAZE: { icon: 'weather-hazy', color: '#b45309', bg: '#fef3c7', advice: 'Dusty, hazy air — visibility is reduced. Cover up if you have breathing problems.' },
};

const minutesUntil = (iso: string) => Math.round((new Date(iso).getTime() - Date.now()) / 60000);

// "Raining now" / "Rain likely this hour" / "Rain likely around 3 PM (in 40 min)".
// Google forecasts by the hour, so this is the hour rain is most likely to
// start, not an exact minute.
function rainHeadline(rain: RainOutlook | null | undefined): { title: string; sub: string } {
  if (!rain) return { title: 'No rain expected', sub: 'No rain in the forecast for the next 12 hours.' };
  if (rain.now) return { title: 'It is raining now', sub: `Chance of rain ${rain.chance}% right now.` };
  const mins = minutesUntil(rain.time);
  if (mins <= 0) return { title: 'Rain likely within this hour', sub: `${rain.chance}% chance of rain this hour.` };
  const when = hourLabel(rain.time);
  if (rain.within_hour) {
    return { title: `Rain likely within the hour`, sub: `From about ${when} (in ${mins} min) · ${rain.chance}% chance.` };
  }
  const hrs = Math.round(mins / 60);
  return { title: `Rain likely from about ${when}`, sub: `In about ${hrs} hour${hrs === 1 ? '' : 's'} · ${rain.chance}% chance.` };
}

function phenomenonWhen(p: WeatherPhenomenon) {
  if (p.now) return 'Now';
  if (minutesUntil(p.time) <= 0) return 'This hour';
  return `From ${hourLabel(p.time)}`;
}

function useAuthIds() {
  const { tokens, user } = useAuthStore() as any;
  return { token: tokens?.access as string | undefined, uid: (user?.user?.id || user?.id) as string | undefined };
}

const nonRain = (ps?: WeatherPhenomenon[] | null) => (ps ?? []).filter((p) => p.type !== 'RAIN' && PHENOMENA[p.type]);

export function WeatherCard() {
  const { token, uid } = useAuthIds();
  const { status, report, place, refreshing, errorText, load, allow, openDetails } = useWeatherStore();

  // Load when the home screen is shown, and again on return to the app.
  useFocusEffect(
    useCallback(() => {
      load(token, uid);
      const sub = AppState.addEventListener('change', (st) => { if (st === 'active') load(token, uid); });
      return () => sub.remove();
    }, [token, uid, load]),
  );

  if (status === 'off') return null;

  const onPress = () => {
    if (status === 'ask') return allow(token, uid);
    if (status === 'blocked') return Linking.openSettings();
    if (status === 'error') return load(token, uid, { force: true });
    if (status === 'ready') {
      openDetails();
      load(token, uid); // refreshes quietly if the report is old
    }
  };

  let body: React.ReactNode;
  if (status === 'ready' && report) {
    const rh = rainHeadline(report.rain);
    const rainy = !!report.rain;
    const warnings = nonRain(report.phenomena);
    body = (
      <>
        <View style={card.topRow}>
          {report.icon_url ? (
            <Image source={{ uri: report.icon_url }} style={card.icon} />
          ) : (
            <Ionicons name="partly-sunny-outline" size={40} color="#FF8000" />
          )}
          <View style={{ flex: 1, marginLeft: 10 }}>
            <View style={card.tempRow}>
              <Text style={card.temp}>{Math.round(report.temp_c)}°C</Text>
              <Text style={card.condition} numberOfLines={1}>{report.condition || ''}</Text>
            </View>
            <View style={card.placeRow}>
              <Ionicons name="location-outline" size={12} color="#888" />
              <Text style={card.place} numberOfLines={1}>{place || 'Your area'}</Text>
              {refreshing ? <ActivityIndicator size="small" color="#FF8000" style={{ marginLeft: 6, transform: [{ scale: 0.7 }] }} /> : null}
            </View>
          </View>
          <View style={card.more}>
            <Text style={card.moreText}>Details</Text>
            <Ionicons name="chevron-forward" size={16} color="#FF8000" />
          </View>
        </View>
        <View style={card.divider} />
        <View style={card.rainRow}>
          <MaterialCommunityIcons
            name={(rainy ? 'weather-pouring' : 'weather-sunny') as any}
            size={18}
            color={rainy ? '#1d4ed8' : '#15803d'}
          />
          <Text style={[card.rainText, { color: rainy ? '#1e3a8a' : '#166534' }]} numberOfLines={1}>
            {rh.title}
            <Text style={card.rainSub}>{rainy && report.rain ? `  ·  ${report.rain.chance}%` : ''}</Text>
          </Text>
        </View>
        {warnings.length > 0 && (
          <View style={card.chips}>
            {warnings.map((p) => {
              const look = PHENOMENA[p.type];
              return (
                <View key={p.type} style={[card.chip, { backgroundColor: look.bg }]}>
                  <MaterialCommunityIcons name={look.icon as any} size={13} color={look.color} />
                  <Text style={[card.chipText, { color: look.color }]} numberOfLines={1}>
                    {p.label} · {phenomenonWhen(p)}
                  </Text>
                </View>
              );
            })}
          </View>
        )}
      </>
    );
  } else if (status === 'ask' || status === 'blocked') {
    body = (
      <View style={card.topRow}>
        <View style={card.bubble}><Ionicons name="partly-sunny-outline" size={24} color="#FF8000" /></View>
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={card.title}>Weather where you are</Text>
          <Text style={card.sub}>
            {status === 'ask'
              ? 'Tap to allow location and see rain and weather warnings for your area.'
              : 'Location is off for MySokoApp. Tap to open settings.'}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color="#FF8000" />
      </View>
    );
  } else if (status === 'error') {
    body = (
      <View style={card.topRow}>
        <View style={card.bubble}><Ionicons name="cloud-offline-outline" size={24} color="#FF8000" /></View>
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={card.title}>Weather unavailable</Text>
          <Text style={card.sub} numberOfLines={2}>{errorText} Tap to try again.</Text>
        </View>
        <Ionicons name="refresh" size={18} color="#FF8000" />
      </View>
    );
  } else {
    body = (
      <View style={[card.topRow, { paddingVertical: 8 }]}>
        <ActivityIndicator color="#FF8000" />
        <Text style={[card.sub, { marginLeft: 10 }]}>Checking the weather…</Text>
      </View>
    );
  }

  return (
    <>
      <TouchableOpacity
        style={card.wrap}
        onPress={onPress}
        activeOpacity={0.85}
        disabled={status === 'loading' || status === 'idle'}
        accessibilityRole="button"
        accessibilityLabel="Weather. Tap for details"
      >
        {body}
      </TouchableOpacity>
      <WeatherDetails />
    </>
  );
}

function WeatherDetails() {
  const { token, uid } = useAuthIds();
  const { detailsOpen, closeDetails, status, report, place, refreshing, errorText, load } = useWeatherStore();

  // Close if the account changes underneath.
  useEffect(() => { closeDetails(); }, [uid, closeDetails]);

  if (!detailsOpen) return null;
  const phase = status;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={closeDetails} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={closeDetails}>
        <Pressable style={styles.card} onPress={() => {}}>
          <TouchableOpacity style={styles.close} onPress={closeDetails} hitSlop={10} accessibilityLabel="Close weather">
            <Ionicons name="close" size={20} color="#555" />
          </TouchableOpacity>

          {(phase === 'loading' || phase === 'idle') && (
            <View style={styles.center}>
              <ActivityIndicator color="#FF8000" size="large" />
              <Text style={styles.body}>Checking the weather…</Text>
            </View>
          )}

          {phase !== 'ready' && phase !== 'loading' && phase !== 'idle' && (
            <>
              <View style={styles.iconBubble}>
                <Ionicons name="cloud-offline-outline" size={30} color="#FF8000" />
              </View>
              <Text style={styles.title}>Weather unavailable</Text>
              <Text style={styles.body}>{errorText || "We couldn't load the weather. Please try again."}</Text>
              <TouchableOpacity style={styles.primary} onPress={() => load(token, uid, { force: true })}>
                <Text style={styles.primaryText}>Try again</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={closeDetails}><Text style={styles.link}>Close</Text></TouchableOpacity>
            </>
          )}

          {phase === 'ready' && report && (
            <ScrollView showsVerticalScrollIndicator={false} bounces={false}>
              {!!place && (
                <View style={styles.placeRow}>
                  <Ionicons name="location-outline" size={14} color="#888" />
                  <Text style={styles.place} numberOfLines={1}>{place}</Text>
                </View>
              )}
              <View style={styles.nowRow}>
                {report.icon_url ? (
                  <Image source={{ uri: report.icon_url }} style={styles.nowIcon} />
                ) : (
                  <Ionicons name="partly-sunny-outline" size={56} color="#FF8000" />
                )}
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <Text style={styles.temp}>{Math.round(report.temp_c)}°C</Text>
                  <Text style={styles.condition}>{report.condition || '—'}</Text>
                  <Text style={styles.meta}>Feels like {Math.round(report.feels_like_c)}°C</Text>
                </View>
              </View>

              <View style={styles.statsRow}>
                <Stat icon="umbrella-outline" label="Rain" value={`${report.precip_chance}%`} />
                <Stat icon="water-outline" label="Humidity" value={`${report.humidity_pct}%`} />
                <Stat icon="speedometer-outline" label="Wind" value={`${Math.round(report.wind_kph)} km/h`} />
              </View>

              {(() => {
                const rh = rainHeadline(report.rain);
                const rainy = !!report.rain;
                return (
                  <View style={[styles.rainBox, rainy ? styles.rainBoxWet : styles.rainBoxDry]}>
                    <MaterialCommunityIcons
                      name={(rainy ? 'weather-pouring' : 'weather-sunny') as any}
                      size={22}
                      color={rainy ? '#1d4ed8' : '#15803d'}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.rainTitle, { color: rainy ? '#1e3a8a' : '#166534' }]}>{rh.title}</Text>
                      <Text style={styles.rainSub}>{rh.sub}</Text>
                    </View>
                  </View>
                );
              })()}

              {(report.phenomena ?? []).filter((p) => p.type !== 'RAIN').map((p) => {
                const look = PHENOMENA[p.type];
                if (!look) return null;
                return (
                  <View key={p.type} style={[styles.alert, { backgroundColor: look.bg }]}>
                    <MaterialCommunityIcons name={look.icon as any} size={20} color={look.color} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.alertTitle, { color: look.color }]}>
                        {p.label} · {phenomenonWhen(p)}{p.chance ? ` · ${p.chance}%` : ''}
                      </Text>
                      <Text style={styles.alertText}>{look.advice}</Text>
                    </View>
                  </View>
                );
              })}

              {report.hourly.length > 0 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hoursRow}>
                  {report.hourly.map((h) => {
                    const warn = (h.phenomena ?? []).find((t) => t !== 'RAIN') as WeatherPhenomenonType | undefined;
                    const wet = (h.phenomena ?? []).includes('RAIN');
                    return (
                      <View key={h.time} style={[styles.hour, wet && styles.hourWet]}>
                        <Text style={styles.hourTime}>{hourLabel(h.time)}</Text>
                        {h.icon_url ? <Image source={{ uri: h.icon_url }} style={styles.hourIcon} /> : null}
                        <Text style={styles.hourTemp}>{Math.round(h.temp_c)}°</Text>
                        <Text style={[styles.hourRain, wet && styles.hourRainWet]}>{h.precip_chance}%</Text>
                        {warn && PHENOMENA[warn] ? (
                          <MaterialCommunityIcons name={PHENOMENA[warn].icon as any} size={14} color={PHENOMENA[warn].color} />
                        ) : null}
                      </View>
                    );
                  })}
                </ScrollView>
              )}

              <Text style={styles.updated}>
                Updated {timeLabel(report.time) || 'just now'} · {report.source}
              </Text>
              <TouchableOpacity style={styles.primary} onPress={closeDetails}>
                <Text style={styles.primaryText}>Close</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => load(token, uid, { force: true })}
                disabled={refreshing}
                style={styles.refreshBtn}
              >
                {refreshing ? <ActivityIndicator size="small" color="#FF8000" /> : <Ionicons name="refresh" size={14} color="#FF8000" />}
                <Text style={styles.refreshText}>{refreshing ? 'Updating…' : 'Update now'}</Text>
              </TouchableOpacity>
            </ScrollView>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function Stat({ icon, label, value }: { icon: string; label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Ionicons name={icon as any} size={16} color="#FF8000" />
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  card: { backgroundColor: '#fff', borderRadius: 20, padding: 20, paddingTop: 22, maxHeight: '90%' },
  close: { position: 'absolute', top: 12, right: 12, zIndex: 2, padding: 4 },
  center: { alignItems: 'center', paddingVertical: 24, gap: 12 },
  iconBubble: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#FFF4E8', alignItems: 'center', justifyContent: 'center', alignSelf: 'center', marginBottom: 12 },
  title: { fontSize: 18, fontWeight: '700', color: '#111', textAlign: 'center', marginBottom: 8 },
  body: { fontSize: 14, color: '#444', textAlign: 'center', lineHeight: 20 },
  primary: { backgroundColor: '#FF8000', borderRadius: 14, paddingVertical: 14, alignItems: 'center', marginTop: 18 },
  primaryText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  link: { textAlign: 'center', color: '#111', fontSize: 14, paddingVertical: 10 },
  subtleLink: { textAlign: 'center', color: '#999', fontSize: 12, paddingTop: 4 },
  placeRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 6, marginRight: 28 },
  place: { fontSize: 13, color: '#888', flexShrink: 1 },
  nowRow: { flexDirection: 'row', alignItems: 'center' },
  nowIcon: { width: 64, height: 64 },
  temp: { fontSize: 36, fontWeight: '800', color: '#111' },
  condition: { fontSize: 15, color: '#333', fontWeight: '600' },
  meta: { fontSize: 12, color: '#888', marginTop: 2 },
  statsRow: { flexDirection: 'row', marginTop: 16, backgroundColor: '#FFF8F0', borderRadius: 14, paddingVertical: 10 },
  stat: { flex: 1, alignItems: 'center', gap: 2 },
  statValue: { fontSize: 14, fontWeight: '700', color: '#111' },
  statLabel: { fontSize: 11, color: '#888' },
  rainBox: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, padding: 12, marginTop: 12 },
  rainBoxWet: { backgroundColor: '#eff6ff' },
  rainBoxDry: { backgroundColor: '#f0fdf4' },
  rainTitle: { fontSize: 14, fontWeight: '700' },
  rainSub: { fontSize: 12, color: '#555', marginTop: 1 },
  alert: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, padding: 10, marginTop: 8 },
  alertTitle: { fontSize: 13, fontWeight: '700' },
  alertText: { fontSize: 12, color: '#444', marginTop: 1 },
  hoursRow: { flexDirection: 'row', gap: 6, marginTop: 14 },
  hour: { alignItems: 'center', width: 50, paddingVertical: 6, borderRadius: 10 },
  hourWet: { backgroundColor: '#eff6ff' },
  hourTime: { fontSize: 11, color: '#888' },
  hourIcon: { width: 28, height: 28, marginVertical: 2 },
  hourTemp: { fontSize: 13, fontWeight: '700', color: '#111' },
  hourRain: { fontSize: 10.5, color: '#9ca3af' },
  hourRainWet: { color: '#1d4ed8', fontWeight: '700' },
  updated: { fontSize: 11, color: '#999', textAlign: 'center', marginTop: 14 },
  refreshBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10 },
  refreshText: { color: '#FF8000', fontSize: 13, fontWeight: '600' },
});

const card = StyleSheet.create({
  wrap: { marginHorizontal: 16, marginTop: -20, backgroundColor: 'white', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 12, elevation: 4, shadowColor: 'black', shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } },
  topRow: { flexDirection: 'row', alignItems: 'center' },
  icon: { width: 46, height: 46 },
  bubble: { width: 42, height: 42, borderRadius: 21, backgroundColor: '#FFF4E8', alignItems: 'center', justifyContent: 'center' },
  tempRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  temp: { fontSize: 22, fontWeight: '800', color: '#111' },
  condition: { fontSize: 13, fontWeight: '600', color: '#333', flexShrink: 1 },
  placeRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 1 },
  place: { fontSize: 12, color: '#888', flexShrink: 1 },
  more: { flexDirection: 'row', alignItems: 'center', marginLeft: 6 },
  moreText: { color: '#FF8000', fontSize: 12, fontWeight: '700' },
  divider: { height: 1, backgroundColor: '#F0F0F0', marginVertical: 10 },
  rainRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rainText: { fontSize: 13, fontWeight: '700', flex: 1 },
  rainSub: { fontSize: 12, fontWeight: '600', color: '#555' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 4 },
  chipText: { fontSize: 11.5, fontWeight: '700' },
  title: { fontSize: 15, fontWeight: '700', color: '#111' },
  sub: { fontSize: 12, color: '#666', marginTop: 2, lineHeight: 17 },
});

export default WeatherCard;
