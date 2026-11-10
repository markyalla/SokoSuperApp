package models

import (
	"time"

	"github.com/google/uuid"
)

// SokoSusu is a fixed-term group savings plan:
//   - A group has a contribution amount, a frequency (weekly/monthly) and a
//     duration in cycles. Its clock starts when the group is full (or when an
//     admin starts it early).
//   - Each cycle can be paid any time while it is open, plus GraceDays after
//     it closes. Payment goes through Paystack.
//   - A member who misses a deadline is "defaulted": no more contributions and
//     no payout request.
//   - After the last cycle closes, a fully paid member requests their savings;
//     the group admin approves, then a MySokoApp admin approves and pays.

const (
	SusuGroupForming   = "forming"
	SusuGroupActive    = "active"
	SusuGroupCompleted = "completed"

	SusuMemberActive    = "active"
	SusuMemberDefaulted = "defaulted"

	SusuContributionPending   = "pending"
	SusuContributionPaid      = "paid"
	SusuContributionFailed    = "failed"
	SusuContributionDuplicate = "duplicate" // paid twice for one cycle — needs a refund

	SusuPayoutPendingGroupAdmin = "pending_group_admin"
	SusuPayoutPendingPlatform   = "pending_platform"
	SusuPayoutApproved          = "approved" // approved by MySokoApp, transfer not yet recorded
	SusuPayoutPaid              = "paid"
	SusuPayoutRejected          = "rejected"

	SusuDefaultGraceDays = 3
)

type SusuGroup struct {
	ID                 uuid.UUID          `gorm:"type:uuid;primaryKey;default:uuid_generate_v4()" json:"id"`
	Name               string             `gorm:"size:150;not null" json:"name"`
	ContributionAmount float64            `gorm:"type:decimal(18,2);not null" json:"contribution_amount"`
	CyclePeriod        string             `gorm:"default:'monthly'" json:"cycle_period"`
	MaxMembers         int                `json:"max_members"`
	DurationCycles     int                `gorm:"default:0" json:"duration_cycles"` // 0 on legacy rows → treated as MaxMembers
	GraceDays          int                `gorm:"default:3" json:"grace_days"`
	Status             string             `gorm:"default:'forming'" json:"status"`
	StartDate          *time.Time         `json:"start_date"`
	EndDate            *time.Time         `json:"end_date"`
	CompletedAt        *time.Time         `json:"completed_at"`
	CreatedAt          time.Time          `json:"created_at"`
	Contributions      []SusuContribution `gorm:"foreignKey:GroupID" json:"-"`
	Payouts            []SusuPayout       `gorm:"foreignKey:GroupID" json:"-"`
}

// Cycles is the number of contribution cycles the group runs for.
func (g SusuGroup) Cycles() int {
	if g.DurationCycles > 0 {
		return g.DurationCycles
	}
	if g.MaxMembers > 0 {
		return g.MaxMembers
	}
	return 1
}

// Grace is the number of days after a cycle closes that payment is still accepted.
func (g SusuGroup) Grace() int {
	if g.GraceDays > 0 {
		return g.GraceDays
	}
	return SusuDefaultGraceDays
}

type SusuMember struct {
	GroupID        uuid.UUID  `gorm:"type:uuid;primaryKey" json:"group_id"`
	UserID         uuid.UUID  `gorm:"type:uuid;primaryKey" json:"user_id"`
	JoinedAt       time.Time  `json:"joined_at"`
	IsAdmin        bool       `gorm:"default:false" json:"is_admin"`
	Position       int        `json:"position"`
	Status         string     `gorm:"size:20;default:'active'" json:"status"`
	DefaultedCycle int        `gorm:"default:0" json:"defaulted_cycle"`
	DefaultedAt    *time.Time `json:"defaulted_at"`
}

type SusuContribution struct {
	ID                uuid.UUID  `gorm:"type:uuid;primaryKey;default:uuid_generate_v4()" json:"id"`
	GroupID           uuid.UUID  `gorm:"type:uuid;not null;index" json:"group_id"`
	UserID            uuid.UUID  `gorm:"type:uuid;not null;index" json:"user_id"`
	Amount            float64    `gorm:"type:decimal(18,2);not null" json:"amount"`
	TransactionID     uuid.UUID  `gorm:"type:uuid" json:"transaction_id,omitempty"`
	CycleNumber       int        `gorm:"not null" json:"cycle_number"`
	Status            string     `gorm:"size:20;default:'pending'" json:"status"`
	PaystackReference *string    `gorm:"size:100;uniqueIndex" json:"paystack_reference,omitempty"`
	PaidAt            *time.Time `json:"paid_at"`
	IsLate            bool       `gorm:"default:false" json:"is_late"` // paid after the cycle closed, within grace
	CreatedAt         time.Time  `gorm:"default:now()" json:"created_at"`
}

// SusuPayout is a completed transfer to a member (history).
type SusuPayout struct {
	ID            uuid.UUID  `gorm:"type:uuid;primaryKey;default:uuid_generate_v4()" json:"id"`
	GroupID       uuid.UUID  `gorm:"type:uuid;not null" json:"group_id"`
	UserID        uuid.UUID  `gorm:"type:uuid;not null" json:"user_id"`
	Amount        float64    `gorm:"type:decimal(18,2);not null" json:"amount"`
	TransactionID uuid.UUID  `gorm:"type:uuid" json:"transaction_id,omitempty"`
	PayoutDate    time.Time  `gorm:"default:now()" json:"payout_date"`
	CycleNumber   int        `gorm:"not null" json:"cycle_number"`
	RequestID     *uuid.UUID `gorm:"type:uuid" json:"request_id,omitempty"`
	Method        string     `gorm:"size:10" json:"method,omitempty"`
	TransferRef   string     `gorm:"size:120" json:"transfer_reference,omitempty"`
}

// SusuPayoutRequest is a member's end-of-term withdrawal request and its
// two-step approval (group admin, then MySokoApp admin).
type SusuPayoutRequest struct {
	ID      uuid.UUID `gorm:"type:uuid;primaryKey;default:uuid_generate_v4()" json:"id"`
	GroupID uuid.UUID `gorm:"type:uuid;not null;index" json:"group_id"`
	UserID  uuid.UUID `gorm:"type:uuid;not null;index" json:"user_id"`
	Amount  float64   `gorm:"type:decimal(18,2);not null" json:"amount"`

	Method            string `gorm:"size:10;not null" json:"method"` // momo | bank
	MomoNetwork       string `gorm:"size:20" json:"momo_network,omitempty"`
	MomoNumber        string `gorm:"size:20" json:"momo_number,omitempty"`
	AccountName       string `gorm:"size:150;not null" json:"account_name"`
	BankName          string `gorm:"size:120" json:"bank_name,omitempty"`
	BankAccountNumber string `gorm:"size:40" json:"bank_account_number,omitempty"`
	BankBranch        string `gorm:"size:120" json:"bank_branch,omitempty"`

	Status          string     `gorm:"size:30;not null;default:'pending_group_admin';index" json:"status"`
	GroupAdminID    *uuid.UUID `gorm:"type:uuid" json:"group_admin_id,omitempty"`
	GroupApprovedAt *time.Time `json:"group_approved_at"`
	PlatformAdminID *uuid.UUID `gorm:"type:uuid" json:"platform_admin_id,omitempty"`
	PlatformAt      *time.Time `json:"platform_approved_at"`
	RejectedBy      string     `gorm:"size:20" json:"rejected_by,omitempty"` // group_admin | platform
	RejectionReason string     `gorm:"size:300" json:"rejection_reason,omitempty"`
	TransferRef     string     `gorm:"size:120" json:"transfer_reference,omitempty"`
	PaidAt          *time.Time `json:"paid_at"`
	CreatedAt       time.Time  `gorm:"autoCreateTime" json:"created_at"`
	UpdatedAt       time.Time  `gorm:"autoUpdateTime" json:"updated_at"`
}

// SusuJoinRequest tracks a user's request to join a group pending admin approval.
type SusuJoinRequest struct {
	ID        uuid.UUID `gorm:"type:uuid;primaryKey;default:uuid_generate_v4()" json:"id"`
	GroupID   uuid.UUID `gorm:"type:uuid;not null;index" json:"group_id"`
	UserID    uuid.UUID `gorm:"type:uuid;not null" json:"user_id"`
	Status    string    `gorm:"default:'pending'" json:"status"`
	CreatedAt time.Time `gorm:"default:now()" json:"created_at"`
}
