package weather

import (
	"reflect"
	"testing"
	"time"
)

func TestDetect(t *testing.T) {
	cases := []struct {
		name string
		c    conditions
		want []string
	}{
		{"clear", conditions{Type: "CLEAR", HasVis: true, VisKm: 16, RH: 60, WindKph: 10, GustKph: 18}, []string{}},
		{"fog", conditions{Type: "CLOUDY", HasVis: true, VisKm: 0.6, RH: 97}, []string{Fog}},
		{"mist", conditions{Type: "CLOUDY", HasVis: true, VisKm: 3, RH: 88}, []string{Mist}},
		{"harmattan haze", conditions{Type: "MOSTLY_CLEAR", HasVis: true, VisKm: 2.5, RH: 35}, []string{Haze}},
		{"no visibility data", conditions{Type: "CLOUDY", RH: 99}, []string{}},
		{"rain by chance", conditions{Type: "CLOUDY", PrecipPct: 70}, []string{Rain}},
		{"weak rain type ignored", conditions{Type: "LIGHT_RAIN", PrecipPct: 10}, []string{}},
		{"observed rain type", conditions{Type: "LIGHT_RAIN", PrecipPct: 10, Observed: true}, []string{Rain}},
		{"chance of showers alone", conditions{Type: "CHANCE_OF_SHOWERS", PrecipPct: 35}, []string{}},
		{"thunderstorm", conditions{Type: "SCATTERED_THUNDERSTORMS", PrecipPct: 60, ThunderPct: 55}, []string{Thunderstorm, Rain}},
		{"thunder by probability", conditions{Type: "CLOUDY", ThunderPct: 45}, []string{Thunderstorm}},
		{"squall burst", conditions{Type: "WIND_AND_RAIN", PrecipPct: 80, WindKph: 15, GustKph: 48}, []string{Squall, Rain}},
		{"steady wind is not a squall", conditions{Type: "WINDY", WindKph: 35, GustKph: 45}, []string{}},
		{"severe gust", conditions{Type: "WINDY", WindKph: 40, GustKph: 60}, []string{Squall}},
		{"text fallback", conditions{Type: "TYPE_UNSPECIFIED", Description: "Patchy fog"}, []string{Fog}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := detect(tc.c); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("detect = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestSummarizeRainOutlook(t *testing.T) {
	r := &Report{
		Time: "2026-12-16T14:20:00Z",
		Hourly: []Hour{
			{Time: "2026-12-16T14:00:00Z", Phenomena: []string{Haze}},
			{Time: "2026-12-16T15:00:00Z", PrecipChance: 60, Phenomena: []string{Rain}},
			{Time: "2026-12-16T16:00:00Z", PrecipChance: 80, ThunderChance: 50, Phenomena: []string{Thunderstorm, Rain}},
		},
	}
	summarize(r, conditions{Type: "MOSTLY_CLEAR", HasVis: true, VisKm: 4, RH: 40, Observed: true})

	var types []string
	for _, p := range r.Phenomena {
		types = append(types, p.Type)
	}
	if !reflect.DeepEqual(types, []string{Thunderstorm, Rain, Haze}) {
		t.Fatalf("phenomena order = %v", types)
	}
	if r.Phenomena[2].Now != true {
		t.Fatalf("haze should be happening now: %+v", r.Phenomena[2])
	}
	if r.Phenomena[0].Time != "2026-12-16T16:00:00Z" || r.Phenomena[0].Chance != 50 {
		t.Fatalf("thunderstorm = %+v", r.Phenomena[0])
	}
	// Rain starts at the first rainy hour, with that hour's chance; the
	// warning carries the peak chance.
	if r.Rain == nil || r.Rain.Time != "2026-12-16T15:00:00Z" || !r.Rain.WithinHour || r.Rain.Chance != 60 {
		t.Fatalf("rain outlook = %+v", r.Rain)
	}
	if r.Phenomena[1].Chance != 80 {
		t.Fatalf("rain warning = %+v", r.Phenomena[1])
	}
}

func TestSummarizeNoRain(t *testing.T) {
	r := &Report{Time: "x", Hourly: []Hour{{Time: "a", Phenomena: []string{}}}}
	summarize(r, conditions{Type: "CLEAR"})
	if r.Rain != nil || len(r.Phenomena) != 0 {
		t.Fatalf("got %+v %+v", r.Phenomena, r.Rain)
	}
}

func TestUntilNextHour(t *testing.T) {
	base := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	cases := []struct {
		now  time.Time
		max  time.Duration
		want time.Duration
	}{
		{base, time.Hour, time.Hour},
		{base.Add(45 * time.Minute), time.Hour, 15 * time.Minute},
		{base.Add(10 * time.Minute), 10 * time.Minute, 10 * time.Minute},
		{base.Add(time.Hour - 300*time.Millisecond), time.Hour, time.Second},
	}
	for _, c := range cases {
		if got := untilNextHour(c.now, c.max); got != c.want {
			t.Errorf("untilNextHour(%s, %s) = %s, want %s", c.now.Format("15:04:05.000"), c.max, got, c.want)
		}
	}
}
