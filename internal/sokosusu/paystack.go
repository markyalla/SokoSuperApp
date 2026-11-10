package sokosusu

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"time"
)

// paystackBaseURL is a variable so tests can point it at a fake server.
var paystackBaseURL = "https://api.paystack.co"

var paystackHTTP = &http.Client{Timeout: 15 * time.Second}

var errPaystackNotConfigured = errors.New("PAYSTACK_SECRET_KEY not set")

func paystackSecret() string { return os.Getenv("PAYSTACK_SECRET_KEY") }

// paystackInitialize starts a checkout and returns its authorization URL.
func paystackInitialize(email string, amountPesewas int64, reference string, metadata map[string]any) (string, error) {
	secret := paystackSecret()
	if secret == "" {
		return "", errPaystackNotConfigured
	}
	payload, _ := json.Marshal(map[string]any{
		"email":     email,
		"amount":    amountPesewas,
		"reference": reference,
		"currency":  "GHS",
		"channels":  []string{"card", "mobile_money"},
		"metadata":  metadata,
	})
	req, _ := http.NewRequest(http.MethodPost, paystackBaseURL+"/transaction/initialize", bytes.NewReader(payload))
	req.Header.Set("Authorization", "Bearer "+secret)
	req.Header.Set("Content-Type", "application/json")
	resp, err := paystackHTTP.Do(req)
	if err != nil {
		return "", fmt.Errorf("paystack unreachable: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var out struct {
		Status  bool   `json:"status"`
		Message string `json:"message"`
		Data    struct {
			AuthorizationURL string `json:"authorization_url"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &out); err != nil || !out.Status || out.Data.AuthorizationURL == "" {
		return "", fmt.Errorf("paystack initialize failed: %s", out.Message)
	}
	return out.Data.AuthorizationURL, nil
}

type paystackVerifyResult struct {
	Status        string // success | failed | abandoned | ongoing | pending ...
	AmountPesewas int64
	PaidAt        time.Time
}

// paystackVerify asks Paystack for the final state of a transaction.
func paystackVerify(reference string) (*paystackVerifyResult, error) {
	secret := paystackSecret()
	if secret == "" {
		return nil, errPaystackNotConfigured
	}
	req, _ := http.NewRequest(http.MethodGet, paystackBaseURL+"/transaction/verify/"+url.PathEscape(reference), nil)
	req.Header.Set("Authorization", "Bearer "+secret)
	resp, err := paystackHTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("paystack unreachable: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var out struct {
		Status  bool   `json:"status"`
		Message string `json:"message"`
		Data    struct {
			Status string `json:"status"`
			Amount int64  `json:"amount"`
			PaidAt string `json:"paid_at"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &out); err != nil || !out.Status {
		return nil, fmt.Errorf("paystack verify failed: %s", out.Message)
	}
	res := &paystackVerifyResult{Status: out.Data.Status, AmountPesewas: out.Data.Amount}
	if t, err := time.Parse(time.RFC3339, out.Data.PaidAt); err == nil {
		res.PaidAt = t
	}
	return res, nil
}

// toPesewas converts cedis to pesewas without float drift (e.g. 10.10 → 1010).
func toPesewas(cedis float64) int64 {
	return int64(cedis*100 + 0.5)
}
