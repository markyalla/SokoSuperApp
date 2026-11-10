package sokosusu

import (
	"net/http"
	"sort"
	"time"

	"sokoapp/internal/models"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type userInfo struct {
	ID          uuid.UUID
	FullName    string
	PhoneNumber string
}

// userNames looks members up in the accounts database (a different DB).
func userNames(accountDB *gorm.DB, ids []uuid.UUID) map[uuid.UUID]userInfo {
	out := map[uuid.UUID]userInfo{}
	if accountDB == nil || len(ids) == 0 {
		return out
	}
	var rows []userInfo
	accountDB.Model(&models.User{}).Select("id, full_name, phone_number").Where("id IN ?", ids).Scan(&rows)
	for _, r := range rows {
		out[r.ID] = r
	}
	return out
}

// MemberView is a member as shown inside a group. Phone numbers are only
// included for the group admin, who may need to remind people to pay.
type MemberView struct {
	models.SusuMember
	FullName    string   `json:"full_name"`
	PhoneNumber string   `json:"phone_number,omitempty"`
	Standing    Standing `json:"standing"`
}

// GetGroup handles GET /susu/groups/:id (members only).
func GetGroup(db, accountDB *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		groupID, err := uuid.Parse(c.Param("id"))
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid group id"})
			return
		}
		userUUID, _ := uuid.Parse(c.GetString("user_id"))

		var me models.SusuMember
		if err := db.Where("group_id = ? AND user_id = ?", groupID, userUUID).First(&me).Error; err != nil {
			c.JSON(http.StatusForbidden, gin.H{"error": "not a member of this group"})
			return
		}
		var group models.SusuGroup
		if err := db.First(&group, "id = ?", groupID).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "group not found"})
			return
		}
		now := time.Now()
		refreshGroup(db, accountDB, &group, now)
		db.Where("group_id = ? AND user_id = ?", groupID, userUUID).First(&me) // may have just defaulted

		var members []models.SusuMember
		db.Where("group_id = ?", groupID).Order("position asc").Find(&members)
		payments := loadPayments(db, groupID)
		reqs := latestRequests(db, groupID)

		ids := make([]uuid.UUID, 0, len(members))
		for _, m := range members {
			ids = append(ids, m.UserID)
		}
		names := userNames(accountDB, ids)

		views := make([]MemberView, 0, len(members))
		var myStanding Standing
		defaulted, upToDate := 0, 0
		for _, m := range members {
			st := computeStanding(group, m, payments[m.UserID], reqs[m.UserID], now)
			v := MemberView{SusuMember: m, FullName: names[m.UserID].FullName, Standing: st}
			if me.IsAdmin {
				v.PhoneNumber = names[m.UserID].PhoneNumber
			}
			views = append(views, v)
			if m.UserID == userUUID {
				myStanding = st
			}
			if st.Status == models.SusuMemberDefaulted {
				defaulted++
			} else if st.ContribState != ContribPayable {
				upToDate++
			}
		}

		var pendingRequestCount int64
		db.Model(&models.SusuJoinRequest{}).Where("group_id = ? AND status = ?", groupID, "pending").Count(&pendingRequestCount)

		resp := gin.H{
			"group":                 group,
			"members":               views,
			"member_count":          len(members),
			"my_position":           me.Position,
			"is_admin":              me.IsAdmin,
			"pending_request_count": pendingRequestCount,
			"me":                    myStanding,
			"payout_requests":       visibleRequests(db, accountDB, groupID, me),
			"cycles_total":          group.Cycles(),
			"defaulted_count":       defaulted,
			"up_to_date_count":      upToDate,
			"collected_total":       sumPaid(payments),
			"schedule":              []CycleInfo{},
			"current_cycle":         0,
		}
		if sched, ok := ScheduleFor(group); ok {
			resp["schedule"] = sched.Rows()
			resp["current_cycle"] = sched.CurrentCycle(now)
		}
		c.JSON(http.StatusOK, resp)
	}
}

func sumPaid(p map[uuid.UUID]*memberPayments) float64 {
	t := 0.0
	for _, mp := range p {
		t += mp.total
	}
	return t
}

// StartGroupNow handles POST /susu/groups/:id/start — the group admin starts a
// forming group before it is full (needs at least 2 members).
func StartGroupNow(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		groupID, err := uuid.Parse(c.Param("id"))
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid group id"})
			return
		}
		adminID, _ := uuid.Parse(c.GetString("user_id"))
		var admin models.SusuMember
		if err := db.Where("group_id = ? AND user_id = ? AND is_admin = ?", groupID, adminID, true).First(&admin).Error; err != nil {
			c.JSON(http.StatusForbidden, gin.H{"error": "Only the group admin can start the group."})
			return
		}
		var group models.SusuGroup
		if err := db.First(&group, "id = ?", groupID).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Group not found."})
			return
		}
		if group.Status != models.SusuGroupForming {
			c.JSON(http.StatusBadRequest, gin.H{"error": "This group has already started."})
			return
		}
		var count int64
		db.Model(&models.SusuMember{}).Where("group_id = ?", groupID).Count(&count)
		if count < 2 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "A susu needs at least 2 members to start."})
			return
		}
		if err := db.Transaction(func(tx *gorm.DB) error { return startGroup(tx, &group, time.Now()) }); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Could not start the group."})
			return
		}
		c.JSON(http.StatusOK, gin.H{"message": "Group started. Contributions are now open.", "group": group})
	}
}

// ListJoinRequests returns pending join requests with names (group admin only).
func ListJoinRequests(db, accountDB *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		groupID, err := uuid.Parse(c.Param("id"))
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid group id"})
			return
		}
		userUUID, _ := uuid.Parse(c.GetString("user_id"))
		var admin models.SusuMember
		if err := db.Where("group_id = ? AND user_id = ? AND is_admin = ?", groupID, userUUID, true).First(&admin).Error; err != nil {
			c.JSON(http.StatusForbidden, gin.H{"error": "only the group admin can view join requests"})
			return
		}
		var requests []models.SusuJoinRequest
		if err := db.Where("group_id = ? AND status = ?", groupID, "pending").Order("created_at asc").Find(&requests).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "failed to fetch join requests"})
			return
		}
		ids := make([]uuid.UUID, 0, len(requests))
		for _, r := range requests {
			ids = append(ids, r.UserID)
		}
		names := userNames(accountDB, ids)
		type view struct {
			models.SusuJoinRequest
			FullName string `json:"full_name"`
		}
		out := make([]view, 0, len(requests))
		for _, r := range requests {
			out = append(out, view{SusuJoinRequest: r, FullName: names[r.UserID].FullName})
		}
		c.JSON(http.StatusOK, gin.H{"requests": out})
	}
}

// GetMySusu handles GET /susu/me — the member's SokoSusu profile across groups.
func GetMySusu(db, accountDB *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		userUUID, err := uuid.Parse(c.GetString("user_id"))
		if err != nil {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid user id"})
			return
		}
		now := time.Now()

		var memberships []models.SusuMember
		db.Where("user_id = ?", userUUID).Find(&memberships)

		type groupItem struct {
			Group    models.SusuGroup `json:"group"`
			IsAdmin  bool             `json:"is_admin"`
			Standing Standing         `json:"standing"`
		}
		groups := []groupItem{}
		groupNames := map[uuid.UUID]string{}
		totalSaved, paidOut := 0.0, 0.0
		active, defaulted, completed := 0, 0, 0

		for _, m := range memberships {
			var g models.SusuGroup
			if err := db.First(&g, "id = ?", m.GroupID).Error; err != nil {
				continue
			}
			refreshGroup(db, accountDB, &g, now)
			db.Where("group_id = ? AND user_id = ?", m.GroupID, userUUID).First(&m)
			st := computeStanding(g, m, loadPayments(db, g.ID)[userUUID], latestRequests(db, g.ID)[userUUID], now)
			groups = append(groups, groupItem{Group: g, IsAdmin: m.IsAdmin, Standing: st})
			groupNames[g.ID] = g.Name
			totalSaved += st.TotalPaid
			switch {
			case st.Status == models.SusuMemberDefaulted:
				defaulted++
			case g.Status == models.SusuGroupCompleted:
				completed++
			default:
				active++
			}
		}
		sort.Slice(groups, func(i, j int) bool { return groups[i].Group.CreatedAt.After(groups[j].Group.CreatedAt) })

		var contribs []models.SusuContribution
		db.Where("user_id = ? AND status IN ?", userUUID, []string{models.SusuContributionPaid, models.SusuContributionDuplicate}).
			Order("paid_at desc").Limit(200).Find(&contribs)
		type contribItem struct {
			models.SusuContribution
			GroupName string `json:"group_name"`
		}
		citems := make([]contribItem, 0, len(contribs))
		for _, ct := range contribs {
			citems = append(citems, contribItem{SusuContribution: ct, GroupName: groupNames[ct.GroupID]})
		}

		var reqs []models.SusuPayoutRequest
		db.Where("user_id = ?", userUUID).Order("created_at desc").Find(&reqs)
		type reqItem struct {
			models.SusuPayoutRequest
			GroupName string `json:"group_name"`
		}
		ritems := make([]reqItem, 0, len(reqs))
		pendingPayouts := 0
		for _, r := range reqs {
			ritems = append(ritems, reqItem{SusuPayoutRequest: r, GroupName: groupNames[r.GroupID]})
			switch r.Status {
			case models.SusuPayoutPaid:
				paidOut += r.Amount
			case models.SusuPayoutRejected:
			default:
				pendingPayouts++
			}
		}

		c.JSON(http.StatusOK, gin.H{
			"summary": gin.H{
				"total_saved":      totalSaved,
				"paid_out":         paidOut,
				"active_groups":    active,
				"completed_groups": completed,
				"defaulted_groups": defaulted,
				"pending_payouts":  pendingPayouts,
			},
			"groups":          groups,
			"contributions":   citems,
			"payout_requests": ritems,
		})
	}
}
