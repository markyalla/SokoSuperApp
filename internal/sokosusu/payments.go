package sokosusu

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"sokoapp/internal/audit"
	"sokoapp/internal/models"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ReferencePrefix marks Paystack references that belong to SokoSusu.
const ReferencePrefix = "SK-SUSU-"

// InitializeContribution handles POST /susu/groups/:id/contributions/initialize.
// It picks the oldest unpaid cycle that is open (or in grace), creates a
// pending contribution and returns a Paystack checkout URL for it.
func InitializeContribution(db, accountDB *gorm.DB) gin.HandlerFunc {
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
		switch group.Status {
		case models.SusuGroupForming:
			c.JSON(http.StatusBadRequest, gin.H{"error": "Contributions start when the group is full.", "code": "not_started"})
			return
		case models.SusuGroupCompleted:
			c.JSON(http.StatusBadRequest, gin.H{"error": "This susu has ended.", "code": "completed"})
			return
		}
		if member.Status == models.SusuMemberDefaulted {
			c.JSON(http.StatusForbidden, gin.H{"error": fmt.Sprintf("You missed the cycle %d deadline, so you can no longer contribute to this group.", member.DefaultedCycle), "code": "defaulted"})
			return
		}

		sched, _ := ScheduleFor(group)
		mp := loadPayments(db, groupID)[userUUID]
		paid := map[int]bool{}
		if mp != nil {
			paid = mp.paid
		}
		cycle := sched.NextPayable(paid, now)
		if cycle == 0 {
			if sched.AllPaid(paid) {
				c.JSON(http.StatusBadRequest, gin.H{"error": "You have paid every contribution for this susu.", "code": "all_paid"})
				return
			}
			next := sched.NextUnpaid(paid)
			c.JSON(http.StatusBadRequest, gin.H{
				"error":    fmt.Sprintf("You're up to date. Cycle %d opens on %s.", next, sched.Open(next).Format("2 Jan 2006")),
				"code":     "waiting",
				"opens_at": sched.Open(next),
			})
			return
		}

		var user models.User
		if err := accountDB.Select("email").Where("id = ?", userUUID).First(&user).Error; err != nil || user.Email == "" {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "We couldn't find the email on your account for the payment receipt."})
			return
		}

		ref := ReferencePrefix + uuid.New().String()
		contribution := models.SusuContribution{
			ID:                uuid.New(),
			GroupID:           groupID,
			UserID:            userUUID,
			Amount:            group.ContributionAmount,
			CycleNumber:       cycle,
			Status:            models.SusuContributionPending,
			PaystackReference: &ref,
		}
		if err := db.Create(&contribution).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Could not start the payment. Please try again."})
			return
		}

		checkoutURL, err := paystackInitialize(user.Email, toPesewas(group.ContributionAmount), ref, map[string]any{
			"type": "susu_contribution", "group_id": groupID.String(), "cycle": cycle,
		})
		if err != nil {
			log.Printf("[susu] paystack initialize failed for %s: %v", ref, err)
			db.Model(&contribution).Update("status", models.SusuContributionFailed)
			c.JSON(http.StatusBadGateway, gin.H{"error": "The payment service is unavailable. Please try again shortly."})
			return
		}

		c.JSON(http.StatusOK, gin.H{
			"contribution_id": contribution.ID,
			"reference":       ref,
			"checkout_url":    checkoutURL,
			"cycle_number":    cycle,
			"amount":          group.ContributionAmount,
			"due_at":          sched.Due(cycle),
			"deadline_at":     sched.Deadline(cycle),
		})
	}
}

// VerifyContribution handles GET /susu/contributions/verify?reference=..
// Called by the app after the Paystack checkout closes.
func VerifyContribution(db, accountDB *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		ref := strings.TrimSpace(c.Query("reference"))
		userUUID, _ := uuid.Parse(c.GetString("user_id"))
		if !strings.HasPrefix(ref, ReferencePrefix) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid payment reference."})
			return
		}
		var contrib models.SusuContribution
		if err := db.Where("paystack_reference = ? AND user_id = ?", ref, userUUID).First(&contrib).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Payment not found."})
			return
		}
		if contrib.Status == models.SusuContributionPaid || contrib.Status == models.SusuContributionDuplicate {
			c.JSON(http.StatusOK, gin.H{"status": contrib.Status, "cycle_number": contrib.CycleNumber})
			return
		}

		res, err := paystackVerify(ref)
		if err != nil {
			log.Printf("[susu] verify %s: %v", ref, err)
			c.JSON(http.StatusBadGateway, gin.H{"error": "We couldn't confirm the payment yet. If you were charged, it will show shortly."})
			return
		}
		switch res.Status {
		case "success":
			if err := MarkContributionPaid(db, accountDB, ref, res.AmountPesewas, res.PaidAt); err != nil {
				c.JSON(http.StatusConflict, gin.H{"error": "Payment received but could not be applied. Our team has been alerted.", "status": "review"})
				return
			}
			db.Where("paystack_reference = ?", ref).First(&contrib)
			c.JSON(http.StatusOK, gin.H{"status": contrib.Status, "cycle_number": contrib.CycleNumber})
		case "failed", "abandoned", "reversed":
			db.Model(&contrib).Where("status = ?", models.SusuContributionPending).Update("status", models.SusuContributionFailed)
			c.JSON(http.StatusOK, gin.H{"status": models.SusuContributionFailed})
		default:
			c.JSON(http.StatusOK, gin.H{"status": models.SusuContributionPending})
		}
	}
}

var errUnderpaid = errors.New("amount below contribution")

// MarkContributionPaid applies a successful Paystack charge. Used by both the
// verify endpoint and the Paystack webhook, so it is idempotent.
//
//   - paidAt is Paystack's payment time (zero → now). A payment made before the
//     deadline counts even if the webhook arrives after it, and lifts a
//     default that the sweeper applied in the meantime.
//   - If the member already has a paid contribution for that cycle (two
//     checkouts opened and both paid), the extra one is marked "duplicate" and
//     an audit entry asks an admin to refund it.
func MarkContributionPaid(db, accountDB *gorm.DB, ref string, amountPesewas int64, paidAt time.Time) error {
	if paidAt.IsZero() {
		paidAt = time.Now()
	}
	var outcome string
	var contrib models.SusuContribution
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("paystack_reference = ?", ref).First(&contrib).Error; err != nil {
			return err
		}
		if contrib.Status == models.SusuContributionPaid || contrib.Status == models.SusuContributionDuplicate {
			outcome = "already"
			return nil
		}
		if amountPesewas < toPesewas(contrib.Amount) {
			outcome = "underpaid"
			return errUnderpaid
		}

		var group models.SusuGroup
		if err := tx.First(&group, "id = ?", contrib.GroupID).Error; err != nil {
			return err
		}

		var count int64
		tx.Model(&models.SusuContribution{}).
			Where("group_id = ? AND user_id = ? AND cycle_number = ? AND status = ?", contrib.GroupID, contrib.UserID, contrib.CycleNumber, models.SusuContributionPaid).
			Count(&count)
		if count > 0 {
			outcome = "duplicate"
			return tx.Model(&contrib).Updates(map[string]any{"status": models.SusuContributionDuplicate, "paid_at": &paidAt}).Error
		}

		late := false
		if sched, ok := ScheduleFor(group); ok {
			late = paidAt.After(sched.Due(contrib.CycleNumber))
			// Paid within the deadline but the sweeper got there first: undo it.
			if !paidAt.After(sched.Deadline(contrib.CycleNumber)) {
				tx.Model(&models.SusuMember{}).
					Where("group_id = ? AND user_id = ? AND status = ? AND defaulted_cycle = ?", contrib.GroupID, contrib.UserID, models.SusuMemberDefaulted, contrib.CycleNumber).
					Updates(map[string]any{"status": models.SusuMemberActive, "defaulted_cycle": 0, "defaulted_at": nil})
			}
		}
		outcome = "paid"
		return tx.Model(&contrib).Updates(map[string]any{
			"status":  models.SusuContributionPaid,
			"paid_at": &paidAt,
			"is_late": late,
		}).Error
	})

	if accountDB != nil {
		uid := contrib.UserID
		gid := contrib.GroupID
		switch {
		case outcome == "underpaid":
			audit.Log(accountDB, audit.Entry{
				Category: audit.CategoryPaymentFailure, Severity: audit.SeverityCritical, UserID: &uid,
				Action: "susu_contribution_underpaid", EntityType: "susu_group", EntityID: &gid,
				Message:  fmt.Sprintf("Paystack reported %d pesewas for %s, below the GH₵ %.2f contribution — not applied", amountPesewas, ref, contrib.Amount),
				Metadata: gin.H{"reference": ref},
			})
		case outcome == "duplicate":
			audit.Log(accountDB, audit.Entry{
				Category: audit.CategoryPaymentFailure, Severity: audit.SeverityError, UserID: &uid,
				Action: "susu_contribution_duplicate", EntityType: "susu_group", EntityID: &gid,
				Message:  fmt.Sprintf("Member paid cycle %d twice (reference %s) — refund GH₵ %.2f", contrib.CycleNumber, ref, contrib.Amount),
				Metadata: gin.H{"reference": ref},
			})
		case err != nil:
			audit.Log(accountDB, audit.Entry{
				Category: audit.CategoryPaymentFailure, Severity: audit.SeverityCritical,
				Action:   "susu_contribution_update_failed",
				Message:  fmt.Sprintf("Paystack confirmed %s but the susu contribution could not be updated: %v", ref, err),
				Metadata: gin.H{"reference": ref},
			})
		}
	}
	return err
}

// ContributeRemoved replaces the old "record a contribution" endpoint, which
// recorded payments without taking any money.
func ContributeRemoved() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.JSON(http.StatusGone, gin.H{"error": "Please update MySokoApp to pay your susu contribution with Paystack."})
	}
}
