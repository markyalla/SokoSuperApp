package sokosusu

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"sokoapp/internal/models"

	"github.com/google/uuid"
)

func d(s string) time.Time {
	t, err := time.Parse("2006-01-02 15:04", s)
	if err != nil {
		panic(err)
	}
	return t.UTC()
}

func monthly(start string, cycles int) Schedule {
	return Schedule{Start: d(start), Period: "monthly", Cycles: cycles, GraceDays: 3}
}

func TestMonthlyScheduleClampsMonthEnds(t *testing.T) {
	s := monthly("2027-01-31 09:00", 3)
	want := []string{"2027-02-28 09:00", "2027-03-31 09:00", "2027-04-30 09:00"}
	for k := 1; k <= 3; k++ {
		if got := s.Due(k); !got.Equal(d(want[k-1])) {
			t.Fatalf("Due(%d) = %s, want %s", k, got, want[k-1])
		}
	}
	if !s.End().Equal(d("2027-04-30 09:00")) {
		t.Fatalf("End = %s", s.End())
	}
	if !s.Deadline(1).Equal(d("2027-03-03 09:00")) {
		t.Fatalf("Deadline(1) = %s", s.Deadline(1))
	}
}

func TestWeeklySchedule(t *testing.T) {
	s := Schedule{Start: d("2026-11-10 08:00"), Period: "weekly", Cycles: 4, GraceDays: 3}
	if !s.Open(2).Equal(d("2026-11-17 08:00")) || !s.Due(4).Equal(d("2026-12-08 08:00")) {
		t.Fatalf("weekly dates wrong: open2=%s due4=%s", s.Open(2), s.Due(4))
	}
}

func TestCurrentCycle(t *testing.T) {
	s := monthly("2026-11-10 08:00", 3)
	cases := map[string]int{
		"2026-11-09 08:00": 0,
		"2026-11-10 08:00": 1,
		"2026-12-10 07:59": 1,
		"2026-12-10 08:00": 2,
		"2027-02-10 08:00": 4, // after the last cycle closed
	}
	for at, want := range cases {
		if got := s.CurrentCycle(d(at)); got != want {
			t.Fatalf("CurrentCycle(%s) = %d, want %d", at, got, want)
		}
	}
}

func TestDefaultAndPayableRules(t *testing.T) {
	s := monthly("2026-11-10 08:00", 3)
	none := map[int]bool{}

	// Cycle 1 is payable from day one, through the grace period.
	if k := s.NextPayable(none, d("2026-11-10 09:00")); k != 1 {
		t.Fatalf("NextPayable at start = %d", k)
	}
	if k := s.NextPayable(none, d("2026-12-12 08:00")); k != 1 { // in grace for cycle 1
		t.Fatalf("NextPayable in grace = %d", k)
	}
	if m := s.FirstMissed(none, d("2026-12-13 08:00")); m != 0 { // exactly at the deadline
		t.Fatalf("FirstMissed at deadline = %d", m)
	}
	if m := s.FirstMissed(none, d("2026-12-13 08:01")); m != 1 {
		t.Fatalf("FirstMissed after deadline = %d", m)
	}
	if k := s.NextPayable(none, d("2026-12-13 08:01")); k != 0 {
		t.Fatalf("NextPayable after missing cycle 1 = %d, want 0", k)
	}

	// Paid cycle 1: cycle 2 opens on 10 Dec, not before — no prepaying.
	paid1 := map[int]bool{1: true}
	if k := s.NextPayable(paid1, d("2026-12-01 08:00")); k != 0 {
		t.Fatalf("prepay allowed: %d", k)
	}
	if k := s.NextPayable(paid1, d("2026-12-10 08:00")); k != 2 {
		t.Fatalf("NextPayable cycle 2 = %d", k)
	}

	all := map[int]bool{1: true, 2: true, 3: true}
	if !s.AllPaid(all) || s.FirstMissed(all, d("2030-01-01 00:00")) != 0 {
		t.Fatal("fully paid member treated as missing")
	}
	if !s.Finished(d("2027-02-13 08:01")) || s.Finished(d("2027-02-13 08:00")) {
		t.Fatal("Finished boundary wrong")
	}
}

func group(start string, cycles int) models.SusuGroup {
	st := d(start)
	return models.SusuGroup{ID: uuid.New(), Name: "Test", ContributionAmount: 100, CyclePeriod: "monthly", MaxMembers: 5, DurationCycles: cycles, GraceDays: 3, Status: models.SusuGroupActive, StartDate: &st}
}

func pay(cycles ...int) *memberPayments {
	mp := &memberPayments{paid: map[int]bool{}, late: map[int]bool{}}
	for _, c := range cycles {
		mp.paid[c] = true
		mp.total += 100
	}
	return mp
}

func TestComputeStanding(t *testing.T) {
	g := group("2026-11-10 08:00", 3)
	active := models.SusuMember{Status: models.SusuMemberActive}

	forming := g
	forming.StartDate = nil
	forming.Status = models.SusuGroupForming
	if st := computeStanding(forming, active, nil, nil, d("2026-11-11 00:00")); st.ContribState != ContribNotStarted {
		t.Fatalf("forming state = %s", st.ContribState)
	}

	st := computeStanding(g, active, pay(1), nil, d("2026-11-20 00:00"))
	if st.ContribState != ContribWaiting || st.NextCycle != 2 || !st.NextDueAt.Equal(d("2027-01-10 08:00")) {
		t.Fatalf("waiting standing wrong: %+v", st)
	}
	if st.TotalPaid != 100 || len(st.PaidCycles) != 1 || st.PayoutState != PayoutNotYet {
		t.Fatalf("totals wrong: %+v", st)
	}

	st = computeStanding(g, active, pay(1), nil, d("2026-12-11 00:00"))
	if st.ContribState != ContribPayable || st.NextCycle != 2 {
		t.Fatalf("payable standing wrong: %+v", st)
	}

	// Fully paid but term not over → not yet; after the end → eligible.
	if st = computeStanding(g, active, pay(1, 2, 3), nil, d("2027-02-01 00:00")); st.ContribState != ContribAllPaid || st.PayoutState != PayoutNotYet {
		t.Fatalf("before end: %+v", st)
	}
	if st = computeStanding(g, active, pay(1, 2, 3), nil, d("2027-02-10 08:00")); st.PayoutState != PayoutEligible {
		t.Fatalf("at end: %+v", st)
	}

	req := &models.SusuPayoutRequest{Status: models.SusuPayoutPendingPlatform}
	if st = computeStanding(g, active, pay(1, 2, 3), req, d("2027-03-01 00:00")); st.PayoutState != PayoutRequested {
		t.Fatalf("requested: %+v", st)
	}
	req.Status = models.SusuPayoutRejected // may request again
	if st = computeStanding(g, active, pay(1, 2, 3), req, d("2027-03-01 00:00")); st.PayoutState != PayoutEligible {
		t.Fatalf("after rejection: %+v", st)
	}
	req.Status = models.SusuPayoutPaid
	if st = computeStanding(g, active, pay(1, 2, 3), req, d("2027-03-01 00:00")); st.PayoutState != PayoutPaid {
		t.Fatalf("paid: %+v", st)
	}

	def := models.SusuMember{Status: models.SusuMemberDefaulted, DefaultedCycle: 2}
	if st = computeStanding(g, def, pay(1), nil, d("2027-03-01 00:00")); st.ContribState != ContribDefaulted || st.PayoutState != PayoutIneligible || st.TotalPaid != 100 {
		t.Fatalf("defaulted: %+v", st)
	}
}

func TestLegacyGroupCycles(t *testing.T) {
	if (models.SusuGroup{MaxMembers: 6}).Cycles() != 6 || (models.SusuGroup{DurationCycles: 4, MaxMembers: 6}).Cycles() != 4 {
		t.Fatal("Cycles fallback wrong")
	}
	if (models.SusuGroup{}).Grace() != models.SusuDefaultGraceDays {
		t.Fatal("Grace fallback wrong")
	}
}

func TestValidatePayoutBody(t *testing.T) {
	ok, msg := validatePayoutBody(PayoutRequestBody{Method: "MoMo", MomoNetwork: "mtn", MomoNumber: "+233 24 123 4567", AccountName: "Ama Mensah"})
	if msg != "" || ok.MomoNumber != "0241234567" || ok.MomoNetwork != "MTN" || ok.Method != "momo" {
		t.Fatalf("momo: %q %+v", msg, ok)
	}
	if _, msg := validatePayoutBody(PayoutRequestBody{Method: "momo", MomoNetwork: "Vodafone", MomoNumber: "0241234567", AccountName: "Ama"}); msg == "" {
		t.Fatal("unknown network accepted")
	}
	if _, msg := validatePayoutBody(PayoutRequestBody{Method: "momo", MomoNetwork: "MTN", MomoNumber: "0301234567", AccountName: "Ama"}); msg == "" {
		t.Fatal("landline accepted as momo")
	}
	ok, msg = validatePayoutBody(PayoutRequestBody{Method: "bank", BankName: "GCB Bank", BankAccountNumber: "1234-5678-9012", AccountName: "Kofi Boateng", MomoNumber: "0241234567"})
	if msg != "" || ok.BankAccountNumber != "123456789012" || ok.MomoNumber != "" {
		t.Fatalf("bank: %q %+v", msg, ok)
	}
	if _, msg := validatePayoutBody(PayoutRequestBody{Method: "bank", BankName: "GCB", BankAccountNumber: "12", AccountName: "Kofi"}); msg == "" {
		t.Fatal("short account accepted")
	}
	if _, msg := validatePayoutBody(PayoutRequestBody{Method: "cash", AccountName: "Kofi"}); msg == "" {
		t.Fatal("unknown method accepted")
	}
	if _, msg := validatePayoutBody(PayoutRequestBody{Method: "momo", MomoNetwork: "MTN", MomoNumber: "0241234567", AccountName: " "}); msg == "" {
		t.Fatal("empty name accepted")
	}
}

func TestToPesewas(t *testing.T) {
	if toPesewas(10.10) != 1010 || toPesewas(200) != 20000 || toPesewas(0.29) != 29 {
		t.Fatal("pesewas conversion drifted")
	}
}

func TestPaystackClient(t *testing.T) {
	var gotInit map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk_test_x" {
			w.WriteHeader(401)
			return
		}
		switch {
		case r.URL.Path == "/transaction/initialize":
			_ = json.NewDecoder(r.Body).Decode(&gotInit)
			w.Write([]byte(`{"status":true,"data":{"authorization_url":"https://checkout.paystack.com/abc"}}`))
		case strings.HasPrefix(r.URL.Path, "/transaction/verify/SK-SUSU-1"):
			w.Write([]byte(`{"status":true,"data":{"status":"success","amount":10000,"paid_at":"2026-11-10T10:00:00Z"}}`))
		default:
			w.Write([]byte(`{"status":false,"message":"Transaction reference not found"}`))
		}
	}))
	defer srv.Close()
	old := paystackBaseURL
	paystackBaseURL = srv.URL
	defer func() { paystackBaseURL = old }()

	t.Setenv("PAYSTACK_SECRET_KEY", "")
	if _, err := paystackInitialize("a@b.c", 100, "SK-SUSU-1", nil); err != errPaystackNotConfigured {
		t.Fatalf("missing key: %v", err)
	}
	t.Setenv("PAYSTACK_SECRET_KEY", "sk_test_x")

	u, err := paystackInitialize("a@b.c", 10000, "SK-SUSU-1", map[string]any{"type": "susu_contribution"})
	if err != nil || u != "https://checkout.paystack.com/abc" {
		t.Fatalf("initialize: %v %q", err, u)
	}
	if gotInit["currency"] != "GHS" || gotInit["amount"].(float64) != 10000 || gotInit["reference"] != "SK-SUSU-1" {
		t.Fatalf("initialize body: %v", gotInit)
	}

	res, err := paystackVerify("SK-SUSU-1")
	if err != nil || res.Status != "success" || res.AmountPesewas != 10000 || !res.PaidAt.Equal(d("2026-11-10 10:00")) {
		t.Fatalf("verify: %v %+v", err, res)
	}
	if _, err := paystackVerify("SK-SUSU-unknown"); err == nil {
		t.Fatal("unknown reference should error")
	}
}
