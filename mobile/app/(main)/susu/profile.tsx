import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StatusBar, StyleSheet, TouchableOpacity, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '../../../src/components/Text';
import { getMySusu } from '../../../src/api';
import type { MySusuResponse } from '../../../src/types/susu';
import { friendlyError } from '../../../src/utils/friendlyError';
import { PAYOUT_STATUS, durationLabel, money, payoutDestination, shortDate, standingMessage } from '../../../src/utils/susu';

type Tab = 'groups' | 'contributions' | 'payouts';

const TONE_COLOR = { info: '#1d4ed8', ok: '#047857', warn: '#c2410c', bad: '#b91c1c' } as const;

// The member's SokoSusu profile: totals, standing in each group (including
// when they would default), every contribution, and payout requests.
export default function MySusuScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<MySusuResponse | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<Tab>('groups');

  const load = useCallback(async () => {
    try {
      setError('');
      const res = await getMySusu();
      setData(res.data);
    } catch (e: any) {
      setError(friendlyError(e, 'Could not load your SokoSusu profile.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const s = data?.summary;

  return (
    <SafeAreaView style={styles.safe} edges={['left', 'right']}>
      <StatusBar barStyle="light-content" backgroundColor="#FF8000" />
      <View style={[styles.header, { paddingTop: insets.top + 14 }]}>
        <TouchableOpacity onPress={() => router.back()} style={{ padding: 4 }}>
          <Ionicons name="arrow-back" size={22} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>My SokoSusu</Text>
      </View>

      {loading ? (
        <View style={styles.center}><ActivityIndicator size="large" color="#FF8000" /></View>
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor="#FF8000" />}
        >
          {!!error && <Text style={styles.error}>{error}</Text>}

          {s && (
            <View style={styles.summary}>
              <Text style={styles.sumLabel}>Total saved</Text>
              <Text style={styles.sumValue}>{money(s.total_saved)}</Text>
              <View style={styles.sumRow}>
                <Stat label="Active" value={String(s.active_groups)} />
                <Stat label="Completed" value={String(s.completed_groups)} />
                <Stat label="Defaulted" value={String(s.defaulted_groups)} danger={s.defaulted_groups > 0} />
                <Stat label="Paid out" value={money(s.paid_out)} />
              </View>
            </View>
          )}

          <View style={styles.tabs}>
            {(['groups', 'contributions', 'payouts'] as Tab[]).map((t) => (
              <TouchableOpacity key={t} style={[styles.tab, tab === t && styles.tabActive]} onPress={() => setTab(t)}>
                <Text style={[styles.tabText, tab === t && styles.tabTextActive]}>{t.charAt(0).toUpperCase() + t.slice(1)}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {tab === 'groups' && (
            <View style={styles.section}>
              {(data?.groups ?? []).length === 0 && (
                <Text style={styles.empty}>You haven't joined a susu group yet.</Text>
              )}
              {(data?.groups ?? []).map(({ group, standing, is_admin }) => {
                const msg = standingMessage(standing, group);
                return (
                  <TouchableOpacity key={group.id} style={styles.card} onPress={() => router.push(`/susu/${group.id}` as any)} activeOpacity={0.85}>
                    <View style={styles.cardTop}>
                      <Text style={styles.cardTitle} numberOfLines={1}>{group.name}</Text>
                      {is_admin && <Text style={styles.adminTag}>Admin</Text>}
                      <Ionicons name="chevron-forward" size={16} color="#c4c4c4" />
                    </View>
                    <Text style={styles.cardSub}>
                      {money(group.contribution_amount)} / {group.cycle_period === 'weekly' ? 'week' : 'month'} · {durationLabel(standing.cycles_total, group.cycle_period)} · {group.status}
                    </Text>
                    <View style={styles.progressBar}>
                      <View style={[styles.progressFill, { width: `${Math.min(100, (standing.paid_cycles.length / Math.max(1, standing.cycles_total)) * 100)}%` as any }, standing.status === 'defaulted' && { backgroundColor: '#dc2626' }]} />
                    </View>
                    <Text style={styles.cardSub}>Saved {money(standing.total_paid)} · {standing.paid_cycles.length}/{standing.cycles_total} paid</Text>
                    {!!msg.text && <Text style={[styles.msg, { color: TONE_COLOR[msg.tone] }]}>{msg.text}</Text>}
                  </TouchableOpacity>
                );
              })}
            </View>
          )}

          {tab === 'contributions' && (
            <View style={styles.section}>
              {(data?.contributions ?? []).length === 0 && <Text style={styles.empty}>No contributions yet.</Text>}
              {(data?.contributions ?? []).map((c) => (
                <View key={c.id} style={styles.rowCard}>
                  <Ionicons name={c.status === 'duplicate' ? 'alert-circle-outline' : 'checkmark-circle'} size={22} color={c.status === 'duplicate' ? '#d97706' : '#16a34a'} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowTitle}>{c.group_name || 'Susu group'} · cycle {c.cycle_number}</Text>
                    <Text style={styles.cardSub}>
                      {shortDate(c.paid_at)}{c.is_late ? ' · paid late (within grace)' : ''}{c.status === 'duplicate' ? ' · paid twice, refund due' : ''}
                    </Text>
                  </View>
                  <Text style={styles.amount}>{money(c.amount)}</Text>
                </View>
              ))}
            </View>
          )}

          {tab === 'payouts' && (
            <View style={styles.section}>
              {(data?.payout_requests ?? []).length === 0 && (
                <Text style={styles.empty}>No payout requests yet. You can request your savings when a susu ends.</Text>
              )}
              {(data?.payout_requests ?? []).map((r) => {
                const st = PAYOUT_STATUS[r.status];
                return (
                  <View key={r.id} style={styles.card}>
                    <View style={styles.cardTop}>
                      <Text style={styles.cardTitle} numberOfLines={1}>{r.group_name || 'Susu group'}</Text>
                      <Text style={styles.amount}>{money(r.amount)}</Text>
                    </View>
                    <Text style={styles.cardSub}>{payoutDestination(r)} · {r.account_name}</Text>
                    <Text style={styles.cardSub}>Requested {shortDate(r.created_at)}</Text>
                    <Text style={[styles.msg, { color: st.color, fontWeight: '700' }]}>{st.label}</Text>
                    {r.status === 'rejected' && !!r.rejection_reason && <Text style={styles.cardSub}>Reason: {r.rejection_reason}</Text>}
                    {r.status === 'paid' && <Text style={styles.cardSub}>Paid {shortDate(r.paid_at)}{r.transfer_reference ? ` · ref ${r.transfer_reference}` : ''}</Text>}
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function Stat({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <View style={{ flex: 1, alignItems: 'center' }}>
      <Text style={[styles.statValue, danger && { color: '#fecaca' }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f9fafb' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: { backgroundColor: '#FF8000', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 14, gap: 12 },
  headerTitle: { flex: 1, color: '#fff', fontSize: 18, fontWeight: '700' },
  error: { color: '#b91c1c', margin: 16 },
  summary: { margin: 16, borderRadius: 18, padding: 18, backgroundColor: '#1f2937' },
  sumLabel: { color: 'rgba(255,255,255,0.7)', fontSize: 12, fontWeight: '600' },
  sumValue: { color: '#fff', fontSize: 30, fontWeight: '800', marginTop: 2 },
  sumRow: { flexDirection: 'row', marginTop: 14 },
  statValue: { color: '#fff', fontSize: 14, fontWeight: '700' },
  statLabel: { color: 'rgba(255,255,255,0.65)', fontSize: 10.5, marginTop: 2 },
  tabs: { flexDirection: 'row', marginHorizontal: 16, backgroundColor: '#eceef1', borderRadius: 10, padding: 4, marginBottom: 12 },
  tab: { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 8 },
  tabActive: { backgroundColor: '#fff' },
  tabText: { fontSize: 12.5, color: '#6b7280', fontWeight: '500' },
  tabTextActive: { color: '#FF8000', fontWeight: '700' },
  section: { paddingHorizontal: 16 },
  empty: { textAlign: 'center', color: '#9ca3af', paddingVertical: 28, fontSize: 14 },
  card: { backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 10 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitle: { flex: 1, fontSize: 15, fontWeight: '700', color: '#111827' },
  adminTag: { fontSize: 10, fontWeight: '700', color: '#1D9E75', backgroundColor: '#ecfdf5', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden' },
  cardSub: { fontSize: 12, color: '#6b7280', marginTop: 3 },
  progressBar: { height: 5, backgroundColor: '#f3f4f6', borderRadius: 3, overflow: 'hidden', marginTop: 10 },
  progressFill: { height: 5, backgroundColor: '#16a34a', borderRadius: 3 },
  msg: { fontSize: 12.5, marginTop: 8, lineHeight: 18 },
  rowCard: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 8 },
  rowTitle: { fontSize: 14, fontWeight: '600', color: '#111827' },
  amount: { fontSize: 14, fontWeight: '800', color: '#16a34a' },
});
