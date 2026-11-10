import type { CyclePeriod, PayoutRequest, PayoutRequestStatus, Standing, SusuGroup } from '../types/susu';

export const money = (n: any) => `GH₵ ${(Number(n) || 0).toFixed(2)}`;

export const shortDate = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};

/** "6 months", "1 week" */
export function durationLabel(cycles: number, period: CyclePeriod) {
  const unit = period === 'weekly' ? 'week' : 'month';
  return `${cycles} ${unit}${cycles === 1 ? '' : 's'}`;
}

/** "Monthly contribution" style label for one cycle. */
export const cycleWord = (period: CyclePeriod) => (period === 'weekly' ? 'week' : 'month');

export function groupCycles(g: SusuGroup) {
  return g.duration_cycles > 0 ? g.duration_cycles : g.max_members;
}

/** One line telling the member where they stand, and when they would default. */
export function standingMessage(st: Standing, g: SusuGroup): { text: string; tone: 'info' | 'ok' | 'warn' | 'bad' } {
  switch (st.contribute_state) {
    case 'not_started':
      return { text: 'Contributions start when the group is full.', tone: 'info' };
    case 'defaulted':
      return {
        text: `You missed the cycle ${st.defaulted_cycle} deadline, so you are in default. You can't contribute or request a payout for this group. Contact MySokoApp support.`,
        tone: 'bad',
      };
    case 'payable':
      return {
        text: `Pay cycle ${st.next_cycle} by ${shortDate(st.next_due_at)}. After ${shortDate(st.next_deadline_at)} you will be in default.`,
        tone: 'warn',
      };
    case 'waiting':
      return {
        text: `You're up to date. Cycle ${st.next_cycle} opens on ${shortDate(st.next_opens_at)} and must be paid by ${shortDate(st.next_due_at)}.`,
        tone: 'ok',
      };
    case 'all_paid':
      if (st.payout_state === 'eligible') return { text: 'All contributions paid. You can now request your payout.', tone: 'ok' };
      if (st.payout_state === 'requested') return { text: 'All contributions paid. Your payout request is being processed.', tone: 'ok' };
      if (st.payout_state === 'paid') return { text: 'Your savings have been paid out. Well done!', tone: 'ok' };
      return { text: `All contributions paid. Request your payout from ${shortDate(st.payout_available_from || g.end_date)}.`, tone: 'ok' };
  }
  return { text: '', tone: 'info' };
}

export const PAYOUT_STATUS: Record<PayoutRequestStatus, { label: string; color: string }> = {
  pending_group_admin: { label: 'Waiting for group admin', color: '#d97706' },
  pending_platform: { label: 'Waiting for MySokoApp', color: '#2563eb' },
  approved: { label: 'Approved, payment in progress', color: '#2563eb' },
  paid: { label: 'Paid', color: '#16a34a' },
  rejected: { label: 'Rejected', color: '#dc2626' },
};

export function payoutDestination(r: PayoutRequest) {
  if (r.method === 'momo') return `${r.momo_network} MoMo · ${r.momo_number}`;
  return `${r.bank_name} · ${r.bank_account_number}`;
}
