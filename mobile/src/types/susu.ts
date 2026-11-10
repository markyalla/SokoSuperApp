// Contracts for the SokoSusu API (sokoApp/internal/sokosusu).

export type CyclePeriod = 'weekly' | 'monthly';
export type GroupStatus = 'forming' | 'active' | 'completed';

export interface SusuGroup {
  id: string;
  name: string;
  contribution_amount: number;
  cycle_period: CyclePeriod;
  max_members: number;
  duration_cycles: number;
  grace_days: number;
  status: GroupStatus;
  start_date?: string | null;
  end_date?: string | null;
  completed_at?: string | null;
  created_at: string;
  is_admin?: boolean;
  my_role?: 'admin' | 'member' | 'pending' | 'none';
}

export type ContributeState = 'not_started' | 'payable' | 'waiting' | 'all_paid' | 'defaulted';
export type PayoutState = 'not_yet' | 'eligible' | 'requested' | 'paid' | 'ineligible';

export interface Standing {
  status: 'active' | 'defaulted';
  defaulted_cycle?: number;
  paid_cycles: number[];
  late_cycles: number[];
  total_paid: number;
  cycles_total: number;
  next_cycle?: number;
  next_opens_at?: string;
  next_due_at?: string;
  next_deadline_at?: string;
  contribute_state: ContributeState;
  payout_state: PayoutState;
  payout_available_from?: string;
}

export interface SusuMember {
  group_id: string;
  user_id: string;
  joined_at: string;
  is_admin: boolean;
  position: number;
  status: 'active' | 'defaulted';
  defaulted_cycle: number;
  defaulted_at?: string | null;
  full_name?: string;
  phone_number?: string;
  standing: Standing;
}

export interface SusuContribution {
  id: string;
  group_id: string;
  user_id: string;
  amount: number;
  cycle_number: number;
  status: 'pending' | 'paid' | 'failed' | 'duplicate';
  paid_at?: string | null;
  is_late: boolean;
  created_at: string;
  group_name?: string;
}

export interface SusuPayout {
  id: string;
  group_id: string;
  user_id: string;
  amount: number;
  cycle_number: number;
  payout_date: string;
  method?: string;
  transfer_reference?: string;
}

export type PayoutRequestStatus = 'pending_group_admin' | 'pending_platform' | 'approved' | 'paid' | 'rejected';

export interface PayoutRequest {
  id: string;
  group_id: string;
  user_id: string;
  amount: number;
  method: 'momo' | 'bank';
  momo_network?: string;
  momo_number?: string;
  account_name: string;
  bank_name?: string;
  bank_account_number?: string;
  bank_branch?: string;
  status: PayoutRequestStatus;
  rejected_by?: 'group_admin' | 'platform';
  rejection_reason?: string;
  transfer_reference?: string;
  paid_at?: string | null;
  created_at: string;
  full_name?: string;
  group_name?: string;
}

export interface PayoutRequestInput {
  method: 'momo' | 'bank';
  momo_network?: string;
  momo_number?: string;
  account_name: string;
  bank_name?: string;
  bank_account_number?: string;
  bank_branch?: string;
}

export interface CycleInfo {
  cycle: number;
  opens_at: string;
  due_at: string;
  deadline_at: string;
}

export interface CreateGroupRequest {
  name: string;
  contribution_amount: number;
  cycle_period: CyclePeriod;
  max_members: number;
  duration_cycles: number;
}

export interface GroupDetailResponse {
  group: SusuGroup;
  members: SusuMember[];
  member_count: number;
  my_position: number;
  is_admin: boolean;
  pending_request_count: number;
  me: Standing;
  payout_requests: PayoutRequest[];
  cycles_total: number;
  defaulted_count: number;
  up_to_date_count: number;
  collected_total: number;
  schedule: CycleInfo[];
  current_cycle: number;
}

export interface SusuJoinRequest {
  id: string;
  group_id: string;
  user_id: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  full_name?: string;
}

export interface DiscoverGroup extends SusuGroup {
  my_request_status: 'none' | 'pending' | 'approved' | 'rejected' | 'member';
}

export interface InitializeContributionResponse {
  contribution_id: string;
  reference: string;
  checkout_url: string;
  cycle_number: number;
  amount: number;
  due_at: string;
  deadline_at: string;
}

export interface MySusuResponse {
  summary: {
    total_saved: number;
    paid_out: number;
    active_groups: number;
    completed_groups: number;
    defaulted_groups: number;
    pending_payouts: number;
  };
  groups: { group: SusuGroup; is_admin: boolean; standing: Standing }[];
  contributions: SusuContribution[];
  payout_requests: PayoutRequest[];
}
