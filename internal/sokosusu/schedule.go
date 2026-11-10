package sokosusu

import (
	"time"

	"sokoapp/internal/models"
)

// Schedule is the contribution calendar of a started group.
//
// Cycle k (1-based) opens at Open(k) and closes at Due(k) = Open(k+1).
// A member may pay cycle k any time from Open(k) until Deadline(k), which is
// Due(k) plus the grace days. Missing a deadline is a default.
// The group's term ends at End() = Due(last cycle); payouts can be requested
// from then on by fully paid members.
//
// Months are added with clamping (31 Jan + 1 month = 28/29 Feb), the same as
// SokoWeb's Python copy of this logic, so both always show the same dates.
type Schedule struct {
	Start     time.Time
	Period    string // weekly | monthly
	Cycles    int
	GraceDays int
}

func ScheduleFor(g models.SusuGroup) (Schedule, bool) {
	if g.StartDate == nil {
		return Schedule{}, false
	}
	return Schedule{Start: g.StartDate.UTC(), Period: g.CyclePeriod, Cycles: g.Cycles(), GraceDays: g.Grace()}, true
}

// addMonthsClamped adds n months, clamping the day to the target month's length.
func addMonthsClamped(t time.Time, n int) time.Time {
	y, m, d := t.Date()
	first := time.Date(y, m+time.Month(n), 1, t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), t.Location())
	last := first.AddDate(0, 1, -1).Day()
	if d > last {
		d = last
	}
	return time.Date(first.Year(), first.Month(), d, t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), t.Location())
}

// boundary returns the start of cycle n+1 (n periods after Start).
func (s Schedule) boundary(n int) time.Time {
	if s.Period == "weekly" {
		return s.Start.AddDate(0, 0, 7*n)
	}
	return addMonthsClamped(s.Start, n)
}

func (s Schedule) Open(k int) time.Time     { return s.boundary(k - 1) }
func (s Schedule) Due(k int) time.Time      { return s.boundary(k) }
func (s Schedule) Deadline(k int) time.Time { return s.Due(k).AddDate(0, 0, s.GraceDays) }
func (s Schedule) End() time.Time           { return s.Due(s.Cycles) }

// CurrentCycle is the cycle open at now: 0 before the start, Cycles+1 after
// the last cycle has closed.
func (s Schedule) CurrentCycle(now time.Time) int {
	if now.Before(s.Start) {
		return 0
	}
	for k := 1; k <= s.Cycles; k++ {
		if now.Before(s.Due(k)) {
			return k
		}
	}
	return s.Cycles + 1
}

// FirstMissed returns the first cycle whose deadline has passed unpaid, or 0.
func (s Schedule) FirstMissed(paid map[int]bool, now time.Time) int {
	for k := 1; k <= s.Cycles; k++ {
		if now.After(s.Deadline(k)) && !paid[k] {
			return k
		}
	}
	return 0
}

// NextPayable returns the oldest unpaid cycle that is open (or still in its
// grace period), or 0 when nothing can be paid right now.
func (s Schedule) NextPayable(paid map[int]bool, now time.Time) int {
	for k := 1; k <= s.Cycles; k++ {
		if paid[k] {
			continue
		}
		if now.Before(s.Open(k)) || now.After(s.Deadline(k)) {
			return 0
		}
		return k
	}
	return 0
}

// NextUnpaid returns the oldest unpaid cycle regardless of whether it is open
// yet (used to tell members when their next payment is due), or 0.
func (s Schedule) NextUnpaid(paid map[int]bool) int {
	for k := 1; k <= s.Cycles; k++ {
		if !paid[k] {
			return k
		}
	}
	return 0
}

// AllPaid reports whether every cycle has a paid contribution.
func (s Schedule) AllPaid(paid map[int]bool) bool {
	return s.NextUnpaid(paid) == 0
}

// Finished reports whether the last deadline has passed: every member is now
// either fully paid or defaulted, and the group can be marked completed.
func (s Schedule) Finished(now time.Time) bool {
	return now.After(s.Deadline(s.Cycles))
}

// CycleInfo is one row of a schedule as sent to clients.
type CycleInfo struct {
	Cycle      int       `json:"cycle"`
	OpensAt    time.Time `json:"opens_at"`
	DueAt      time.Time `json:"due_at"`
	DeadlineAt time.Time `json:"deadline_at"`
}

func (s Schedule) Rows() []CycleInfo {
	rows := make([]CycleInfo, 0, s.Cycles)
	for k := 1; k <= s.Cycles; k++ {
		rows = append(rows, CycleInfo{Cycle: k, OpensAt: s.Open(k), DueAt: s.Due(k), DeadlineAt: s.Deadline(k)})
	}
	return rows
}
