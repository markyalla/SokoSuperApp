package sokosusu

import (
	"fmt"
	"log"
	"time"

	"sokoapp/internal/audit"
	"sokoapp/internal/models"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Contribute states sent to the app (it builds the wording from these + dates).
const (
	ContribNotStarted = "not_started" // group still forming
	ContribPayable    = "payable"     // a cycle can be paid now
	ContribWaiting    = "waiting"     // up to date; next cycle not open yet
	ContribAllPaid    = "all_paid"    // every cycle paid
	ContribDefaulted  = "defaulted"
)

// Payout states sent to the app.
const (
	PayoutNotYet     = "not_yet"   // term not over or contributions outstanding
	PayoutEligible   = "eligible"  // can request now
	PayoutRequested  = "requested" // a request is in progress
	PayoutPaid       = "paid"
	PayoutIneligible = "ineligible" // defaulted
)

// Standing is one member's position in a group.
type Standing struct {
	Status         string     `json:"status"` // active | defaulted
	DefaultedCycle int        `json:"defaulted_cycle,omitempty"`
	PaidCycles     []int      `json:"paid_cycles"`
	LateCycles     []int      `json:"late_cycles"`
	TotalPaid      float64    `json:"total_paid"`
	CyclesTotal    int        `json:"cycles_total"`
	NextCycle      int        `json:"next_cycle,omitempty"`
	NextOpensAt    *time.Time `json:"next_opens_at,omitempty"`
	NextDueAt      *time.Time `json:"next_due_at,omitempty"`
	NextDeadlineAt *time.Time `json:"next_deadline_at,omitempty"`
	ContribState   string     `json:"contribute_state"`
	PayoutState    string     `json:"payout_state"`
	PayoutFrom     *time.Time `json:"payout_available_from,omitempty"`
}

type memberPayments struct {
	paid  map[int]bool
	late  map[int]bool
	total float64
}

// loadPayments returns paid cycles and totals per member of a group.
func loadPayments(db *gorm.DB, groupID uuid.UUID) map[uuid.UUID]*memberPayments {
	var rows []models.SusuContribution
	db.Where("group_id = ? AND status = ?", groupID, models.SusuContributionPaid).Find(&rows)
	out := map[uuid.UUID]*memberPayments{}
	for _, r := range rows {
		mp := out[r.UserID]
		if mp == nil {
			mp = &memberPayments{paid: map[int]bool{}, late: map[int]bool{}}
			out[r.UserID] = mp
		}
		mp.paid[r.CycleNumber] = true
		if r.IsLate {
			mp.late[r.CycleNumber] = true
		}
		mp.total += r.Amount
	}
	return out
}

func sortedKeys(m map[int]bool) []int {
	out := []int{}
	for k := 1; k <= 1000 && len(out) < len(m); k++ {
		if m[k] {
			out = append(out, k)
		}
	}
	return out
}

// computeStanding is pure: everything comes from its arguments.
func computeStanding(g models.SusuGroup, m models.SusuMember, mp *memberPayments, latestReq *models.SusuPayoutRequest, now time.Time) Standing {
	if mp == nil {
		mp = &memberPayments{paid: map[int]bool{}, late: map[int]bool{}}
	}
	st := Standing{
		Status:         m.Status,
		DefaultedCycle: m.DefaultedCycle,
		PaidCycles:     sortedKeys(mp.paid),
		LateCycles:     sortedKeys(mp.late),
		TotalPaid:      mp.total,
		CyclesTotal:    g.Cycles(),
		PayoutState:    PayoutNotYet,
	}
	if st.Status == "" {
		st.Status = models.SusuMemberActive
	}

	sched, started := ScheduleFor(g)
	if !started {
		st.ContribState = ContribNotStarted
		return st
	}
	end := sched.End()
	st.PayoutFrom = &end

	if latestReq != nil && latestReq.Status != models.SusuPayoutRejected {
		if latestReq.Status == models.SusuPayoutPaid {
			st.PayoutState = PayoutPaid
		} else {
			st.PayoutState = PayoutRequested
		}
	}

	if st.Status == models.SusuMemberDefaulted {
		st.ContribState = ContribDefaulted
		if st.PayoutState == PayoutNotYet {
			st.PayoutState = PayoutIneligible
		}
		return st
	}

	if next := sched.NextUnpaid(mp.paid); next > 0 {
		st.NextCycle = next
		o, d, dl := sched.Open(next), sched.Due(next), sched.Deadline(next)
		st.NextOpensAt, st.NextDueAt, st.NextDeadlineAt = &o, &d, &dl
		if sched.NextPayable(mp.paid, now) > 0 {
			st.ContribState = ContribPayable
		} else {
			st.ContribState = ContribWaiting
		}
		return st
	}

	st.ContribState = ContribAllPaid
	if st.PayoutState == PayoutNotYet && !now.Before(end) {
		st.PayoutState = PayoutEligible
	}
	return st
}

// startGroup puts a forming group on the clock from now.
func startGroup(tx *gorm.DB, g *models.SusuGroup, now time.Time) error {
	start := now.UTC()
	g.Status = models.SusuGroupActive
	g.StartDate = &start
	if g.DurationCycles <= 0 {
		g.DurationCycles = g.Cycles()
	}
	if g.GraceDays <= 0 {
		g.GraceDays = models.SusuDefaultGraceDays
	}
	sched, _ := ScheduleFor(*g)
	end := sched.End()
	g.EndDate = &end
	if err := tx.Model(g).Updates(map[string]any{
		"status":          g.Status,
		"start_date":      g.StartDate,
		"end_date":        g.EndDate,
		"duration_cycles": g.DurationCycles,
		"grace_days":      g.GraceDays,
	}).Error; err != nil {
		return err
	}
	// Nobody else can join a running group.
	return tx.Model(&models.SusuJoinRequest{}).
		Where("group_id = ? AND status = ?", g.ID, "pending").
		Update("status", "rejected").Error
}

// refreshGroup applies the rules that depend only on time: members who passed
// a deadline unpaid are marked defaulted, and a group whose last deadline has
// passed is marked completed. Safe to call on every read.
func refreshGroup(db, accountDB *gorm.DB, g *models.SusuGroup, now time.Time) {
	if g.Status != models.SusuGroupActive {
		return
	}
	sched, ok := ScheduleFor(*g)
	if !ok {
		return
	}
	var members []models.SusuMember
	db.Where("group_id = ? AND (status = ? OR status IS NULL OR status = '')", g.ID, models.SusuMemberActive).Find(&members)
	payments := loadPayments(db, g.ID)
	for _, m := range members {
		mp := payments[m.UserID]
		paid := map[int]bool{}
		if mp != nil {
			paid = mp.paid
		}
		if missed := sched.FirstMissed(paid, now); missed > 0 {
			t := now
			res := db.Model(&models.SusuMember{}).
				Where("group_id = ? AND user_id = ? AND (status = ? OR status IS NULL OR status = '')", m.GroupID, m.UserID, models.SusuMemberActive).
				Updates(map[string]any{"status": models.SusuMemberDefaulted, "defaulted_cycle": missed, "defaulted_at": &t})
			if res.Error == nil && res.RowsAffected > 0 && accountDB != nil {
				uid := m.UserID
				gid := g.ID
				audit.Log(accountDB, audit.Entry{
					Category:   audit.CategoryAdminAction,
					Severity:   audit.SeverityWarning,
					UserID:     &uid,
					Action:     "susu_member_defaulted",
					EntityType: "susu_group",
					EntityID:   &gid,
					Message:    fmt.Sprintf("Member missed the cycle %d deadline (%s) in susu group %q", missed, sched.Deadline(missed).Format("2 Jan 2006"), g.Name),
				})
			}
		}
	}
	if sched.Finished(now) {
		t := now
		if db.Model(g).Where("status = ?", models.SusuGroupActive).
			Updates(map[string]any{"status": models.SusuGroupCompleted, "completed_at": &t}).Error == nil {
			g.Status = models.SusuGroupCompleted
			g.CompletedAt = &t
		}
	}
}

// Sweep refreshes every active group.
func Sweep(db, accountDB *gorm.DB, now time.Time) {
	var groups []models.SusuGroup
	if err := db.Where("status = ? AND start_date IS NOT NULL", models.SusuGroupActive).Find(&groups).Error; err != nil {
		log.Printf("[susu] sweep: %v", err)
		return
	}
	for i := range groups {
		refreshGroup(db, accountDB, &groups[i], now)
	}
}

// StartSweeper marks defaults and completions in the background so SokoWeb,
// which reads the database directly, always sees current statuses.
func StartSweeper(db, accountDB *gorm.DB) {
	go func() {
		Sweep(db, accountDB, time.Now())
		t := time.NewTicker(15 * time.Minute)
		defer t.Stop()
		for range t.C {
			Sweep(db, accountDB, time.Now())
		}
	}()
	log.Println("SusuSweeper: started (every 15m)")
}

// latestRequests returns each member's most recent payout request in a group.
func latestRequests(db *gorm.DB, groupID uuid.UUID) map[uuid.UUID]*models.SusuPayoutRequest {
	var reqs []models.SusuPayoutRequest
	db.Where("group_id = ?", groupID).Order("created_at asc").Find(&reqs)
	out := map[uuid.UUID]*models.SusuPayoutRequest{}
	for i := range reqs {
		out[reqs[i].UserID] = &reqs[i]
	}
	return out
}
