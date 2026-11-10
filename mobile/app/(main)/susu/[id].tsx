import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, Modal, Pressable, RefreshControl, ScrollView, StatusBar, StyleSheet, TouchableOpacity, View,
} from 'react-native';
import { Text } from '../../../src/components/Text';
import { TextInput } from '../../../src/components/TextInput';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import {
  approveJoinRequest,
  approveSusuPayout,
  getSusuGroup,
  initializeSusuContribution,
  listJoinRequests,
  rejectJoinRequest,
  rejectSusuPayout,
  requestSusuPayout,
  startSusuGroup,
  verifySusuContribution,
} from '../../../src/api';
import type { GroupDetailResponse, PayoutRequest, PayoutRequestInput, SusuJoinRequest, SusuMember } from '../../../src/types/susu';
import { friendlyError } from '../../../src/utils/friendlyError';
import PaystackModal from '../../../src/components/PaystackModal';
import PayoutRequestModal from '../../../src/components/susu/PayoutRequestModal';
import { useAuthStore } from '../../../src/store/authStore';
import {
  PAYOUT_STATUS, cycleWord, durationLabel, money, payoutDestination, shortDate, standingMessage,
} from '../../../src/utils/susu';

type Tab = 'members' | 'schedule' | 'payouts' | 'requests';

const TONE = {
  info: { bg: '#eff6ff', fg: '#1d4ed8', icon: 'information-circle-outline' },
  ok: { bg: '#ecfdf5', fg: '#047857', icon: 'checkmark-circle-outline' },
  warn: { bg: '#fff7ed', fg: '#c2410c', icon: 'alarm-outline' },
  bad: { bg: '#fef2f2', fg: '#b91c1c', icon: 'alert-circle-outline' },
} as const;

function initials(name?: string, fallback?: string) {
  if (name && name.trim()) return name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  return fallback?.slice(0, 2).toUpperCase() ?? '??';
}
const displayName = (m: SusuMember) => m.full_name?.trim() || `Member #${m.position}`;

function memberChip(m: SusuMember): { text: string; color: string; bg: string } {
  const st = m.standing;
  if (st.status === 'defaulted') return { text: 'Defaulted', color: '#b91c1c', bg: '#fef2f2' };
  if (st.contribute_state === 'all_paid') return { text: 'Paid in full', color: '#047857', bg: '#ecfdf5' };
  if (st.contribute_state === 'payable') return { text: `Cycle ${st.next_cycle} due`, color: '#c2410c', bg: '#fff7ed' };
  if (st.contribute_state === 'not_started') return { text: 'Waiting to start', color: '#6b7280', bg: '#f3f4f6' };
  return { text: 'Up to date', color: '#047857', bg: '#ecfdf5' };
}

export default function GroupDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuthStore() as any;
  const myName: string = user?.user?.full_name || user?.full_name || '';

  const [detail, setDetail] = useState<GroupDetailResponse | null>(null);
  const [joinRequests, setJoinRequests] = useState<SusuJoinRequest[]>([]);
  const [tab, setTab] = useState<Tab>('members');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  // Paystack checkout
  const [checkout, setCheckout] = useState<{ url: string; reference: string; cycle: number } | null>(null);
  const [verifying, setVerifying] = useState(false);

  // Payout request form + rejection reason
  const [payoutOpen, setPayoutOpen] = useState(false);
  const [payoutError, setPayoutError] = useState('');
  const [rejecting, setRejecting] = useState<PayoutRequest | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const fetchDetail = useCallback(async () => {
    if (!id) return;
    try {
      const res = await getSusuGroup(id);
      setDetail(res.data);
    } catch (e: any) {
      Alert.alert('Error', friendlyError(e, 'Failed to load group details.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [id]);

  const fetchJoinRequests = useCallback(async () => {
    if (!id) return;
    try {
      const res = await listJoinRequests(id);
      setJoinRequests(res.data?.requests ?? []);
    } catch {
      // Non-admins receive 403
    }
  }, [id]);

  useEffect(() => { fetchDetail(); }, [fetchDetail]);
  useEffect(() => {
    if (detail?.is_admin && detail.group.status === 'forming') fetchJoinRequests();
  }, [detail?.is_admin, detail?.group.status, fetchJoinRequests]);

  // ---------- contributions (Paystack) ----------
  const startContribution = async () => {
    if (!id || !detail) return;
    try {
      setBusy('contribute');
      const res = await initializeSusuContribution(id);
      const { checkout_url, reference, cycle_number } = res.data;
      if (!checkout_url) throw new Error('No payment link received.');
      setCheckout({ url: checkout_url, reference, cycle: cycle_number });
    } catch (e: any) {
      Alert.alert('Cannot contribute', friendlyError(e, 'Could not start the payment.'));
      fetchDetail();
    } finally {
      setBusy(null);
    }
  };

  const finishContribution = async () => {
    if (!checkout || verifying) return;
    const { reference, cycle } = checkout;
    setCheckout(null);
    setVerifying(true);
    try {
      const res = await verifySusuContribution(reference);
      const status = res.data.status;
      if (status === 'paid') {
        Alert.alert('Contribution received', `Your cycle ${cycle} contribution has been recorded. Thank you!`);
      } else if (status === 'duplicate') {
        Alert.alert('Already paid', 'This cycle was already paid, so this payment will be refunded by MySokoApp.');
      } else if (status === 'failed') {
        Alert.alert('Payment not completed', 'The payment did not go through. You have not been charged for it.');
      } else {
        Alert.alert('Confirming payment', 'We are still confirming your payment with Paystack. It will show here shortly.');
      }
    } catch (e: any) {
      Alert.alert('Confirming payment', friendlyError(e, 'We could not confirm the payment yet. If you were charged it will show shortly.'));
    } finally {
      setVerifying(false);
      fetchDetail();
    }
  };

  // ---------- payouts ----------
  const submitPayout = async (input: PayoutRequestInput) => {
    if (!id) return;
    setPayoutError('');
    try {
      setBusy('payout');
      await requestSusuPayout(id, input);
      setPayoutOpen(false);
      Alert.alert('Request sent', detail?.is_admin
        ? 'Your request has gone to MySokoApp for review.'
        : 'Your group admin will review it, then MySokoApp will pay you.');
      fetchDetail();
    } catch (e: any) {
      setPayoutError(friendlyError(e, 'Could not submit your request.'));
    } finally {
      setBusy(null);
    }
  };

  const approvePayout = (r: PayoutRequest) => {
    if (!id) return;
    Alert.alert('Approve payout', `Approve ${money(r.amount)} for ${r.full_name || 'this member'}? MySokoApp will then review and pay.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Approve',
        onPress: async () => {
          try {
            setBusy(r.id);
            await approveSusuPayout(id, r.id);
            fetchDetail();
          } catch (e: any) {
            Alert.alert('Error', friendlyError(e, 'Could not approve.'));
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  };

  const confirmReject = async () => {
    if (!id || !rejecting) return;
    if (rejectReason.trim().length < 3) {
      Alert.alert('Reason needed', 'Tell the member why the request was rejected.');
      return;
    }
    try {
      setBusy(rejecting.id);
      await rejectSusuPayout(id, rejecting.id, rejectReason.trim());
      setRejecting(null);
      setRejectReason('');
      fetchDetail();
    } catch (e: any) {
      Alert.alert('Error', friendlyError(e, 'Could not reject.'));
    } finally {
      setBusy(null);
    }
  };

  // ---------- admin: join requests + start ----------
  const handleJoin = (req: SusuJoinRequest, approve: boolean) => {
    if (!id) return;
    const who = req.full_name || 'this user';
    Alert.alert(approve ? 'Approve request' : 'Reject request', approve ? `Add ${who} to the group?` : `Reject ${who}'s request?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: approve ? 'Approve' : 'Reject',
        style: approve ? 'default' : 'destructive',
        onPress: async () => {
          try {
            setBusy(req.id);
            const res = approve ? await approveJoinRequest(id, req.id) : await rejectJoinRequest(id, req.id);
            if (approve && res.data?.group_status === 'active') {
              Alert.alert('Group is full', 'The susu has started. Members can now pay their first contribution.');
            }
            fetchDetail();
            fetchJoinRequests();
          } catch (e: any) {
            Alert.alert('Error', friendlyError(e, 'Could not update the request.'));
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  };

  const startNow = () => {
    if (!id || !detail) return;
    const g = detail.group;
    Alert.alert(
      'Start the susu now?',
      `${detail.member_count} of ${g.max_members} members have joined. Starting now closes the group to new members and opens cycle 1. It will run for ${durationLabel(detail.cycles_total, g.cycle_period)}.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Start now',
          onPress: async () => {
            try {
              setBusy('start');
              await startSusuGroup(id);
              fetchDetail();
            } catch (e: any) {
              Alert.alert('Error', friendlyError(e, 'Could not start the group.'));
            } finally {
              setBusy(null);
            }
          },
        },
      ],
    );
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}><ActivityIndicator size="large" color="#FF8000" /></View>
      </SafeAreaView>
    );
  }
  if (!detail) return null;

  const { group, members, member_count, is_admin, pending_request_count, me, schedule, cycles_total } = detail;
  const payoutRequests = detail.payout_requests ?? [];
  const msg = standingMessage(me, group);
  const tone = TONE[msg.tone];
  const target = Number(group.contribution_amount) * cycles_total;
  const paidCount = me.paid_cycles.length;
  const showRequestsTab = is_admin && group.status === 'forming';
  const tabs: Tab[] = showRequestsTab ? ['members', 'schedule', 'payouts', 'requests'] : ['members', 'schedule', 'payouts'];
  const pendingForAdmin = payoutRequests.filter((r) => r.status === 'pending_group_admin').length;
  const now = Date.now();

  return (
    <SafeAreaView style={styles.safe} edges={['left', 'right']}>
      <StatusBar barStyle="light-content" backgroundColor="#FF8000" />

      <View style={[styles.header, { paddingTop: insets.top + 14 }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={22} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>{group.name}</Text>
        {is_admin && (
          <View style={styles.adminHeaderBadge}>
            <Ionicons name="star" size={11} color="#FF8000" />
            <Text style={styles.adminHeaderBadgeText}> Admin</Text>
          </View>
        )}
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchDetail(); }} tintColor="#FF8000" />}
      >
        {/* Group terms */}
        <View style={styles.statsCard}>
          <View style={styles.statItem}>
            <Text style={styles.statValue}>{money(group.contribution_amount)}</Text>
            <Text style={styles.statLabel}>Every {cycleWord(group.cycle_period)}</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statItem}>
            <Text style={styles.statValue}>{durationLabel(cycles_total, group.cycle_period)}</Text>
            <Text style={styles.statLabel}>Duration</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statItem}>
            <Text style={styles.statValue}>{member_count}/{group.max_members}</Text>
            <Text style={styles.statLabel}>Members</Text>
          </View>
        </View>

        <View style={styles.termCard}>
          {group.status === 'forming' ? (
            <>
              <Text style={styles.termTitle}>Waiting for members</Text>
              <Text style={styles.termText}>
                The susu starts when all {group.max_members} places are filled, then runs for {durationLabel(cycles_total, group.cycle_period)}.
                Each member saves {money(target)} in total and gets it back at the end.
              </Text>
              {is_admin && member_count >= 2 && (
                <TouchableOpacity style={styles.outlineBtn} onPress={startNow} disabled={busy === 'start'}>
                  {busy === 'start' ? <ActivityIndicator color="#FF8000" /> : <Text style={styles.outlineBtnText}>Start now with {member_count} members</Text>}
                </TouchableOpacity>
              )}
            </>
          ) : (
            <>
              <View style={styles.termRow}>
                <Text style={styles.termLabel}>Started</Text><Text style={styles.termValue}>{shortDate(group.start_date)}</Text>
              </View>
              <View style={styles.termRow}>
                <Text style={styles.termLabel}>Ends</Text><Text style={styles.termValue}>{shortDate(group.end_date)}</Text>
              </View>
              <View style={styles.termRow}>
                <Text style={styles.termLabel}>Now</Text>
                <Text style={styles.termValue}>
                  {group.status === 'completed' || detail.current_cycle > cycles_total
                    ? 'Contributions finished'
                    : `Cycle ${detail.current_cycle} of ${cycles_total}`}
                </Text>
              </View>
              <Text style={styles.termHint}>
                Pay each {cycleWord(group.cycle_period)}'s contribution before the {cycleWord(group.cycle_period)} ends. You have {group.grace_days || 3} extra days after that; after them you are in default and won't receive a payout.
              </Text>
            </>
          )}
        </View>

        {/* My standing */}
        <View style={styles.myCard}>
          <View style={styles.myTop}>
            <View>
              <Text style={styles.myLabel}>My savings</Text>
              <Text style={styles.myValue}>{money(me.total_paid)}</Text>
              <Text style={styles.mySub}>of {money(target)} · {paidCount}/{cycles_total} paid</Text>
            </View>
            {me.status === 'defaulted' && (
              <View style={[styles.statusPill, { backgroundColor: '#fef2f2' }]}><Text style={{ color: '#b91c1c', fontWeight: '700', fontSize: 12 }}>Defaulted</Text></View>
            )}
          </View>
          <View style={styles.progressBar}>
            <View style={[styles.progressFill, { width: `${Math.min(100, (paidCount / Math.max(1, cycles_total)) * 100)}%` as any }, me.status === 'defaulted' && { backgroundColor: '#dc2626' }]} />
          </View>
          {!!msg.text && (
            <View style={[styles.notice, { backgroundColor: tone.bg }]}>
              <Ionicons name={tone.icon as any} size={18} color={tone.fg} />
              <Text style={[styles.noticeText, { color: tone.fg }]}>{msg.text}</Text>
            </View>
          )}
          {me.payout_state === 'eligible' && (
            <TouchableOpacity style={styles.payoutBtn} onPress={() => { setPayoutError(''); setPayoutOpen(true); }}>
              <Ionicons name="cash-outline" size={18} color="#fff" />
              <Text style={styles.payoutBtnText}>Request payout of {money(me.total_paid)}</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Admin overview */}
        {is_admin && group.status !== 'forming' && (
          <View style={styles.adminPanel}>
            <View style={styles.adminPanelRow}>
              <Ionicons name="shield-checkmark-outline" size={16} color="#FF8000" />
              <Text style={styles.adminPanelTitle}>Admin overview</Text>
            </View>
            <View style={styles.adminStats}>
              <View style={styles.adminStat}><Text style={styles.adminStatVal}>{money(detail.collected_total)}</Text><Text style={styles.adminStatLabel}>Collected</Text></View>
              <View style={styles.adminStat}><Text style={styles.adminStatVal}>{detail.up_to_date_count}</Text><Text style={styles.adminStatLabel}>Up to date</Text></View>
              <View style={styles.adminStat}><Text style={[styles.adminStatVal, detail.defaulted_count > 0 && { color: '#dc2626' }]}>{detail.defaulted_count}</Text><Text style={styles.adminStatLabel}>Defaulted</Text></View>
              <View style={styles.adminStat}><Text style={styles.adminStatVal}>{pendingForAdmin}</Text><Text style={styles.adminStatLabel}>Payouts to approve</Text></View>
            </View>
          </View>
        )}

        {/* Tabs */}
        <View style={styles.tabs}>
          {tabs.map((t) => {
            const badge = t === 'requests' ? pending_request_count : t === 'payouts' && is_admin ? pendingForAdmin : 0;
            return (
              <TouchableOpacity key={t} style={[styles.tab, tab === t && styles.tabActive]} onPress={() => setTab(t)}>
                <View style={styles.tabInner}>
                  <Text style={[styles.tabText, tab === t && styles.tabTextActive]}>{t.charAt(0).toUpperCase() + t.slice(1)}</Text>
                  {badge > 0 && <View style={styles.tabBadge}><Text style={styles.tabBadgeText}>{badge}</Text></View>}
                </View>
              </TouchableOpacity>
            );
          })}
        </View>

        {tab === 'members' && (
          <View style={styles.section}>
            {members.map((m) => {
              const chip = memberChip(m);
              return (
                <View key={m.user_id} style={styles.row}>
                  <View style={[styles.avatar, m.is_admin && styles.avatarAdmin]}>
                    <Text style={[styles.avatarText, m.is_admin && { color: '#FF8000' }]}>{initials(m.full_name, `#${m.position}`)}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <View style={styles.nameRow}>
                      <Text style={styles.rowTitle} numberOfLines={1}>{displayName(m)}</Text>
                      {m.is_admin && <View style={styles.adminBadge}><Text style={styles.adminBadgeText}>Admin</Text></View>}
                    </View>
                    {!!m.phone_number && <Text style={styles.rowSub}>{m.phone_number}</Text>}
                    <Text style={styles.rowSub}>Paid {m.standing.paid_cycles.length} of {cycles_total} · {money(m.standing.total_paid)}</Text>
                  </View>
                  <View style={[styles.chip, { backgroundColor: chip.bg }]}>
                    <Text style={[styles.chipText, { color: chip.color }]}>{chip.text}</Text>
                  </View>
                </View>
              );
            })}
          </View>
        )}

        {tab === 'schedule' && (
          <View style={styles.section}>
            {schedule.length === 0 ? (
              <Text style={styles.empty}>The payment schedule appears once the group starts.</Text>
            ) : (
              schedule.map((c) => {
                const paid = me.paid_cycles.includes(c.cycle);
                const late = me.late_cycles.includes(c.cycle);
                const deadlinePassed = new Date(c.deadline_at).getTime() < now;
                const open = new Date(c.opens_at).getTime() <= now;
                let label = 'Upcoming'; let color = '#6b7280'; let icon = 'time-outline';
                if (paid) { label = late ? 'Paid late' : 'Paid'; color = '#047857'; icon = 'checkmark-circle'; }
                else if (deadlinePassed) { label = 'Missed'; color = '#b91c1c'; icon = 'close-circle'; }
                else if (open) { label = 'Due now'; color = '#c2410c'; icon = 'alarm-outline'; }
                return (
                  <View key={c.cycle} style={styles.row}>
                    <Ionicons name={icon as any} size={22} color={color} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowTitle}>Cycle {c.cycle} · {money(group.contribution_amount)}</Text>
                      <Text style={styles.rowSub}>Due {shortDate(c.due_at)} · last day {shortDate(c.deadline_at)}</Text>
                    </View>
                    <Text style={[styles.chipText, { color }]}>{label}</Text>
                  </View>
                );
              })
            )}
          </View>
        )}

        {tab === 'payouts' && (
          <View style={styles.section}>
            {payoutRequests.length === 0 ? (
              <Text style={styles.empty}>
                {is_admin ? 'No payout requests yet. Members can request their savings when the susu ends.' : 'You have not requested a payout yet.'}
              </Text>
            ) : (
              payoutRequests.map((r) => {
                const s = PAYOUT_STATUS[r.status];
                const canDecide = is_admin && r.status === 'pending_group_admin';
                return (
                  <View key={r.id} style={styles.payoutCard}>
                    <View style={styles.nameRow}>
                      <Text style={[styles.rowTitle, { flex: 1 }]}>{r.full_name || 'Member'}</Text>
                      <Text style={styles.payoutAmount}>{money(r.amount)}</Text>
                    </View>
                    <Text style={styles.rowSub}>{payoutDestination(r)} · {r.account_name}</Text>
                    <Text style={styles.rowSub}>Requested {shortDate(r.created_at)}</Text>
                    <Text style={[styles.payoutStatus, { color: s.color }]}>{s.label}</Text>
                    {r.status === 'rejected' && !!r.rejection_reason && (
                      <Text style={styles.rowSub}>Reason: {r.rejection_reason}</Text>
                    )}
                    {r.status === 'paid' && !!r.transfer_reference && (
                      <Text style={styles.rowSub}>Paid {shortDate(r.paid_at)} · ref {r.transfer_reference}</Text>
                    )}
                    {canDecide && (
                      <View style={styles.decideRow}>
                        <TouchableOpacity style={[styles.decideBtn, styles.rejectBtn]} onPress={() => { setRejectReason(''); setRejecting(r); }} disabled={busy === r.id}>
                          <Text style={{ color: '#dc2626', fontWeight: '700' }}>Reject</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.decideBtn, styles.approveBtn]} onPress={() => approvePayout(r)} disabled={busy === r.id}>
                          {busy === r.id ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '700' }}>Approve</Text>}
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </View>
        )}

        {tab === 'requests' && (
          <View style={styles.section}>
            {joinRequests.length === 0 ? (
              <Text style={styles.empty}>No pending join requests.</Text>
            ) : (
              joinRequests.map((req) => (
                <View key={req.id} style={styles.row}>
                  <View style={styles.avatarAdmin}><Ionicons name="person-outline" size={20} color="#FF8000" /></View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowTitle}>{req.full_name || `User ${req.user_id.slice(0, 8).toUpperCase()}`}</Text>
                    <Text style={styles.rowSub}>Requested {shortDate(req.created_at)}</Text>
                  </View>
                  <TouchableOpacity style={[styles.roundBtn, styles.rejectBtn]} onPress={() => handleJoin(req, false)} disabled={busy === req.id}>
                    <Ionicons name="close" size={16} color="#ef4444" />
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.roundBtn, styles.approveBtn]} onPress={() => handleJoin(req, true)} disabled={busy === req.id}>
                    {busy === req.id ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="checkmark" size={16} color="#fff" />}
                  </TouchableOpacity>
                </View>
              ))
            )}
          </View>
        )}

        <View style={{ height: 110 }} />
      </ScrollView>

      {me.contribute_state === 'payable' && group.status === 'active' && (
        <TouchableOpacity
          style={[styles.contributeBtn, { bottom: insets.bottom + 16 }, (busy === 'contribute' || verifying) && { opacity: 0.7 }]}
          onPress={startContribution}
          disabled={busy === 'contribute' || verifying}
        >
          {busy === 'contribute' || verifying ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <>
              <Text style={styles.contributeBtnText}>Contribute {money(group.contribution_amount)}</Text>
              <Text style={styles.contributeBtnSub}>Cycle {me.next_cycle} · pay with Paystack</Text>
            </>
          )}
        </TouchableOpacity>
      )}

      {checkout && (
        <PaystackModal visible checkoutUrl={checkout.url} onClose={finishContribution} onDone={finishContribution} />
      )}

      <PayoutRequestModal
        visible={payoutOpen}
        amount={me.total_paid}
        defaultName={myName}
        submitting={busy === 'payout'}
        error={payoutError}
        onClose={() => setPayoutOpen(false)}
        onSubmit={submitPayout}
      />

      <Modal visible={!!rejecting} transparent animationType="fade" onRequestClose={() => setRejecting(null)}>
        <Pressable style={styles.dialogBackdrop} onPress={() => setRejecting(null)}>
          <Pressable style={styles.dialog} onPress={() => {}}>
            <Text style={styles.dialogTitle}>Reject payout request</Text>
            <Text style={styles.rowSub}>The member will see this reason and can submit a new request.</Text>
            <TextInput
              style={styles.dialogInput}
              value={rejectReason}
              onChangeText={setRejectReason}
              placeholder="e.g. Wrong account name"
              placeholderTextColor="#9ca3af"
              maxLength={300}
              multiline
            />
            <View style={styles.decideRow}>
              <TouchableOpacity style={[styles.decideBtn, { backgroundColor: '#f3f4f6' }]} onPress={() => setRejecting(null)}>
                <Text style={{ fontWeight: '700', color: '#374151' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.decideBtn, { backgroundColor: '#dc2626' }]} onPress={confirmReject} disabled={!!busy}>
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '700' }}>Reject</Text>}
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f9fafb' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: { backgroundColor: '#FF8000', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 14, gap: 12 },
  backBtn: { padding: 4 },
  headerTitle: { flex: 1, color: '#fff', fontSize: 18, fontWeight: '700' },
  adminHeaderBadge: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
  adminHeaderBadgeText: { fontSize: 11, fontWeight: '700', color: '#FF8000' },

  statsCard: { margin: 16, marginBottom: 10, backgroundColor: '#fff', borderRadius: 16, padding: 16, flexDirection: 'row', elevation: 2, shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
  statItem: { flex: 1, alignItems: 'center' },
  statValue: { fontSize: 15, fontWeight: '700', color: '#111827' },
  statLabel: { fontSize: 11, color: '#9ca3af', marginTop: 2 },
  statDivider: { width: 1, backgroundColor: '#f3f4f6' },

  termCard: { marginHorizontal: 16, marginBottom: 10, backgroundColor: '#fff', borderRadius: 14, padding: 14 },
  termTitle: { fontSize: 15, fontWeight: '700', color: '#111827', marginBottom: 4 },
  termText: { fontSize: 13, color: '#4b5563', lineHeight: 19 },
  termRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 },
  termLabel: { fontSize: 13, color: '#6b7280' },
  termValue: { fontSize: 13, color: '#111827', fontWeight: '600' },
  termHint: { fontSize: 12, color: '#6b7280', marginTop: 8, lineHeight: 17 },
  outlineBtn: { marginTop: 12, borderWidth: 1.5, borderColor: '#FF8000', borderRadius: 12, paddingVertical: 11, alignItems: 'center' },
  outlineBtnText: { color: '#FF8000', fontWeight: '700', fontSize: 14 },

  myCard: { marginHorizontal: 16, marginBottom: 10, backgroundColor: '#fff', borderRadius: 16, padding: 16 },
  myTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  myLabel: { fontSize: 12, color: '#6b7280', fontWeight: '600' },
  myValue: { fontSize: 26, fontWeight: '800', color: '#111827', marginTop: 2 },
  mySub: { fontSize: 12, color: '#6b7280', marginTop: 2 },
  statusPill: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4 },
  progressBar: { height: 6, backgroundColor: '#f3f4f6', borderRadius: 3, overflow: 'hidden', marginTop: 12 },
  progressFill: { height: 6, backgroundColor: '#16a34a', borderRadius: 3 },
  notice: { flexDirection: 'row', gap: 8, borderRadius: 12, padding: 12, marginTop: 12, alignItems: 'flex-start' },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 19, fontWeight: '500' },
  payoutBtn: { flexDirection: 'row', gap: 8, backgroundColor: '#16a34a', borderRadius: 12, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  payoutBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },

  adminPanel: { marginHorizontal: 16, marginBottom: 12, backgroundColor: '#fffbf7', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: '#FF800033' },
  adminPanelRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 12 },
  adminPanelTitle: { fontSize: 13, fontWeight: '700', color: '#FF8000' },
  adminStats: { flexDirection: 'row', justifyContent: 'space-between' },
  adminStat: { alignItems: 'center', flex: 1 },
  adminStatVal: { fontSize: 14, fontWeight: '700', color: '#111827' },
  adminStatLabel: { fontSize: 10, color: '#9ca3af', marginTop: 2, textAlign: 'center' },

  tabs: { flexDirection: 'row', marginHorizontal: 16, backgroundColor: '#eceef1', borderRadius: 10, padding: 4, marginBottom: 12 },
  tab: { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 8 },
  tabActive: { backgroundColor: '#fff' },
  tabInner: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  tabText: { fontSize: 12, color: '#6b7280', fontWeight: '500' },
  tabTextActive: { color: '#FF8000', fontWeight: '700' },
  tabBadge: { backgroundColor: '#FF8000', borderRadius: 8, minWidth: 16, height: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  tabBadgeText: { fontSize: 9, color: '#fff', fontWeight: '700' },

  section: { paddingHorizontal: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 8 },
  avatar: { width: 42, height: 42, borderRadius: 21, backgroundColor: '#f3f4f6', alignItems: 'center', justifyContent: 'center' },
  avatarAdmin: { width: 42, height: 42, borderRadius: 21, backgroundColor: '#fff7ed', alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 13, fontWeight: '700', color: '#6b7280' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rowTitle: { fontSize: 14, fontWeight: '600', color: '#111827' },
  rowSub: { fontSize: 12, color: '#6b7280', marginTop: 2 },
  adminBadge: { backgroundColor: '#ecfdf5', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  adminBadgeText: { fontSize: 10, color: '#1D9E75', fontWeight: '700' },
  chip: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
  chipText: { fontSize: 11, fontWeight: '700' },
  empty: { textAlign: 'center', color: '#9ca3af', paddingVertical: 28, fontSize: 14, paddingHorizontal: 12 },

  payoutCard: { backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 8 },
  payoutAmount: { fontSize: 15, fontWeight: '800', color: '#16a34a' },
  payoutStatus: { fontSize: 12.5, fontWeight: '700', marginTop: 6 },
  decideRow: { flexDirection: 'row', gap: 10, marginTop: 12 },
  decideBtn: { flex: 1, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  roundBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  rejectBtn: { backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fca5a5' },
  approveBtn: { backgroundColor: '#FF8000' },

  contributeBtn: { position: 'absolute', left: 16, right: 16, backgroundColor: '#FF8000', borderRadius: 14, paddingVertical: 12, alignItems: 'center', elevation: 4, shadowColor: '#FF8000', shadowOpacity: 0.35, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } },
  contributeBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  contributeBtnSub: { color: 'rgba(255,255,255,0.9)', fontSize: 11.5, marginTop: 1 },

  dialogBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  dialog: { backgroundColor: '#fff', borderRadius: 18, padding: 20 },
  dialogTitle: { fontSize: 17, fontWeight: '700', color: '#111', marginBottom: 4 },
  dialogInput: { borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 12, padding: 12, minHeight: 70, marginTop: 12, fontSize: 14, color: '#111', textAlignVertical: 'top' },
});
