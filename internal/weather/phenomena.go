package weather

import "strings"

// Weather phenomena the popup warns about. Google's Weather API only has
// condition types for rain and thunderstorms outside Japan/Korea; it has no
// FOG, MIST, HAZE or SQUALL type for Ghana. Those are derived here from the
// numbers Google does return (visibility, humidity, wind gusts), using the
// usual WMO-style thresholds:
//
//   - Fog:   visibility under 1 km and the air close to saturated (RH ≥ 90%)
//   - Mist:  visibility 1–5 km with humid air (RH ≥ 80%)
//   - Haze:  visibility under 5 km with dry air (RH < 80%) — e.g. Harmattan dust
//   - Squall: strong gusts well above the mean wind (a sudden burst), or very
//     strong gusts on their own
//
// Codes are ordered most-severe first.
const (
	Thunderstorm = "THUNDERSTORM"
	Squall       = "SQUALL"
	Rain         = "RAIN"
	Fog          = "FOG"
	Mist         = "MIST"
	Haze         = "HAZE"
)

var severityOrder = []string{Thunderstorm, Squall, Rain, Fog, Mist, Haze}

var phenomenonLabel = map[string]string{
	Thunderstorm: "Thunderstorm",
	Squall:       "Squall (sudden strong winds)",
	Rain:         "Rain",
	Fog:          "Fog",
	Mist:         "Mist",
	Haze:         "Haze",
}

const (
	fogVisKm       = 1.0
	lowVisKm       = 5.0
	fogRH          = 90
	mistRH         = 80
	squallGustKph  = 40.0 // gust at least this strong…
	squallJumpKph  = 20.0 // …and this far above the mean wind
	severeGustKph  = 55.0 // gusts this strong count on their own
	thunderPct     = 40
	rainPct        = 50
	rainTypeMinPct = 30 // a rain-type hour with a lower chance is ignored
)

// conditions are the numbers one observation or forecast hour gives us.
type conditions struct {
	Type        string
	Description string
	PrecipPct   int
	ThunderPct  int
	HasVis      bool
	VisKm       float64
	RH          int
	WindKph     float64
	GustKph     float64
	Observed    bool // current conditions (already happening), not a forecast
}

func isRainType(t string) bool {
	if t == "CHANCE_OF_SHOWERS" {
		return false
	}
	return strings.Contains(t, "RAIN") || strings.Contains(t, "SHOWER") || strings.Contains(t, "THUNDER") || strings.Contains(t, "HAIL")
}

// detect returns the phenomena present in c, most severe first.
func detect(c conditions) []string {
	found := map[string]bool{}
	t := strings.ToUpper(c.Type)
	desc := strings.ToLower(c.Description)

	if strings.Contains(t, "THUNDER") || c.ThunderPct >= thunderPct || strings.Contains(desc, "thunder") {
		found[Thunderstorm] = true
	}
	if c.GustKph >= severeGustKph ||
		(c.GustKph >= squallGustKph && c.GustKph-c.WindKph >= squallJumpKph) ||
		strings.Contains(desc, "squall") {
		found[Squall] = true
	}
	rainType := isRainType(t)
	if c.PrecipPct >= rainPct || (rainType && (c.Observed || c.PrecipPct >= rainTypeMinPct)) {
		found[Rain] = true
	}
	if c.HasVis && c.VisKm > 0 {
		switch {
		case c.VisKm < fogVisKm && c.RH >= fogRH:
			found[Fog] = true
		case c.VisKm < lowVisKm && c.RH >= mistRH:
			found[Mist] = true
		case c.VisKm < lowVisKm:
			found[Haze] = true
		}
	}
	// Text fallback (Google names fog/mist/haze in some regions' descriptions).
	for code, word := range map[string]string{Fog: "fog", Mist: "mist", Haze: "haze"} {
		if strings.Contains(desc, word) {
			found[code] = true
		}
	}

	out := []string{}
	for _, code := range severityOrder {
		if found[code] {
			out = append(out, code)
		}
	}
	return out
}

// Phenomenon is one warning in the popup: what, when it starts (the current
// time when it is already happening) and, for rain/thunder, the highest
// chance in the forecast window.
type Phenomenon struct {
	Type   string `json:"type"`
	Label  string `json:"label"`
	Time   string `json:"time"`
	Now    bool   `json:"now"`
	Chance int    `json:"chance,omitempty"`
}

// RainOutlook says when rain is most likely to start in the forecast window.
// Google's forecast is hourly, so Time is the start of the hour, not a minute,
// and Chance is the chance for that hour.
type RainOutlook struct {
	Time       string `json:"time"`
	Chance     int    `json:"chance"`
	WithinHour bool   `json:"within_hour"`
	Now        bool   `json:"now"`
}

func chanceFor(code string, precipPct, thunderPct int) int {
	switch code {
	case Rain:
		return precipPct
	case Thunderstorm:
		if thunderPct > 0 {
			return thunderPct
		}
		return precipPct
	}
	return 0
}

// summarize builds the warnings list and rain outlook from the current
// conditions and the forecast hours (first hour = the current hour).
func summarize(r *Report, cur conditions) {
	seen := map[string]int{}        // code -> index in r.Phenomena
	startChance := map[string]int{} // chance in the hour it first appears
	add := func(code, at string, now bool, chance int) {
		if i, ok := seen[code]; ok {
			if chance > r.Phenomena[i].Chance {
				r.Phenomena[i].Chance = chance
			}
			return
		}
		seen[code] = len(r.Phenomena)
		startChance[code] = chance
		r.Phenomena = append(r.Phenomena, Phenomenon{
			Type: code, Label: phenomenonLabel[code], Time: at, Now: now, Chance: chance,
		})
	}
	for _, code := range detect(cur) {
		add(code, r.Time, true, chanceFor(code, cur.PrecipPct, cur.ThunderPct))
	}
	for _, h := range r.Hourly {
		for _, code := range h.Phenomena {
			add(code, h.Time, false, chanceFor(code, h.PrecipChance, h.ThunderChance))
		}
	}

	// Keep severity order regardless of which hour each was first seen in.
	ordered := make([]Phenomenon, 0, len(r.Phenomena))
	for _, code := range severityOrder {
		if i, ok := seen[code]; ok {
			ordered = append(ordered, r.Phenomena[i])
		}
	}
	r.Phenomena = ordered

	for _, p := range r.Phenomena {
		if p.Type != Rain {
			continue
		}
		// Hourly[0] is the current hour and Hourly[1] starts less than 60
		// minutes from now, so rain in either slot (or already falling) means
		// rain within the hour.
		within := p.Now
		for idx := 0; idx < len(r.Hourly) && idx < 2; idx++ {
			if r.Hourly[idx].Time == p.Time {
				within = true
			}
		}
		r.Rain = &RainOutlook{Time: p.Time, Chance: startChance[Rain], WithinHour: within, Now: p.Now}
	}
}
