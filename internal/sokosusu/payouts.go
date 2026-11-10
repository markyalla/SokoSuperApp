package sokosusu

import (
	"net/http"
	"regexp"
	"strings"
	"time"

	"sokoapp/internal/models"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type PayoutRequestBody struct {
	Method            string `json:"method"` // momo | bank
	MomoNetwork       string `json:"momo_network"`
	MomoNumber        string `json:"momo_number"`
	AccountName       string `json:"account_name"`
	BankName          string `json:"bank_name"`
	BankAccountNumber string `json:"bank_account_number"`
	BankBranch        string `json:"bank_branch"`
}

var momoNetworks = map[string]string{"mtn": "MTN", "telecel": "Telecel", "airteltigo": "AirtelTigo"}
var digitsOnly = regexp.MustCompile(`\D`)

// normalizeGhanaMobile accepts 0XXXXXXXXX, 233XXXXXXXXX or +233XXXXXXXXX and
// returns the 10-digit local form, or "" if it isn't a Ghana mobile number.
func normalizeGhanaMobile(s string) string {
	d := digitsOnly.ReplaceAllString(s, "")
	if strings.HasPrefix(d, "233") && len(d) == 12 {
		d = "0" + d[3:]
	}
	if len(d) == 10 && d[0] == '0' && (d[1] == '2' || d[1] == '5') {
		return d
	}
	return ""
}

// validatePayoutBody returns a cleaned copy or a user-facing error message.
func validatePayoutBody(b PayoutRequestBody) (PayoutRequestBody, string) {
	b.Method = strings.ToLower(strings.TrimSpace(b.Method))
	b.AccountName = strings.TrimSpace(b.AccountName)
	if len(b.AccountName) < 3 || len(b.AccountName) > 150 {
		return b, "Enter the full name on the account."
	}
	switch b.Method {
	case "momo":
		net, ok := momoNetworks[strings.ToLower(strings.ReplaceAll(strings.TrimSpace(b.MomoNetwork), " ", ""))]
		if !ok {
			return b, "Choose MTN, Telecel or AirtelTigo."
		}
		num := normalizeGhanaMobile(b.MomoNumber)
		if num == "" {
			return b, "Enter a valid Ghana mobile money number, e.g. 024 123 4567."
		}
		b.MomoNetwork, b.MomoNumber = net, num
		b.BankName, b.BankAccountNumber, b.BankBranch = "", "", ""
	case "bank":
		b.BankName = strings.TrimSpace(b.BankName)
		b.BankBranch = strings.TrimSpace(b.BankBranch)
		acct := digitsOnly.ReplaceAllString(b.BankAccountNumber, "")
		if len(b.BankName) < 2 || len(b.BankName) > 120 {
			return b, "Enter your bank's name."
		}
		if len(acct) < 6 || len(acct) > 20 {
			return b, "Enter a valid bank account number."
		}
		b.BankAccountNumber = acct
		b.MomoNetwork, b.MomoNumber = "", ""
	default:
		return b, "Choose mobile money or bank transfer."
	}
	return b, ""
}

// RequestPayout handles POST /susu/groups/:id/payout-requests.
func RequestPayout(db, accountDB *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		groupID, err := uuid.Parse(c.Param("id"))
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid group id"})
			return
		}
		userUUID, err := uuid.Parse(c.GetString("user_id"))
		if err != nil {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid user id"})
			return
		}
		var body PayoutRequestBody
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Please fill in your payout details."})
			return
		}
		clean, msg := validatePayoutBody(body)
		if msg != "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": msg})
			return
		}

		var group models.SusuGroup
		if err := db.First(&group, "id = ?", groupID).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Group not found."})
			return
		}
		now := time.Now()
		refreshGroup(db, accountDB, &group, now)

		var member models.SusuMember
		if err := db.Where("group_id = ? AND user_id = ?", groupID, userUUID).First(&member).Error; err != nil {
			c.JSON(http.StatusForbidden, gin.H{"error": "You are not a member of this group."})
			return
		}
		latest := latestRequests(db, groupID)[userUUID]
		st := computeStanding(group, member, loadPayments(db, groupID)[userUUID], latest, now)
		switch st.PayoutState {
		case PayoutEligible:
		case PayoutRequested:
			c.JSON(http.StatusConflict, gin.H{"error": "Your payout request is already being processed."})
			return
		case PayoutPaid:
			c.JSON(http.StatusConflict, gin.H{"error": "Your savings for this group have already been paid out."})
			return
		case PayoutIneligible:
			c.JSON(http.StatusForbidden, gin.H{"error": "Members who missed a contribution deadline can't request a payout."})
			return
		default:
			if st.ContribState != ContribAllPaid {
				c.JSON(http.StatusBadRequest, gin.H{"error": "Pay all your contributions before requesting a payout."})
			} else {
				c.JSON(http.StatusBadRequest, gin.H{"error": "You can request your payout when the susu ends on " + st.PayoutFrom.Format("2 Jan 2006") + "."})
			}
			return
		}

		status := models.SusuPayoutPendingGroupAdmin
		if member.IsAdmin {
			// The group admin can't approve their own payout; it goes straight to MySokoApp.
			status = models.SusuPayoutPendingPlatform
		}
		req := models.SusuPayoutRequest{
			ID:                uuid.New(),
			GroupID:           groupID,
			UserID:            userUUID,
			Amount:            st.TotalPaid,
			Method:            clean.Method,
			MomoNetwork:       clean.MomoNetwork,
			MomoNumber:        clean.MomoNumber,
			AccountName:       clean.AccountName,
			BankName:          clean.BankName,
			BankAccountNumber: clean.BankAccountNumber,
			BankBranch:        clean.BankBranch,
			Status:            status,
		}
		if err := db.Create(&req).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Could not submit your request. Please try again."})
			return
		}
		c.JSON(http.StatusCreated, gin.H{"payout_request": req})
	}
}

// ListPayoutRequests handles GET /susu/groups/:id/payout-requests.
// The group admin sees every request; other members see their own.
func ListPayoutRequests(db, accountDB *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		groupID, err := uuid.Parse(c.Param("id"))
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid group id"})
			return
		}
		userUUID, _ := uuid.Parse(c.GetString("user_id"))
		var member models.SusuMember
		if err := db.Where("group_id = ? AND user_id = ?", groupID, userUUID).First(&member).Error; err != nil {
			c.JSON(http.StatusForbidden, gin.H{"error": "You are not a member of this group."})
			return
		}
		c.JSON(http.StatusOK, gin.H{"payout_requests": visibleRequests(db, accountDB, groupID, member)})
	}
}

// PayoutRequestView adds the member's name for display.
type PayoutRequestView struct {
	models.SusuPayoutRequest
	FullName string `json:"full_name"`
}

func visibleRequests(db, accountDB *gorm.DB, groupID uuid.UUID, viewer models.SusuMember) []PayoutRequestView {
	q := db.Where("group_id = ?", groupID)
	if !viewer.IsAdmin {
		q = q.Where("user_id = ?", viewer.UserID)
	}
	var reqs []models.SusuPayoutRequest
	q.Order("created_at desc").Find(&reqs)
	ids := make([]uuid.UUID, 0, len(reqs))
	for _, r := range reqs {
		ids = append(ids, r.UserID)
	}
	names := userNames(accountDB, ids)
	out := make([]PayoutRequestView, 0, len(reqs))
	for _, r := range reqs {
		out = append(out, PayoutRequestView{SusuPayoutRequest: r, FullName: names[r.UserID].FullName})
	}
	return out
}

// decidePayout handles the group admin's approve / reject.
func decidePayout(db *gorm.DB, approve bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		groupID, err1 := uuid.Parse(c.Param("id"))
		reqID, err2 := uuid.Parse(c.Param("requestId"))
		if err1 != nil || err2 != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
			return
		}
		adminID, _ := uuid.Parse(c.GetString("user_id"))
		var admin models.SusuMember
		if err := db.Where("group_id = ? AND user_id = ? AND is_admin = ?", groupID, adminID, true).First(&admin).Error; err != nil {
			c.JSON(http.StatusForbidden, gin.H{"error": "Only the group admin can approve payouts."})
			return
		}
		var body struct {
			Reason string `json:"reason"`
		}
		_ = c.ShouldBindJSON(&body)
		reason := strings.TrimSpace(body.Reason)
		if !approve && (len(reason) < 3 || len(reason) > 300) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Give a short reason for rejecting this request."})
			return
		}

		now := time.Now()
		updates := map[string]any{"group_admin_id": adminID, "group_approved_at": &now}
		if approve {
			updates["status"] = models.SusuPayoutPendingPlatform
		} else {
			updates["status"] = models.SusuPayoutRejected
			updates["rejected_by"] = "group_admin"
			updates["rejection_reason"] = reason
		}
		res := db.Model(&models.SusuPayoutRequest{}).
			Where("id = ? AND group_id = ? AND status = ? AND user_id <> ?", reqID, groupID, models.SusuPayoutPendingGroupAdmin, adminID).
			Updates(updates)
		if res.Error != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Could not update the request."})
			return
		}
		if res.RowsAffected == 0 {
			c.JSON(http.StatusConflict, gin.H{"error": "This request is no longer waiting for your approval."})
			return
		}
		msg := "Approved. MySokoApp will review and pay the member."
		if !approve {
			msg = "Request rejected."
		}
		c.JSON(http.StatusOK, gin.H{"message": msg})
	}
}

func ApprovePayoutRequest(db *gorm.DB) gin.HandlerFunc { return decidePayout(db, true) }
func RejectPayoutRequest(db *gorm.DB) gin.HandlerFunc  { return decidePayout(db, false) }
